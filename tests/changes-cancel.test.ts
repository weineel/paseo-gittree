import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { applyChanges, previewChanges, type ChangesResult } from "../server/changes.ts";
import { runGit } from "../server/git-process.ts";
import { JobService } from "../server/jobs.ts";
import { jobSnapshotSchema, type JobSnapshot } from "../shared/jobs.ts";

const executeFile = promisify(execFile);
const delay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

async function within<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Controlled Git cancellation did not settle promptly")), milliseconds); })]);
  } finally { clearTimeout(timer); }
}

async function marker(path: string) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    try { return JSON.parse(await readFile(path, "utf8")) as { pid: number }; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
      assert.ok(Date.now() < deadline, "The controlled second-file clean filter never started");
      await delay(15);
    }
  }
}

test("cancelling a real Git batch retains completed results, stops the active filter and leaves later files untouched", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "gittree-changes-cancel-")));
  const service = new JobService();
  const observer = new AbortController();
  let watch: Promise<void> | undefined;
  let operation: Promise<ChangesResult> | undefined;
  let filterPid: number | undefined;
  const filter = join(root, "controlled-filter.cjs");
  try {
    const repo = join(root, "repo");
    const entered = join(root, "second-filter-entered.json");
    const invocations = join(root, "filter-invocations.log");
    await mkdir(repo);
    await runGit(repo, ["init", "--quiet", "--initial-branch=main"]);
    await writeFile(filter, `const fs = require("node:fs");
const input = fs.readFileSync(0);
const path = process.argv[2];
fs.appendFileSync(${JSON.stringify(invocations)}, path + "\\n");
if (path === "b.txt") {
  fs.writeFileSync(${JSON.stringify(entered)}, JSON.stringify({ pid: process.pid }));
  setInterval(() => {}, 1000);
} else process.stdout.write(input);
`);
    await runGit(repo, ["config", "filter.controlled.clean", `${shellQuote(process.execPath)} ${shellQuote(filter)} %f`]);
    await runGit(repo, ["config", "filter.controlled.required", "true"]);
    await writeFile(join(repo, ".gitattributes"), "*.txt filter=controlled\n");
    const originals = new Map([["a.txt", "first file\n"], ["b.txt", "second file\n"], ["c.txt", "third file\n"]]);
    for (const [path, value] of originals) await writeFile(join(repo, path), value);
    const preview = await previewChanges(repo, "worktree", [...originals.keys()]);
    assert.deepEqual(preview.targets.map((target) => target.path), ["a.txt", "b.txt", "c.txt"]);
    const ticket = service.start(async (signal) => {
      operation = applyChanges(repo, preview, "stage", { signal });
      return { type: "changes", ...await operation };
    });
    const events: JobSnapshot[] = [];
    watch = service.watch(ticket, async (snapshot) => { events.push(jobSnapshotSchema.parse(snapshot)); }, observer.signal);
    filterPid = (await marker(entered)).pid;
    assert.ok(Number.isSafeInteger(filterPid) && filterPid > 0);
    assert.equal((await runGit(repo, ["ls-files", "-z"])).stdout.toString(), "a.txt\0");
    const requested = service.cancel(ticket);
    assert.equal(requested.status, "running");
    assert.equal(requested.cancelRequested, true);
    await within(watch, 7_000);
    const final = events.at(-1)!;
    assert.equal(final.status, "cancelled");
    assert.equal(final.result?.type, "changes");
    if (final.result?.type !== "changes") throw new Error("Cancellation lost the batch's partial results");
    assert.deepEqual(final.result.results.map((result) => [result.path, result.ok, result.code]), [
      ["a.txt", true, undefined],
      ["b.txt", false, "ABORTED"],
      ["c.txt", false, "ABORTED"],
    ]);
    assert.match(final.result.results[2].error!, /not processed/);
    assert.ok(final.result.status !== null, "Cancelled status recovery must use a fresh signal");
    assert.match(final.error!, /does not roll/);
    assert.equal((await runGit(repo, ["ls-files", "-z"])).stdout.toString(), "a.txt\0");
    assert.equal((await runGit(repo, ["show", ":a.txt"])).stdout.toString(), originals.get("a.txt"));
    for (const [path, value] of originals) assert.equal(await readFile(join(repo, path), "utf8"), value);
    assert.ok(!(await readFile(invocations, "utf8")).split("\n").includes("c.txt"));
    const deadline = Date.now() + 2_000;
    for (;;) {
      try { process.kill(filterPid, 0); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") break; throw error; }
      assert.ok(Date.now() < deadline, "The cancelled clean-filter process survived");
      await delay(15);
    }
  } finally {
    observer.abort();
    service.close();
    // A failure must not strand this test's deliberately long-running filter.
    // Verify its unique temporary script path before touching the recorded PID.
    try {
      if (filterPid !== undefined) {
        let command = "";
        try { command = (await executeFile("ps", ["-p", String(filterPid), "-o", "command="])).stdout; }
        catch { /* Process inspection can be unavailable in a sandbox. */ }
        if (command.includes(filter)) {
          try { process.kill(filterPid, "SIGKILL"); } catch { /* already reaped */ }
        }
      }
      await watch?.catch(() => {});
      if (operation) await within(operation.catch(() => null), 7_000);
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});
