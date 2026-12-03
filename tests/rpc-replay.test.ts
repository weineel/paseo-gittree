import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as immediate, setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { applyChangesRpc, previewChangesRpc } from "../shared/changes.ts";
import { workflowPreviewRpc, workflowRunRpc } from "../shared/workflows.ts";
import { conflictFindRpc, conflictDeleteRpc, conflictReadRpc, conflictSaveRpc, resolutionApplyRpc, resolutionPreviewRpc } from "../shared/conflicts.ts";
import type { JobResult, JobSnapshot, JobTicket } from "../shared/jobs.ts";
import { registerChangeHandlers } from "../server/change-rpc.ts";
import { registerWorkflowHandlers } from "../server/workflow-rpc.ts";
import { registerConflictHandlers } from "../server/conflict-rpc.ts";
import { discoverRepositories } from "../server/discovery.ts";
import { GitProcess, runGit } from "../server/git-process.ts";
import { JobService } from "../server/jobs.ts";
import { RepositoryScopes } from "../server/scope.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

class CountedJobs extends JobService {
  starts = 0;
  override start(work: (signal: AbortSignal) => Promise<JobResult>): JobTicket {
    const ticket = super.start(work);
    this.starts++;
    return ticket;
  }
}

/** Exercises real typed handler inputs/outputs without claiming an actual network disconnect. */
function handlers() {
  type Callback = (input: unknown, context: PluginHandlerContext) => unknown;
  const callbacks = new Map<string, Callback>();
  const handle = ((contract: { name: string }, callback: Callback) => { callbacks.set(contract.name, callback); }) as unknown as PluginServerContext["handle"];
  return {
    server: { handle },
    async call<C extends { name: string; input: z.ZodType; output: z.ZodType }>(contract: C, input: z.input<C["input"]>, context: PluginHandlerContext): Promise<z.output<C["output"]>> {
      const callback = callbacks.get(contract.name);
      if (!callback) throw new Error(`Missing test handler ${contract.name}`);
      return contract.output.parse(await callback(contract.input.parse(input), context)) as z.output<C["output"]>;
    },
  };
}

async function temporary(work: (repository: string, directory: string) => Promise<void>) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "paseo-gittree-rpc-replay-")));
  const repository = join(directory, "repo");
  await mkdir(repository);
  try {
    await runGit(repository, ["init", "--quiet", "--initial-branch=main"]);
    await runGit(repository, ["config", "user.name", "GitTree RPC Test"]);
    await runGit(repository, ["config", "user.email", "gittree@example.invalid"]);
    await runGit(repository, ["config", "commit.gpgsign", "false"]);
    await writeFile(join(repository, "file.txt"), "base\n");
    await runGit(repository, ["add", "--", "file.txt"], { write: true });
    await runGit(repository, ["commit", "--quiet", "-m", "seed"], { write: true });
    await work(repository, directory);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

async function fixture(repository: string, jobs = new CountedJobs()) {
  const repositoryRecord = (await discoverRepositories(repository)).repositories.find((entry) => entry.path === repository)!;
  const scopes = new RepositoryScopes();
  const lease = scopes.open("workspace", repository);
  lease.update([repositoryRecord]);
  let gate: ReturnType<typeof deferred<void>> | undefined;
  let waiting = 0;
  const resolving = {
    async resolve(...args: Parameters<RepositoryScopes["resolve"]>) {
      if (gate) { waiting++; await gate.promise; }
      return scopes.resolve(...args);
    },
  };
  // The only host ability used by workspaceDirectory is refresh of this exact workspace.
  const context = { paseo: { workspaces: { ref: () => ({ refresh: async () => ({ workspaceDirectory: repository }) }) } } } as unknown as PluginHandlerContext;
  const rpc = handlers();
  let authSessions = 0;
  const disposeWorkflow = registerWorkflowHandlers(rpc.server, resolving, jobs, {
    async createAuthSession(_ticket, signal) {
      authSessions++;
      return { signal, gitProcess: new GitProcess(), directory: "unused-local-test-session", close: async () => {} };
    },
  });
  const disposeChanges = registerChangeHandlers(rpc.server, resolving, jobs);
  const disposeConflicts = registerConflictHandlers(rpc.server, resolving, jobs);
  return {
    rpc, context, jobs, input: { workspaceId: "workspace", repositoryId: repositoryRecord.id },
    authSessions: () => authSessions,
    hold: () => { waiting = 0; gate = deferred<void>(); },
    async untilWaiting(count: number) {
      for (let attempt = 0; attempt < 200; attempt++) { if (waiting >= count) return; await immediate(); }
      throw new Error(`Expected ${count} suspended resolve calls, saw ${waiting}`);
    },
    release: () => { gate?.resolve(); gate = undefined; },
    close: () => { disposeWorkflow(); disposeChanges(); disposeConflicts(); lease.close(); scopes.close(); jobs.close(); },
  };
}

async function completed(jobs: JobService, ticket: JobTicket): Promise<JobSnapshot> {
  let terminal: JobSnapshot | undefined;
  await jobs.watch(ticket, async (snapshot) => { terminal = snapshot; }, new AbortController().signal);
  assert.ok(terminal);
  return terminal;
}

test("concurrent workflow start RPCs consume one preview once and retry after a lost response returns its original commit ticket", async () => temporary(async (repository) => {
  await writeFile(join(repository, "file.txt"), "next\n");
  await runGit(repository, ["add", "--", "file.txt"], { write: true });
  const test = await fixture(repository);
  try {
    const preview = await test.rpc.call(workflowPreviewRpc, { ...test.input, action: { kind: "commit", message: "exactly once" } }, test.context);
    const request = { ...test.input, previewId: preview.previewId, confirmed: false };
    test.hold();
    const first = test.rpc.call(workflowRunRpc, request, test.context);
    const second = test.rpc.call(workflowRunRpc, request, test.context);
    await test.untilWaiting(2); test.release();
    const [one, two] = await Promise.all([first, second]);
    assert.deepEqual(one, two);
    assert.deepEqual(test.jobs.find(request), one);
    assert.equal(test.jobs.starts, 1);
    assert.equal((await completed(test.jobs, one)).result?.type, "workflow");
    // Deliberately discard the initial response at this boundary, then resend the same request.
    const replay = await test.rpc.call(workflowRunRpc, request, test.context);
    assert.deepEqual(replay, one);
    assert.equal(test.authSessions(), 1);
    assert.equal((await runGit(repository, ["rev-list", "--count", "HEAD"])).stdout.toString().trim(), "2");
    assert.ok(!JSON.stringify(test.jobs.get(one)).includes(one.key), "ordinary snapshots must not broadcast the capability");
  } finally { test.close(); }
}));

async function mergeConflict(repository: string) {
  await runGit(repository, ["switch", "--quiet", "--create", "side"], { write: true });
  await writeFile(join(repository, "file.txt"), "theirs\n");
  await runGit(repository, ["commit", "--quiet", "-am", "theirs"], { write: true });
  await runGit(repository, ["switch", "--quiet", "main"], { write: true });
  await writeFile(join(repository, "file.txt"), "ours\n");
  await runGit(repository, ["commit", "--quiet", "-am", "ours"], { write: true });
  assert.equal((await runGit(repository, ["merge", "--no-edit", "side"], { write: true, allowedExitCodes: [0, 1] })).status, 1);
}

test("conflict resolution concurrent starts and lost-response retries retain one scoped operation", async () => temporary(async repository => {
  await mergeConflict(repository);
  await writeFile(join(repository, "file.txt"), "reviewed resolution\n");
  const test = await fixture(repository);
  try {
    const preview = await test.rpc.call(resolutionPreviewRpc, { ...test.input, paths: ["file.txt"] }, test.context);
    const request = { ...test.input, previewId: preview.previewId };
    for (const changed of [{ workspaceId: "other" }, { repositoryId: "other" }]) await assert.rejects(test.rpc.call(resolutionApplyRpc, { ...request, ...changed }, test.context), /another repository or workspace/);
    test.hold();
    const calls = [test.rpc.call(resolutionApplyRpc, request, test.context), test.rpc.call(resolutionApplyRpc, request, test.context)];
    await test.untilWaiting(2); test.release();
    const [one, two] = await Promise.all(calls);
    assert.deepEqual(one, two);
    assert.deepEqual(test.jobs.find(request), one);
    const result = await completed(test.jobs, one);
    assert.equal(result.result?.type === "conflict" ? result.result.results?.[0]?.ok : false, true);
    assert.deepEqual(await test.rpc.call(resolutionApplyRpc, request, test.context), one);
    for (const changed of [{ workspaceId: "other" }, { repositoryId: "other" }]) await assert.rejects(test.rpc.call(resolutionApplyRpc, { ...request, ...changed }, test.context), /another repository or workspace/);
    assert.equal(test.jobs.starts, 1);
    assert.equal((await runGit(repository, ["ls-files", "--unmerged", "-z"])).stdout.length, 0);
    assert.equal((await runGit(repository, ["show", ":file.txt"])).stdout.toString(), "reviewed resolution\n");
    assert.ok(!JSON.stringify(test.jobs.get(one)).includes(one.key));
  } finally { test.close(); }
}));

test("conflict resolution rejects a review that expires while repository resolution is suspended", async context => temporary(async repository => {
  await mergeConflict(repository);
  const test = await fixture(repository);
  try {
    const preview = await test.rpc.call(resolutionPreviewRpc, { ...test.input, paths: ["file.txt"] }, test.context);
    test.hold();
    const request = test.rpc.call(resolutionApplyRpc, { ...test.input, previewId: preview.previewId }, test.context);
    const rejection = assert.rejects(request, /expired.*Old reviews cannot be run again/);
    await test.untilWaiting(1);
    context.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    context.mock.timers.tick(120_000);
    test.release();
    await rejection;
    assert.equal(test.jobs.starts, 0);
    assert.ok((await runGit(repository, ["ls-files", "--unmerged", "-z"])).stdout.length);
  } finally { test.close(); }
}));

test("conflict resolution capacity rejection leaves its review available for the first accepted start", async () => temporary(async repository => {
  await mergeConflict(repository);
  await writeFile(join(repository, "file.txt"), "retry resolution after capacity\n");
  const jobs = new CountedJobs({ maxJobs: 1, retentionMs: 25 });
  const test = await fixture(repository, jobs);
  const blocker = deferred<JobResult>();
  try {
    const blockingTicket = jobs.start(async () => blocker.promise);
    const preview = await test.rpc.call(resolutionPreviewRpc, { ...test.input, paths: ["file.txt"] }, test.context);
    const request = { ...test.input, previewId: preview.previewId };
    await assert.rejects(test.rpc.call(resolutionApplyRpc, request, test.context), /Too many retained/);
    assert.equal(jobs.starts, 1);
    blocker.resolve({ type: "selection", applied: true });
    await completed(jobs, blockingTicket);
    await delay(40);
    const ticket = await test.rpc.call(resolutionApplyRpc, request, test.context);
    const result = await completed(jobs, ticket);
    assert.equal(result.result?.type === "conflict" ? result.result.results?.[0]?.ok : false, true);
    assert.equal(jobs.starts, 2);
  } finally { blocker.resolve({ type: "selection", applied: true }); test.close(); }
}));

test("conflict resolution retention follows completion and expired reviews cannot run again", async context => temporary(async repository => {
  await mergeConflict(repository);
  const test = await fixture(repository);
  try {
    const preview = await test.rpc.call(resolutionPreviewRpc, { ...test.input, paths: ["file.txt"] }, test.context);
    const request = { ...test.input, previewId: preview.previewId };
    const ticket = await test.rpc.call(resolutionApplyRpc, request, test.context);
    const result = await completed(test.jobs, ticket);
    context.mock.timers.enable({ apis: ["Date"], now: result.finishedAt! });
    context.mock.timers.tick(600_000 - 1);
    assert.deepEqual(await test.rpc.call(resolutionApplyRpc, request, test.context), ticket);
    context.mock.timers.tick(1);
    await assert.rejects(test.rpc.call(resolutionApplyRpc, request, test.context), /expired.*Old reviews cannot be run again/);
    assert.equal(test.jobs.starts, 1);
  } finally { test.close(); }
}));

test("conflict save intent retries share one job while mismatched scope, contents and action are rejected", async () => temporary(async repository => {
  await mergeConflict(repository);
  const test = await fixture(repository);
  try {
    const view = await test.rpc.call(conflictReadRpc, { ...test.input, path: "file.txt" }, test.context);
    const request = { ...test.input, path: "file.txt", fingerprint: view.fingerprint, content: "saved exactly once\n", requestId: "save-intent" };
    assert.equal(await test.rpc.call(conflictFindRpc, request, test.context), null);
    test.hold();
    const calls = [test.rpc.call(conflictSaveRpc, request, test.context), test.rpc.call(conflictSaveRpc, request, test.context)];
    await test.untilWaiting(2); test.release();
    const [one, two] = await Promise.all(calls);
    assert.deepEqual(one, two);
    const result = await completed(test.jobs, one);
    assert.equal(result.result?.type === "conflict" ? result.result.action : "missing", "saved");
    assert.deepEqual(await test.rpc.call(conflictFindRpc, request, test.context), one);
    await assert.rejects(test.rpc.call(conflictFindRpc, { ...request, content: "other" }, test.context), /different content/);
    assert.deepEqual(await test.rpc.call(conflictSaveRpc, request, test.context), one);
    for (const changed of [{ workspaceId: "other" }, { repositoryId: "other" }]) await assert.rejects(test.rpc.call(conflictSaveRpc, { ...request, ...changed }, test.context), /another repository or workspace/);
    for (const changed of [{ path: "other.txt" }, { fingerprint: "other" }, { content: "unexpected content\n" }]) await assert.rejects(test.rpc.call(conflictSaveRpc, { ...request, ...changed }, test.context), /different content or another action/);
    await assert.rejects(test.rpc.call(conflictDeleteRpc, { ...test.input, path: request.path, fingerprint: request.fingerprint, requestId: request.requestId, confirmed: true }, test.context), /different content or another action/);
    assert.equal(test.jobs.starts, 1);
    assert.equal(await readFile(join(repository, "file.txt"), "utf8"), request.content);
    assert.ok((await runGit(repository, ["ls-files", "--unmerged", "-z"])).stdout.length, "saving must not resolve or stage the conflict");
    assert.ok(!JSON.stringify(result).includes(one.key));
  } finally { test.close(); }
}));

test("conflict delete intent concurrent starts and a lost-response retry recover its original deletion ticket", async () => temporary(async repository => {
  await mergeConflict(repository);
  const test = await fixture(repository);
  try {
    const view = await test.rpc.call(conflictReadRpc, { ...test.input, path: "file.txt" }, test.context);
    const request = { ...test.input, path: "file.txt", fingerprint: view.fingerprint, requestId: "delete-intent", confirmed: true as const };
    test.hold();
    const calls = [test.rpc.call(conflictDeleteRpc, request, test.context), test.rpc.call(conflictDeleteRpc, request, test.context)];
    await test.untilWaiting(2); test.release();
    const [one, two] = await Promise.all(calls);
    assert.deepEqual(one, two);
    const result = await completed(test.jobs, one);
    assert.equal(result.result?.type === "conflict" ? result.result.results?.[0]?.ok : false, true);
    assert.deepEqual(await test.rpc.call(conflictDeleteRpc, request, test.context), one);
    for (const changed of [{ workspaceId: "other" }, { repositoryId: "other" }]) await assert.rejects(test.rpc.call(conflictDeleteRpc, { ...request, ...changed }, test.context), /another repository or workspace/);
    assert.equal(test.jobs.starts, 1);
    await assert.rejects(readFile(join(repository, "file.txt")), { code: "ENOENT" });
    assert.equal((await runGit(repository, ["ls-files", "--unmerged", "-z"])).stdout.length, 0);
  } finally { test.close(); }
}));

test("a failed direct intent remains recoverable and a new explicit intent can retry an unchanged snapshot", async () => temporary(async repository => {
  await mergeConflict(repository);
  const test = await fixture(repository);
  try {
    const view = await test.rpc.call(conflictReadRpc, { ...test.input, path: "file.txt" }, test.context);
    const request = { ...test.input, path: "file.txt", fingerprint: view.fingerprint, requestId: "locked-delete", confirmed: true as const };
    await writeFile(join(repository, ".git/index.lock"), "external lock owner\n");
    const failed = await test.rpc.call(conflictDeleteRpc, request, test.context);
    assert.equal((await completed(test.jobs, failed)).status, "failed");
    assert.equal(await readFile(join(repository, ".git/index.lock"), "utf8"), "external lock owner\n");
    await rm(join(repository, ".git/index.lock"));
    assert.equal((await test.rpc.call(conflictReadRpc, { ...test.input, path: "file.txt" }, test.context)).fingerprint, view.fingerprint);
    assert.deepEqual(await test.rpc.call(conflictDeleteRpc, request, test.context), failed);
    assert.equal(test.jobs.starts, 1);
    const retry = await test.rpc.call(conflictDeleteRpc, { ...request, requestId: "explicit-delete-retry" }, test.context);
    assert.notDeepEqual(retry, failed);
    const result = await completed(test.jobs, retry);
    assert.equal(result.result?.type === "conflict" ? result.result.results?.[0]?.ok : false, true);
    assert.equal(test.jobs.starts, 2);
  } finally { test.close(); }
}));

test("direct conflict start capacity failure does not consume its request intent", async () => temporary(async repository => {
  await mergeConflict(repository);
  const jobs = new CountedJobs({ maxJobs: 1, retentionMs: 25 });
  const test = await fixture(repository, jobs);
  const blocker = deferred<JobResult>();
  try {
    const view = await test.rpc.call(conflictReadRpc, { ...test.input, path: "file.txt" }, test.context);
    const request = { ...test.input, path: "file.txt", fingerprint: view.fingerprint, content: "save after capacity\n", requestId: "capacity-save" };
    const blockingTicket = jobs.start(async () => blocker.promise);
    await assert.rejects(test.rpc.call(conflictSaveRpc, request, test.context), /Too many retained/);
    assert.equal(jobs.starts, 1);
    blocker.resolve({ type: "selection", applied: true });
    await completed(jobs, blockingTicket);
    await delay(40);
    const ticket = await test.rpc.call(conflictSaveRpc, request, test.context);
    const result = await completed(jobs, ticket);
    assert.equal(result.result?.type === "conflict" ? result.result.action : "missing", "saved");
    assert.equal(jobs.starts, 2);
    assert.equal(await readFile(join(repository, "file.txt"), "utf8"), request.content);
  } finally { blocker.resolve({ type: "selection", applied: true }); test.close(); }
}));

test("after a direct intent's recovery window expires, its snapshot is checked again before any mutation", async context => temporary(async repository => {
  await mergeConflict(repository);
  const test = await fixture(repository);
  try {
    const view = await test.rpc.call(conflictReadRpc, { ...test.input, path: "file.txt" }, test.context);
    const request = { ...test.input, path: "file.txt", fingerprint: view.fingerprint, content: "initial saved resolution\n", requestId: "retained-save" };
    const ticket = await test.rpc.call(conflictSaveRpc, request, test.context);
    const result = await completed(test.jobs, ticket);
    await writeFile(join(repository, "file.txt"), "external edit after save\n");
    context.mock.timers.enable({ apis: ["Date"], now: result.finishedAt! });
    context.mock.timers.tick(600_000 - 1);
    assert.deepEqual(await test.rpc.call(conflictSaveRpc, request, test.context), ticket);
    assert.equal(test.jobs.starts, 1);
    context.mock.timers.tick(1);
    const checkedAgain = await test.rpc.call(conflictSaveRpc, request, test.context);
    assert.notDeepEqual(checkedAgain, ticket);
    const rejected = await completed(test.jobs, checkedAgain);
    assert.equal(rejected.status, "failed");
    assert.match(rejected.error ?? "", /content or index changed/);
    assert.equal(await readFile(join(repository, "file.txt"), "utf8"), "external edit after save\n");
  } finally { test.close(); }
}));

test("concurrent publication RPC retries retain one capability and one real bare-remote update", async () => temporary(async (repository, directory) => {
  const remote = join(directory, "remote.git");
  await runGit(directory, ["init", "--bare", "--quiet", "--initial-branch=main", remote]);
  await runGit(repository, ["remote", "add", "origin", remote]);
  const evidence = join(directory, "received.log");
  const hook = join(remote, "hooks/pre-receive");
  await writeFile(hook, `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(evidence)},'receive\\n');process.stdin.resume();\n`);
  await chmod(hook, 0o755);
  const test = await fixture(repository);
  try {
    const preview = await test.rpc.call(workflowPreviewRpc, { ...test.input, action: { kind: "publish", remote: "origin", localBranch: "main", remoteBranch: "main" } }, test.context);
    const request = { ...test.input, previewId: preview.previewId, confirmed: false };
    test.hold();
    const calls = [test.rpc.call(workflowRunRpc, request, test.context), test.rpc.call(workflowRunRpc, request, test.context)];
    await test.untilWaiting(2); test.release();
    const [one, two] = await Promise.all(calls);
    assert.deepEqual(one, two);
    const result = await completed(test.jobs, one);
    assert.equal(result.result?.type === "workflow" ? result.result.result.state : "missing", "succeeded");
    assert.deepEqual(await test.rpc.call(workflowRunRpc, request, test.context), one);
    assert.equal(test.jobs.starts, 1);
    assert.equal(await readFile(evidence, "utf8"), "receive\n");
    assert.deepEqual((await runGit(remote, ["rev-parse", "refs/heads/main"])).stdout, (await runGit(repository, ["rev-parse", "HEAD"])).stdout);
  } finally { test.close(); }
}));

test("concurrent change apply RPCs and retries share one real stage operation", async () => temporary(async (repository) => {
  await writeFile(join(repository, "file.txt"), "staged once\n");
  const test = await fixture(repository);
  try {
    const preview = await test.rpc.call(previewChangesRpc, { ...test.input, group: "worktree", action: "stage", paths: ["file.txt"] }, test.context);
    const request = { ...test.input, previewId: preview.previewId };
    test.hold();
    const calls = [test.rpc.call(applyChangesRpc, request, test.context), test.rpc.call(applyChangesRpc, request, test.context)];
    await test.untilWaiting(2); test.release();
    const [one, two] = await Promise.all(calls);
    assert.deepEqual(one, two);
    const result = await completed(test.jobs, one);
    assert.equal(result.result?.type === "changes" ? result.result.results[0]?.ok : false, true);
    assert.deepEqual(await test.rpc.call(applyChangesRpc, request, test.context), one);
    for (const changed of [{ workspaceId: "other" }, { repositoryId: "other" }]) await assert.rejects(test.rpc.call(applyChangesRpc, { ...request, ...changed }, test.context), /another workspace or repository/);
    assert.equal(test.jobs.starts, 1);
    assert.equal((await runGit(repository, ["show", ":file.txt"])).stdout.toString(), "staged once\n");
  } finally { test.close(); }
}));

test("change response-loss retry recovers the deletion job instead of trying to discard the missing file again", async () => temporary(async (repository) => {
  await writeFile(join(repository, "untracked.txt"), "remove only after review\n");
  const test = await fixture(repository);
  try {
    const preview = await test.rpc.call(previewChangesRpc, { ...test.input, group: "worktree", action: "discard", paths: ["untracked.txt"] }, test.context);
    const request = { ...test.input, previewId: preview.previewId };
    const original = await test.rpc.call(applyChangesRpc, request, test.context);
    await completed(test.jobs, original);
    await assert.rejects(readFile(join(repository, "untracked.txt")), { code: "ENOENT" });
    assert.deepEqual(await test.rpc.call(applyChangesRpc, request, test.context), original);
    assert.equal(test.jobs.starts, 1);
  } finally { test.close(); }
}));

test("started capabilities cannot be retrieved from another workspace/repository and confirmations still apply", async () => temporary(async (repository) => {
  await writeFile(join(repository, "file.txt"), "smart\n");
  const test = await fixture(repository);
  try {
    const preview = await test.rpc.call(workflowPreviewRpc, { ...test.input, action: { kind: "commit", message: "confirmed" } }, test.context);
    const request = { ...test.input, previewId: preview.previewId, confirmed: false };
    await assert.rejects(test.rpc.call(workflowRunRpc, request, test.context), /confirm/i);
    assert.equal(test.jobs.starts, 0);
    const ticket = await test.rpc.call(workflowRunRpc, { ...request, confirmed: true }, test.context);
    await completed(test.jobs, ticket);
    await assert.rejects(test.rpc.call(workflowRunRpc, request, test.context), /confirm/i);
    for (const changed of [{ workspaceId: "other" }, { repositoryId: "other" }]) {
      await assert.rejects(test.rpc.call(workflowRunRpc, { ...request, confirmed: true, ...changed }, test.context), /another workspace or repository/);
    }
    assert.equal(test.jobs.starts, 1);
    const blocked = await test.rpc.call(workflowPreviewRpc, { ...test.input, action: { kind: "commit", message: "" } }, test.context);
    await assert.rejects(test.rpc.call(workflowRunRpc, { ...test.input, previewId: blocked.previewId, confirmed: true }, test.context), /commit message|staged changes/i);
    assert.equal(test.jobs.starts, 1);
  } finally { test.close(); }
}));

test("retained workflow tickets remain recoverable until the ten-minute completed-job boundary and cannot restart afterward", async (context) => temporary(async (repository) => {
  await writeFile(join(repository, "file.txt"), "next\n");
  await runGit(repository, ["add", "--", "file.txt"], { write: true });
  const test = await fixture(repository);
  try {
    const preview = await test.rpc.call(workflowPreviewRpc, { ...test.input, action: { kind: "commit", message: "retained" } }, test.context);
    const request = { ...test.input, previewId: preview.previewId, confirmed: false };
    const ticket = await test.rpc.call(workflowRunRpc, request, test.context);
    const result = await completed(test.jobs, ticket);
    context.mock.timers.enable({ apis: ["Date"], now: result.finishedAt! });
    context.mock.timers.tick(600_000 - 1);
    assert.deepEqual(await test.rpc.call(workflowRunRpc, request, test.context), ticket);
    context.mock.timers.tick(1);
    await assert.rejects(test.rpc.call(workflowRunRpc, request, test.context), /expired.*Old reviews cannot be run again/i);
    assert.equal(test.jobs.starts, 1);
  } finally { test.close(); }
}));

test("change review expiration is rechecked after an awaited repository resolve", async (context) => temporary(async (repository) => {
  await writeFile(join(repository, "file.txt"), "unstaged\n");
  const test = await fixture(repository);
  try {
    const preview = await test.rpc.call(previewChangesRpc, { ...test.input, group: "worktree", action: "stage", paths: ["file.txt"] }, test.context);
    test.hold();
    const pending = test.rpc.call(applyChangesRpc, { ...test.input, previewId: preview.previewId }, test.context);
    const rejection = assert.rejects(pending, /expired/i);
    await test.untilWaiting(1);
    context.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    context.mock.timers.tick(120_001);
    test.release();
    await rejection;
    assert.equal(test.jobs.starts, 0);
    assert.equal((await runGit(repository, ["show", ":file.txt"])).stdout.toString(), "base\n");
  } finally { test.close(); }
}));

test("a start-capacity failure preserves the pending review because no job was accepted", async () => temporary(async (repository) => {
  await writeFile(join(repository, "file.txt"), "next\n");
  await runGit(repository, ["add", "--", "file.txt"], { write: true });
  const jobs = new CountedJobs({ maxJobs: 1, retentionMs: 25 });
  const occupied = jobs.start(async () => ({ type: "selection", applied: true }));
  await completed(jobs, occupied);
  const test = await fixture(repository, jobs);
  try {
    // Refill after the fixture's real Git work so capacity is deterministically occupied.
    await delay(30);
    const blocker = deferred<JobResult>();
    const blockingTicket = jobs.start(async () => blocker.promise);
    const preview = await test.rpc.call(workflowPreviewRpc, { ...test.input, action: { kind: "commit", message: "retry accepted start" } }, test.context);
    const request = { ...test.input, previewId: preview.previewId, confirmed: false };
    await assert.rejects(test.rpc.call(workflowRunRpc, request, test.context), /Too many retained/);
    const before = jobs.starts;
    blocker.resolve({ type: "selection", applied: true });
    await completed(jobs, blockingTicket);
    await delay(40);
    const ticket = await test.rpc.call(workflowRunRpc, request, test.context);
    assert.equal(jobs.starts, before + 1);
    assert.equal((await completed(jobs, ticket)).result?.type, "workflow");
  } finally { test.close(); }
}));
