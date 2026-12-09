import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { actionSchema, catalogSchema, previewSchema, workflowResultSchema, type WorkflowAction } from "../shared/workflow-data.ts";
import { GitProcess, runGit, type ScopedGit } from "../server/git-process.ts";
import { previewWorkflow, readWorkflowCatalog, runWorkflow, type RunWorkflowOptions } from "../server/workflows.ts";

async function temporary(work: (repository: string, directory: string) => Promise<void>) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "paseo-gittree-workflows-")));
  const repository = join(directory, "repo");
  await mkdir(repository);
  try {
    await runGit(repository, ["init", "--quiet", "--initial-branch=main"]);
    await configure(repository);
    await work(repository, directory);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

async function configure(repository: string) {
  for (const [key, value] of [["user.name", "GitTree Test"], ["user.email", "gittree@example.invalid"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) await runGit(repository, ["config", key, value]);
}

async function commit(repository: string, files: Record<string, string>, message = "seed") {
  for (const [path, value] of Object.entries(files)) {
    await mkdir(join(repository, path, ".."), { recursive: true });
    await writeFile(join(repository, path), value);
  }
  await runGit(repository, ["add", "--all"], { write: true });
  await runGit(repository, ["commit", "--quiet", "-m", message], { write: true });
}

const head = async (repository: string) => (await runGit(repository, ["rev-parse", "HEAD"])).stdout.toString().trim();
async function perform(repository: string, action: WorkflowAction, options: RunWorkflowOptions = {}) {
  const preview = await previewWorkflow(repository, action, options);
  const result = await runWorkflow(repository, preview, options);
  workflowResultSchema.parse(result);
  return { preview, result };
}

test("commit and push preserves staged scope and reports the created commit", async () => temporary(async (repository, directory) => {
  await commit(repository, { "file.txt": "base\n" });
  const remote = join(directory, "remote.git");
  await runGit(directory, ["init", "--bare", "--quiet", remote]);
  await runGit(repository, ["remote", "add", "origin", remote]);
  await runGit(repository, ["push", "--set-upstream", "origin", "main"]);
  await writeFile(join(repository, "file.txt"), "staged\n");
  await runGit(repository, ["add", "file.txt"]);
  await writeFile(join(repository, "file.txt"), "working\n");
  const { result } = await perform(repository, { kind: "commit", message: "commit and push", after: "push" });
  assert.equal(result.state, "succeeded");
  assert.equal(result.committedOid, await head(repository));
  assert.deepEqual(result.steps.map(step => [step.name, step.state]), [["commit", "succeeded"], ["push", "succeeded"]]);
  assert.equal((await runGit(remote, ["show", "main:file.txt"])).stdout.toString(), "staged\n");
  assert.equal(await readFile(join(repository, "file.txt"), "utf8"), "working\n");
}));

test("failed push retains the successful commit and a remote-only retry creates no extra commit", async () => temporary(async (repository, directory) => {
  await commit(repository, { "file.txt": "base\n" });
  const remote = join(directory, "remote.git");
  await runGit(directory, ["init", "--bare", "--quiet", remote]);
  await runGit(repository, ["remote", "add", "origin", remote]);
  await runGit(repository, ["push", "--set-upstream", "origin", "main"]);
  const before = await head(repository);
  const hook = join(remote, "hooks", "pre-receive");
  await writeFile(hook, "#!/bin/sh\necho controlled-push-rejection >&2\nexit 1\n", { mode: 0o755 });
  await writeFile(join(repository, "file.txt"), "next\n");
  const { result } = await perform(repository, { kind: "commit", message: "keep this commit", after: "push" }, { confirmed: true });
  assert.equal(result.state, "failed");
  assert.notEqual(result.committedOid, before);
  assert.equal(result.committedOid, await head(repository));
  assert.deepEqual(result.steps.filter(step => !step.name.startsWith("stage:")).map(step => [step.name, step.state]), [["commit", "succeeded"], ["push", "failed"]]);
  assert.equal((await runGit(remote, ["rev-parse", "main"])).stdout.toString().trim(), before);
  await rm(hook);
  const retry = await perform(repository, { kind: "push" });
  assert.equal(retry.result.state, "succeeded");
  assert.equal(await head(repository), result.committedOid);
  assert.equal((await runGit(repository, ["rev-list", "--count", "HEAD"])).stdout.toString().trim(), "2");
}));

test("first commit and publication require exact confirmations before any write", async () => temporary(async (repository, directory) => {
  const remote = join(directory, "remote.git");
  await runGit(directory, ["init", "--bare", "--quiet", remote]);
  await runGit(repository, ["remote", "add", "origin", remote]);
  await writeFile(join(repository, "first.txt"), "first\n");
  const action: WorkflowAction = { kind: "commit", message: "first publication", after: "push", publish: { remote: "origin", remoteBranch: "main" } };
  const preview = await previewWorkflow(repository, action);
  assert.deepEqual(preview.blockers, []);
  assert.deepEqual(preview.confirmations, ["stage-all", "publish"]);
  const denied = await runWorkflow(repository, preview);
  assert.equal(denied.code, "CONFIRMATION_REQUIRED");
  assert.equal((await runGit(repository, ["ls-files", "--stage"])).stdout.length, 0);
  const result = await runWorkflow(repository, preview, { confirmed: true });
  assert.equal(result.state, "succeeded");
  assert.equal((await readWorkflowCatalog(repository)).upstream, "origin/main");
  assert.equal((await runGit(remote, ["rev-parse", "main"])).stdout.toString().trim(), result.committedOid);
}));

test("commit and sync keeps the local commit and skips push when pull conflicts", async () => temporary(async (repository, directory) => {
  await commit(repository, { "file.txt": "base\n" });
  const remote = join(directory, "remote.git");
  await runGit(directory, ["init", "--bare", "--quiet", remote]);
  await runGit(repository, ["remote", "add", "origin", remote]);
  await runGit(repository, ["push", "--set-upstream", "origin", "main"]);
  await runGit(repository, ["config", "pull.rebase", "false"]);
  const peer = join(directory, "peer");
  await runGit(directory, ["clone", "--quiet", "--branch", "main", remote, peer]);
  await configure(peer);
  await commit(peer, { "file.txt": "remote\n" }, "remote change");
  await runGit(peer, ["push"]);
  await writeFile(join(repository, "file.txt"), "local\n");
  const { result } = await perform(repository, { kind: "commit", message: "local change", after: "sync" }, { confirmed: true });
  assert.equal(result.state, "needs-resolution");
  assert.equal(result.committedOid, await head(repository));
  assert.deepEqual(result.steps.filter(step => !step.name.startsWith("stage:")).map(step => [step.name, step.state]), [["commit", "succeeded"], ["pull", "failed"], ["push", "skipped"]]);
  assert.equal((await runGit(remote, ["rev-parse", "main"])).stdout.toString().trim(), await head(peer));
}));

test("commits only the staged index and exposes schema-valid catalog and preview data", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": "base\n" });
  await writeFile(join(repository, "file.txt"), "staged\n");
  await runGit(repository, ["add", "--", "file.txt"], { write: true });
  await writeFile(join(repository, "file.txt"), "working\n");
  const { preview, result } = await perform(repository, { kind: "commit", message: "index only" });
  previewSchema.parse(preview);
  catalogSchema.parse(await readWorkflowCatalog(repository));
  assert.deepEqual(preview.confirmations, []);
  assert.equal(result.state, "succeeded");
  assert.equal((await runGit(repository, ["show", "HEAD:file.txt"])).stdout.toString(), "staged\n");
  assert.equal(await readFile(join(repository, "file.txt"), "utf8"), "working\n");
  assert.deepEqual(result.steps.map(({ name, state }) => [name, state]), [["commit", "succeeded"]]);
}));

test("smart commit in an unborn repo requires exact confirmation and stages its explicit paths", async () => temporary(async (repository) => {
  await writeFile(join(repository, "one.txt"), "one\n");
  await writeFile(join(repository, "two.txt"), "two\n");
  const preview = await previewWorkflow(repository, { kind: "commit", message: "first" });
  assert.equal(preview.stageAll, true);
  assert.deepEqual(preview.paths.sort(), ["one.txt", "two.txt"]);
  assert.deepEqual(preview.confirmations, ["stage-all"]);
  const refused = await runWorkflow(repository, preview);
  assert.equal(refused.state, "failed");
  assert.equal(refused.code, "CONFIRMATION_REQUIRED");
  assert.equal((await runGit(repository, ["ls-files", "-z"])).stdout.length, 0);
  const events: string[] = [];
  const result = await runWorkflow(repository, preview, { confirmed: true, onStep: (progress) => { events.push(progress.phase); } });
  assert.equal(result.state, "succeeded");
  assert.equal(result.steps.filter((step) => step.state === "succeeded").length, 3);
  assert.ok(events.includes("stage:one.txt"));
  assert.equal((await runGit(repository, ["ls-tree", "--name-only", "HEAD"])).stdout.toString(), "one.txt\ntwo.txt\n");
}));

test("smart commit refuses nested repositories and stale same-size bytes with restored timestamps", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": "base\n" });
  await writeFile(join(repository, "file.txt"), "next\n");
  const preview = await previewWorkflow(repository, { kind: "commit", message: "next" });
  const metadata = await stat(join(repository, "file.txt"));
  await writeFile(join(repository, "file.txt"), "evil\n");
  await utimes(join(repository, "file.txt"), metadata.atime, metadata.mtime);
  const stale = await runWorkflow(repository, preview, { confirmed: true });
  assert.equal(stale.code, "STALE_PREVIEW");
  assert.equal((await runGit(repository, ["show", "HEAD:file.txt"])).stdout.toString(), "base\n");
  await mkdir(join(repository, "nested"));
  await runGit(join(repository, "nested"), ["init", "--quiet"]);
  await writeFile(join(repository, "nested/private.txt"), "nested\n");
  const blocked = await previewWorkflow(repository, { kind: "commit", message: "should not embed" });
  assert.ok(blocked.blockers.some((message) => /nested/i.test(message)));
  const refused = await runWorkflow(repository, blocked, { confirmed: true });
  assert.equal(refused.state, "failed");
  assert.equal((await runGit(repository, ["ls-files", "--stage", "--", "nested"])).stdout.length, 0);
}));

test("hook failures preserve staged smart-commit content and retain identity and hook execution", async () => temporary(async (repository, directory) => {
  await commit(repository, { "file.txt": "base\n" });
  const evidence = join(directory, "hook-evidence");
  const hook = join(repository, ".git/hooks/pre-commit");
  await writeFile(hook, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(evidence)},process.env.TEST_WORKFLOW_IDENTITY||'missing');process.stderr.write('controlled hook rejection\\n');process.exit(1);\n`);
  await chmod(hook, 0o755);
  await writeFile(join(repository, "file.txt"), "next\n");
  const runner = new GitProcess({ env: { TEST_WORKFLOW_IDENTITY: "kept" } });
  const { result } = await perform(repository, { kind: "commit", message: "must fail" }, { confirmed: true, gitProcess: runner });
  assert.equal(result.state, "failed");
  assert.equal(await readFile(evidence, "utf8"), "kept");
  assert.match(result.error!, /controlled hook rejection/);
  assert.equal(result.steps.find((step) => step.name === "stage:file.txt")!.state, "succeeded");
  assert.equal(result.steps.find((step) => step.name === "commit")!.state, "failed");
  assert.equal((await runGit(repository, ["show", ":file.txt"])).stdout.toString(), "next\n");
  assert.equal((await runGit(repository, ["show", "HEAD:file.txt"])).stdout.toString(), "base\n");
}));

test("a partially failed smart stage-all stops commit and reports the files already staged", async () => temporary(async (repository) => {
  await commit(repository, { ".gitattributes": "b.bad filter=reject\n", "seed": "base\n" });
  await runGit(repository, ["config", "filter.reject.clean", "false"]);
  await runGit(repository, ["config", "filter.reject.required", "true"]);
  await writeFile(join(repository, "a.txt"), "stage this first\n");
  await writeFile(join(repository, "b.bad"), "filter will reject\n");
  const before = await head(repository);
  const { result } = await perform(repository, { kind: "commit", message: "must not partially commit" }, { confirmed: true });
  assert.equal(result.state, "failed");
  assert.equal(result.steps.find((step) => step.name === "stage:a.txt")!.state, "succeeded");
  assert.equal(result.steps.find((step) => step.name === "stage:b.bad")!.state, "failed");
  assert.equal(result.steps.find((step) => step.name === "commit")!.state, "skipped");
  assert.equal((await runGit(repository, ["show", ":a.txt"])).stdout.toString(), "stage this first\n");
  assert.equal(await head(repository), before);
}));

test("smart commit refuses an externally staged extra file after its confirmed paths were staged", async () => temporary(async (repository) => {
  await commit(repository, { "seed": "base\n" });
  await writeFile(join(repository, "a.txt"), "planned\n");
  const before = await head(repository);
  let injected = false;
  const { result } = await perform(repository, { kind: "commit", message: "only reviewed paths" }, { confirmed: true, onStep: async (progress) => {
    if (!injected && progress.steps.some((step) => step.name === "stage:a.txt" && step.state === "succeeded")) {
      injected = true;
      await writeFile(join(repository, "external.txt"), "external terminal staged this\n");
      // Deliberately bypass the plugin queue to represent an independent terminal Git process.
      await runGit(repository, ["add", "--", "external.txt"]);
    }
  } });
  assert.equal(result.code, "STALE_PREVIEW");
  assert.equal(result.steps.find((step) => step.name === "commit")!.state, "skipped");
  assert.equal(await head(repository), before);
  assert.equal((await runGit(repository, ["show", ":external.txt"])).stdout.toString(), "external terminal staged this\n");
}));

test("amend requires rewrite confirmation, preserves author and rejects a changed HEAD", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": "one\n" });
  const first = await head(repository);
  const preview = await previewWorkflow(repository, { kind: "amend", message: "amended message" });
  assert.deepEqual(preview.confirmations, ["amend"]);
  assert.equal((await runWorkflow(repository, preview)).code, "CONFIRMATION_REQUIRED");
  const amended = await runWorkflow(repository, preview, { confirmed: true });
  assert.equal(amended.state, "succeeded");
  assert.notEqual(await head(repository), first);
  assert.equal((await runGit(repository, ["log", "-1", "--format=%an <%ae>|%s"])).stdout.toString(), "GitTree Test <gittree@example.invalid>|amended message\n");
  const stale = await previewWorkflow(repository, { kind: "amend", message: "old preview" });
  await runGit(repository, ["commit", "--quiet", "--allow-empty", "-m", "external"], { write: true });
  assert.equal((await runWorkflow(repository, stale, { confirmed: true })).code, "STALE_PREVIEW");
}));

test("amend action keeps message-required requests compatible and accepts explicit HEAD reuse", () => {
  assert.deepEqual(actionSchema.parse({ kind: "amend", message: "replacement" }), { kind: "amend", message: "replacement" });
  assert.deepEqual(actionSchema.parse({ kind: "amend", reuseMessage: false, message: "replacement" }), { kind: "amend", reuseMessage: false, message: "replacement" });
  assert.deepEqual(actionSchema.parse({ kind: "amend", reuseMessage: true }), { kind: "amend", reuseMessage: true });
  assert.throws(() => actionSchema.parse({ kind: "amend" }));
  assert.throws(() => actionSchema.parse({ kind: "amend", reuseMessage: false }));
});

test("amend reusing HEAD preserves its multiline message and author while committing only the staged index", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": "base\n" }, "Original subject\n\nOriginal body.\nAnother line.");
  const original = (await runGit(repository, ["show", "-s", "--format=%B%x00%an%x00%ae%x00%aI", "HEAD"])).stdout;
  await runGit(repository, ["config", "user.name", "Current Committer"]);
  await runGit(repository, ["config", "user.email", "committer@example.invalid"]);
  await writeFile(join(repository, "file.txt"), "staged\n");
  await runGit(repository, ["add", "--", "file.txt"], { write: true });
  await writeFile(join(repository, "file.txt"), "working\n");
  const commits: Array<{ args: readonly string[]; input: string | Buffer | undefined }> = [];
  class ObservedGitProcess extends GitProcess {
    override async withWrite<T>(cwd: string, work: (git: ScopedGit) => Promise<T>, options: { signal?: AbortSignal } = {}): Promise<T> {
      return super.withWrite(cwd, git => work((args, settings) => {
        if (args[0] === "commit") commits.push({ args, input: settings?.input });
        return git(args, settings);
      }), options);
    }
  }
  const { preview, result } = await perform(repository, { kind: "amend", reuseMessage: true }, { confirmed: true, gitProcess: new ObservedGitProcess() });
  previewSchema.parse(preview);
  assert.deepEqual(preview.confirmations, ["amend"]);
  assert.equal(preview.stageAll, false);
  assert.deepEqual(preview.paths, ["file.txt"]);
  assert.equal(result.state, "succeeded", result.error);
  assert.deepEqual(commits, [{ args: ["commit", "--amend", "-C", "HEAD"], input: undefined }]);
  assert.deepEqual((await runGit(repository, ["show", "-s", "--format=%B%x00%an%x00%ae%x00%aI", "HEAD"])).stdout, original);
  assert.equal((await runGit(repository, ["show", "-s", "--format=%cn <%ce>", "HEAD"])).stdout.toString(), "Current Committer <committer@example.invalid>\n");
  assert.equal((await runGit(repository, ["show", "HEAD:file.txt"])).stdout.toString(), "staged\n");
  assert.equal(await readFile(join(repository, "file.txt"), "utf8"), "working\n");
}));

test("amend reusing HEAD requires confirmation before smart staging its explicit paths", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": "base\n" }, "Keep this message");
  await writeFile(join(repository, "file.txt"), "next\n");
  await writeFile(join(repository, "new.txt"), "new\n");
  const preview = await previewWorkflow(repository, { kind: "amend", reuseMessage: true });
  assert.equal(preview.stageAll, true);
  assert.deepEqual(preview.confirmations, ["amend", "stage-all"]);
  assert.deepEqual(preview.paths.sort(), ["file.txt", "new.txt"]);
  assert.equal((await runWorkflow(repository, preview)).code, "CONFIRMATION_REQUIRED");
  assert.equal((await runGit(repository, ["diff", "--cached", "--name-only"])).stdout.length, 0);
  const result = await runWorkflow(repository, preview, { confirmed: true });
  assert.equal(result.state, "succeeded", result.error);
  assert.equal((await runGit(repository, ["show", "HEAD:file.txt"])).stdout.toString(), "next\n");
  assert.equal((await runGit(repository, ["show", "HEAD:new.txt"])).stdout.toString(), "new\n");
  assert.equal((await runGit(repository, ["show", "-s", "--format=%s", "HEAD"])).stdout.toString(), "Keep this message\n");
  assert.deepEqual(result.steps.map(step => [step.name, step.state]), [["stage:file.txt", "succeeded"], ["stage:new.txt", "succeeded"], ["amend", "succeeded"]]);
}));

test("amend reusing HEAD permits a clean repository while legacy amend still requires a message", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": "base\n" }, "Keep this message");
  const original = (await runGit(repository, ["show", "-s", "--format=%B%x00%T%x00%P", "HEAD"])).stdout;
  const legacy = await previewWorkflow(repository, { kind: "amend", message: "" });
  assert.ok(legacy.blockerIssues?.some(issue => issue?.code === "COMMIT_MESSAGE_REQUIRED"));
  const { preview, result } = await perform(repository, { kind: "amend", reuseMessage: true }, { confirmed: true });
  assert.deepEqual(preview.blockers, []);
  assert.deepEqual(preview.paths, []);
  assert.equal(preview.stageAll, false);
  assert.equal(result.state, "succeeded", result.error);
  assert.deepEqual((await runGit(repository, ["show", "-s", "--format=%B%x00%T%x00%P", "HEAD"])).stdout, original);
}));

test("amend reusing HEAD blocks an unborn repository before staging any changes", async () => temporary(async repository => {
  await writeFile(join(repository, "file.txt"), "first\n");
  const preview = await previewWorkflow(repository, { kind: "amend", reuseMessage: true });
  assert.ok(preview.blockerIssues?.some(issue => issue?.code === "AMEND_NO_HEAD"));
  assert.ok(!preview.blockerIssues?.some(issue => issue?.code === "COMMIT_MESSAGE_REQUIRED"));
  assert.equal((await runWorkflow(repository, preview, { confirmed: true })).code, "WORKFLOW_BLOCKED");
  assert.equal((await runGit(repository, ["ls-files", "--stage"])).stdout.length, 0);
  assert.equal((await readWorkflowCatalog(repository)).head, null);
}));

test("amend reusing HEAD blocks actual conflicts without changing the index", async () => temporary(async repository => {
  const { side, main } = await conflictFixture(repository);
  await runGit(repository, ["merge", "--no-edit", side], { allowedExitCodes: [1], write: true });
  const index = (await runGit(repository, ["ls-files", "--stage", "-z"])).stdout;
  const preview = await previewWorkflow(repository, { kind: "amend", reuseMessage: true });
  assert.ok(preview.blockerIssues?.some(issue => issue?.code === "COMMIT_CONFLICTS"));
  assert.ok(preview.blockerIssues?.some(issue => issue?.code === "WORKFLOW_IN_PROGRESS"));
  const result = await runWorkflow(repository, preview, { confirmed: true });
  assert.equal(result.code, "WORKFLOW_BLOCKED");
  assert.equal(await head(repository), main);
  assert.deepEqual((await runGit(repository, ["ls-files", "--stage", "-z"])).stdout, index);
}));

test("amend reusing HEAD rejects a stale HEAD without rewriting the newer commit", async () => temporary(async repository => {
  await commit(repository, { "file.txt": "base\n" });
  const preview = await previewWorkflow(repository, { kind: "amend", reuseMessage: true });
  await runGit(repository, ["commit", "--quiet", "--allow-empty", "-m", "external"], { write: true });
  const newer = await head(repository);
  const result = await runWorkflow(repository, preview, { confirmed: true });
  assert.equal(result.code, "STALE_PREVIEW");
  assert.equal(await head(repository), newer);
  assert.ok(result.steps.every(step => step.state === "skipped"));
}));

test("amend reusing HEAD runs hooks and preserves smart-staged content after hook rejection", async () => temporary(async (repository, directory) => {
  await commit(repository, { "file.txt": "base\n" }, "Original message");
  const before = await head(repository);
  const evidence = join(directory, "amend-hook-evidence");
  const hook = join(repository, ".git/hooks/pre-commit");
  await writeFile(hook, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(evidence)},process.env.TEST_WORKFLOW_IDENTITY||'missing');process.stderr.write('controlled amend hook rejection\\n');process.exit(1);\n`);
  await chmod(hook, 0o755);
  await writeFile(join(repository, "file.txt"), "next\n");
  const runner = new GitProcess({ env: { TEST_WORKFLOW_IDENTITY: "kept" } });
  const { result } = await perform(repository, { kind: "amend", reuseMessage: true }, { confirmed: true, gitProcess: runner });
  assert.equal(result.state, "failed");
  assert.match(result.error!, /controlled amend hook rejection/);
  assert.equal(await readFile(evidence, "utf8"), "kept");
  assert.deepEqual(result.steps.map(step => [step.name, step.state]), [["stage:file.txt", "succeeded"], ["amend", "failed"]]);
  assert.equal((await runGit(repository, ["show", ":file.txt"])).stdout.toString(), "next\n");
  assert.equal((await runGit(repository, ["show", "HEAD:file.txt"])).stdout.toString(), "base\n");
  assert.equal(await head(repository), before);
}));

test("creates, switches, renames and safely deletes branches, with expected OID validation", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": "one\n" });
  const oid = await head(repository);
  assert.equal((await perform(repository, { kind: "branch.create", name: "topic", startOid: oid, checkout: true })).result.state, "succeeded");
  assert.equal((await readWorkflowCatalog(repository)).branch, "topic");
  assert.equal((await perform(repository, { kind: "branch.rename", branch: "topic", name: "renamed", expectedOid: oid })).result.state, "succeeded");
  assert.equal((await perform(repository, { kind: "branch.switch", branch: "main", expectedOid: oid })).result.state, "succeeded");
  assert.equal((await perform(repository, { kind: "branch.delete", branch: "renamed", expectedOid: oid })).result.state, "succeeded");
  const invalid = await previewWorkflow(repository, { kind: "branch.create", name: "--force", startOid: oid, checkout: false });
  assert.ok(invalid.blockers.length);
  const stale = await previewWorkflow(repository, { kind: "branch.switch", branch: "main", expectedOid: "0".repeat(40) });
  assert.ok(stale.blockers.some((message) => /changed/i.test(message)));
}));

test("creating from current HEAD rejects a stale form after amend or commit while explicit historical starts remain supported", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": "base\n" });
  for (const mutation of ["amend", "commit"] as const) {
    const previous = (await readWorkflowCatalog(repository)).head!;
    await runGit(repository, ["commit", "--quiet", ...mutation === "amend" ? ["--amend"] : ["--allow-empty"], "-m", `HEAD moved by ${mutation}`], { write: true });
    const current = await head(repository); assert.notEqual(current, previous);
    const branch = `stale-${mutation}`;
    const blocked = await previewWorkflow(repository, { kind: "branch.create", name: branch, startOid: previous, expectedHead: previous, checkout: false });
    assert.ok(blocked.blockers.some(message => /HEAD changed.*Refresh/i.test(message)));
    assert.equal((await runWorkflow(repository, blocked)).code, "WORKFLOW_BLOCKED");
    assert.equal((await runGit(repository, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { allowedExitCodes: [0, 1] })).status, 1);
    assert.equal(await head(repository), current);

    const fresh = await perform(repository, { kind: "branch.create", name: `fresh-${mutation}`, startOid: current, expectedHead: current, checkout: false });
    assert.equal(fresh.result.state, "succeeded"); assert.equal(await gitBranchOid(repository, `fresh-${mutation}`), current);
    const explicit = await perform(repository, { kind: "branch.create", name: `historical-${mutation}`, startOid: previous, checkout: false });
    assert.equal(explicit.result.state, "succeeded"); assert.equal(await gitBranchOid(repository, `historical-${mutation}`), previous);
    const checkedHistorical = await perform(repository, { kind: "branch.create", name: `historical-with-context-${mutation}`, startOid: previous, expectedHead: current, checkout: false });
    assert.equal(checkedHistorical.result.state, "succeeded"); assert.equal(await gitBranchOid(repository, `historical-with-context-${mutation}`), previous);
  }
}));

test("creates a local lightweight tag at a historical commit when signing is configured", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": "base\n" }, "base");
  const startOid = await head(repository);
  await commit(repository, { "file.txt": "latest\n" }, "latest");
  const current = await head(repository);
  const name = "release/base";
  await runGit(repository, ["branch", name]);
  await runGit(repository, ["config", "tag.gpgSign", "true"]);
  await writeFile(join(repository, "file.txt"), "local changes\n");

  const { preview, result } = await perform(repository, actionSchema.parse({ kind: "tag.create", name, startOid }));

  assert.deepEqual(preview.blockers, []);
  assert.equal(result.state, "succeeded", result.error);
  assert.equal((await runGit(repository, ["rev-parse", `refs/tags/${name}`])).stdout.toString().trim(), startOid);
  assert.equal((await runGit(repository, ["cat-file", "-t", `refs/tags/${name}`])).stdout.toString().trim(), "commit");
  assert.equal(await gitBranchOid(repository, name), current);
  assert.equal(await head(repository), current);
  assert.equal(await readFile(join(repository, "file.txt"), "utf8"), "local changes\n");
}));

test("tag creation reports invalid names, invalid commit targets and existing tags during preview", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": "base\n" });
  const original = await head(repository);
  await runGit(repository, ["tag", "--no-sign", "existing", original]);
  await commit(repository, { "file.txt": "latest\n" });
  const startOid = await head(repository);
  const blob = (await runGit(repository, ["rev-parse", "HEAD:file.txt"])).stdout.toString().trim();

  for (const [name, target, expectedIssue] of [
    ["-invalid", startOid, "INVALID_TAG"],
    ["bad..tag", startOid, "INVALID_TAG"],
    ["invalid-target", blob, "INVALID_COMMIT"],
    ["existing", startOid, "TAG_EXISTS"],
  ] as const) {
    const preview = await previewWorkflow(repository, { kind: "tag.create", name, startOid: target });
    assert.deepEqual(preview.blockerIssues?.map(issue => issue?.code), [expectedIssue]);
    assert.equal((await runWorkflow(repository, preview)).code, "WORKFLOW_BLOCKED");
  }
  assert.equal((await runGit(repository, ["tag", "--list"])).stdout.toString().trim(), "existing");
  assert.equal((await runGit(repository, ["rev-parse", "refs/tags/existing"])).stdout.toString().trim(), original);
}));

async function gitBranchOid(repository: string, branch: string) {
  return (await runGit(repository, ["rev-parse", `refs/heads/${branch}`])).stdout.toString().trim();
}

test("preserves dirty changes when branch switching is blocked and refuses unmerged branch force deletion", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": "base\n" });
  const base = await head(repository);
  await runGit(repository, ["checkout", "--quiet", "-b", "topic"], { write: true });
  await commit(repository, { "file.txt": "topic\n" }, "topic");
  const topic = await head(repository);
  await runGit(repository, ["checkout", "--quiet", "main"], { write: true });
  await writeFile(join(repository, "file.txt"), "local changes\n");
  const switched = await perform(repository, { kind: "branch.switch", branch: "topic", expectedOid: topic });
  assert.equal(switched.result.state, "failed");
  assert.equal((await readWorkflowCatalog(repository)).branch, "main");
  assert.equal(await readFile(join(repository, "file.txt"), "utf8"), "local changes\n");
  const removed = await perform(repository, { kind: "branch.delete", branch: "topic", expectedOid: topic });
  assert.equal(removed.result.state, "failed");
  assert.ok((await readWorkflowCatalog(repository)).branches.some((branch) => branch.name === "topic"));
  assert.equal(await head(repository), base);
}));

test("stash save/restore preserves separate index state and stable drop rejects shifted selectors", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": "base\n" });
  await writeFile(join(repository, "file.txt"), "staged\n");
  await runGit(repository, ["add", "--", "file.txt"], { write: true });
  await writeFile(join(repository, "file.txt"), "working\n");
  await writeFile(join(repository, "untracked.txt"), "untracked\n");
  assert.equal((await perform(repository, { kind: "stash.save", message: "first", includeUntracked: false })).result.state, "succeeded");
  assert.equal(await readFile(join(repository, "untracked.txt"), "utf8"), "untracked\n");
  let catalog = await readWorkflowCatalog(repository);
  assert.equal(catalog.stashes.length, 1);
  const entry = catalog.stashes[0]!;
  const stale = await previewWorkflow(repository, { kind: "stash.drop", selector: entry.selector, oid: entry.oid, listToken: catalog.stashToken });
  assert.equal((await perform(repository, { kind: "stash.restore", selector: entry.selector, oid: entry.oid, listToken: catalog.stashToken, restoreIndex: true })).result.state, "succeeded");
  assert.equal((await runGit(repository, ["show", ":file.txt"])).stdout.toString(), "staged\n");
  assert.equal(await readFile(join(repository, "file.txt"), "utf8"), "working\n");
  assert.equal((await perform(repository, { kind: "stash.save", message: "second", includeUntracked: true })).result.state, "succeeded");
  await assert.rejects(readFile(join(repository, "untracked.txt")), { code: "ENOENT" });
  assert.equal((await runWorkflow(repository, stale)).code, "STALE_PREVIEW");
  catalog = await readWorkflowCatalog(repository);
  const selected = catalog.stashes[1]!;
  assert.equal((await perform(repository, { kind: "stash.drop", selector: selected.selector, oid: selected.oid, listToken: catalog.stashToken })).result.state, "succeeded");
  assert.equal((await readWorkflowCatalog(repository)).stashes.length, 1);
}));

test("saving a clean stash reports that no new entry was created", async () => temporary(async (repository) => {
  await commit(repository, { "file": "base\n" });
  const { result } = await perform(repository, { kind: "stash.save", message: "nothing", includeUntracked: false });
  assert.equal(result.state, "succeeded");
  assert.match(result.steps[0]!.message!, /no new stash/i);
  assert.deepEqual((await readWorkflowCatalog(repository)).stashes, []);
}));

async function remoteFixture(repository: string, directory: string) {
  await commit(repository, { "seed.txt": "base\n" });
  const remote = join(directory, "remote.git");
  await runGit(directory, ["init", "--bare", "--quiet", "--initial-branch=main", remote]);
  await runGit(repository, ["remote", "add", "origin", remote]);
  const published = await perform(repository, { kind: "publish", remote: "origin", localBranch: "main", remoteBranch: "main" });
  assert.equal(published.result.state, "succeeded");
  const peer = join(directory, "peer");
  await runGit(directory, ["clone", "--quiet", remote, peer]);
  await configure(peer);
  return { remote, peer };
}

test("publishes an explicit upstream and performs user-triggered fetch and ordinary push", async () => temporary(async (repository, directory) => {
  const { remote, peer } = await remoteFixture(repository, directory);
  assert.equal((await readWorkflowCatalog(repository)).upstream, "origin/main");
  await commit(peer, { "remote.txt": "remote\n" }, "remote update");
  await runGit(peer, ["push"]);
  const local = await head(repository);
  assert.equal((await perform(repository, { kind: "fetch", remote: "origin" })).result.state, "succeeded");
  assert.equal(await head(repository), local, "fetch must not merge the worktree");
  await runGit(repository, ["merge", "--ff-only", "origin/main"], { write: true });
  await commit(repository, { "local.txt": "local\n" }, "local update");
  assert.equal((await perform(repository, { kind: "push" })).result.state, "succeeded");
  assert.equal((await runGit(remote, ["rev-parse", "refs/heads/main"])).stdout.toString().trim(), await head(repository));
}));

test("Sync skips Push when configured ff-only Pull fails and does not retry a rejected Push with force", async () => temporary(async (repository, directory) => {
  const { remote, peer } = await remoteFixture(repository, directory);
  await commit(repository, { "local.txt": "local\n" }, "local");
  await commit(peer, { "remote.txt": "remote\n" }, "remote");
  await runGit(peer, ["push"]);
  const remoteHead = await head(peer);
  await runGit(repository, ["config", "pull.ff", "only"]);
  const sync = await perform(repository, { kind: "sync" });
  assert.equal(sync.result.state, "failed");
  assert.deepEqual(sync.result.steps.map(({ name, state }) => [name, state]), [["pull", "failed"], ["push", "skipped"]]);
  const push = await perform(repository, { kind: "push" });
  assert.equal(push.result.state, "failed");
  assert.equal((await runGit(remote, ["rev-parse", "refs/heads/main"])).stdout.toString().trim(), remoteHead);
  assert.equal((await runGit(repository, ["rev-list", "--count", "origin/main..HEAD"])).stdout.toString().trim(), "1");
}));

test("Pull follows configured rebase and Sync pushes only after its successful completion", async () => temporary(async (repository, directory) => {
  const { remote, peer } = await remoteFixture(repository, directory);
  await commit(repository, { "local.txt": "local\n" }, "local");
  const before = await head(repository);
  await commit(peer, { "remote.txt": "remote\n" }, "remote");
  await runGit(peer, ["push"]);
  await runGit(repository, ["config", "pull.rebase", "false"]);
  await runGit(repository, ["config", "branch.main.rebase", "true"]);
  const sync = await perform(repository, { kind: "sync" });
  assert.equal(sync.preview.blockers.length, 0);
  assert.equal(sync.result.state, "succeeded");
  assert.deepEqual(sync.result.steps.map(({ name, state }) => [name, state]), [["pull", "succeeded"], ["push", "succeeded"]]);
  assert.notEqual(await head(repository), before);
  assert.equal((await runGit(repository, ["rev-list", "--parents", "-1", "HEAD"])).stdout.toString().trim().split(" ").length, 2, "rebase must not create a merge commit");
  assert.equal((await runGit(remote, ["rev-parse", "refs/heads/main"])).stdout.toString().trim(), await head(repository));
}));

test("Pull follows merge configuration and rejects interactive/autostash policies without rewriting them", async () => temporary(async (repository, directory) => {
  const { peer } = await remoteFixture(repository, directory);
  await commit(repository, { "local.txt": "local\n" }, "local");
  await commit(peer, { "remote.txt": "remote\n" }, "remote");
  await runGit(peer, ["push"]);
  await runGit(repository, ["config", "pull.rebase", "false"]);
  await runGit(repository, ["config", "merge.ff", "false"]);
  assert.equal((await readWorkflowCatalog(repository)).pull.ff, "false", "merge.ff is the effective fallback when pull.ff is unset");
  const pull = await perform(repository, { kind: "pull" });
  assert.equal(pull.result.state, "succeeded");
  assert.equal((await runGit(repository, ["rev-list", "--parents", "-1", "HEAD"])).stdout.toString().trim().split(" ").length, 3);
  await runGit(repository, ["config", "pull.rebase", "interactive"]);
  let preview = await previewWorkflow(repository, { kind: "pull" });
  assert.ok(preview.blockers.some((message) => /interactive/i.test(message)));
  await runGit(repository, ["config", "pull.rebase", "true"]);
  await runGit(repository, ["config", "rebase.autoStash", "true"]);
  await writeFile(join(repository, "seed.txt"), "dirty\n");
  preview = await previewWorkflow(repository, { kind: "pull" });
  assert.ok(preview.blockers.some((message) => /stash/i.test(message)));
  const before = (await readWorkflowCatalog(repository)).stashToken;
  assert.equal((await runWorkflow(repository, preview)).state, "failed");
  assert.equal((await readWorkflowCatalog(repository)).stashToken, before);
  assert.equal(await readFile(join(repository, "seed.txt"), "utf8"), "dirty\n");
  assert.equal((await runGit(repository, ["config", "pull.rebase"])).stdout.toString().trim(), "true");
}));

test("merge autostash branch options are honored for policy detection without creating an automatic stash", async () => temporary(async (repository) => {
  await commit(repository, { "file": "base\n" });
  const oid = await head(repository);
  await writeFile(join(repository, "file"), "dirty\n");
  await runGit(repository, ["config", "branch.main.mergeOptions", "--autostash"]);
  const blocked = await previewWorkflow(repository, { kind: "merge", commitOid: oid });
  assert.ok(blocked.blockers.some((message) => /stash/i.test(message)));
  await runGit(repository, ["config", "merge.autoStash", "true"]);
  await runGit(repository, ["config", "branch.main.mergeOptions", "--autostash --no-autostash"]);
  const allowed = await previewWorkflow(repository, { kind: "merge", commitOid: oid });
  assert.ok(!allowed.blockers.some((message) => /stash/i.test(message)));
  assert.equal((await runWorkflow(repository, allowed)).state, "succeeded");
  assert.deepEqual((await readWorkflowCatalog(repository)).stashes, []);
  assert.equal(await readFile(join(repository, "file"), "utf8"), "dirty\n");
}));

test("blocks configured force/mirror Push and redacts remote URL credentials", async () => temporary(async (repository, directory) => {
  await remoteFixture(repository, directory);
  await runGit(repository, ["config", "remote.origin.push", "+refs/heads/main:refs/heads/main"]);
  assert.ok((await previewWorkflow(repository, { kind: "push" })).blockers.some((message) => /force/i.test(message)));
  await runGit(repository, ["config", "--unset", "remote.origin.push"]);
  await runGit(repository, ["config", "remote.origin.mirror", "true"]);
  assert.ok((await previewWorkflow(repository, { kind: "push" })).blockers.some((message) => /Mirror/i.test(message)));
  await runGit(repository, ["remote", "add", "private", "https://person:private-password@example.invalid/repo?access_token=private-token"]);
  const visible = JSON.stringify(await readWorkflowCatalog(repository));
  assert.ok(!visible.includes("private-password"));
  assert.ok(!visible.includes("private-token"));
  assert.ok(!visible.includes("person"));
}));

async function conflictFixture(repository: string) {
  await commit(repository, { "file.txt": "base\n" });
  const base = await head(repository);
  await runGit(repository, ["checkout", "--quiet", "-b", "side"], { write: true });
  await commit(repository, { "file.txt": "side\n" }, "side");
  const side = await head(repository);
  await runGit(repository, ["checkout", "--quiet", "main"], { write: true });
  await commit(repository, { "file.txt": "main\n" }, "main");
  return { base, side, main: await head(repository) };
}

for (const kind of ["merge", "rebase", "cherry-pick"] as const) {
  test(`${kind} conflict can be explicitly resolved/continued or aborted using actual operation state`, async () => temporary(async (repository) => {
    const { side, main } = await conflictFixture(repository);
    const action: WorkflowAction = kind === "rebase" ? { kind, upstreamOid: side } : { kind, commitOid: side };
    const started = await perform(repository, action);
    assert.equal(started.result.state, "needs-resolution");
    assert.equal(started.result.status!.operation, kind);
    assert.ok(started.result.status!.changes.some((change) => change.kind === "conflict"));
    const mismatched = await previewWorkflow(repository, { kind: "abort", operation: kind === "merge" ? "rebase" : "merge" });
    assert.ok(mismatched.blockers.length);
    assert.ok((await previewWorkflow(repository, { kind: "continue", operation: kind })).blockers.length);
    const aborted = await perform(repository, { kind: "abort", operation: kind });
    assert.equal(aborted.result.state, "succeeded");
    assert.equal(await head(repository), main);
    assert.equal(await readFile(join(repository, "file.txt"), "utf8"), "main\n");
    const again = await perform(repository, action);
    assert.equal(again.result.state, "needs-resolution");
    await writeFile(join(repository, "file.txt"), "resolved\n");
    await runGit(repository, ["add", "--", "file.txt"], { write: true });
    const continued = await perform(repository, { kind: "continue", operation: kind });
    assert.deepEqual(continued.preview.blockers, []);
    assert.equal(continued.result.state, "succeeded", continued.result.error);
    assert.equal(continued.result.status!.operation, null);
    assert.equal(await readFile(join(repository, "file.txt"), "utf8"), "resolved\n");
  }));
}

test("cherry-picking a merge commit requires and uses its explicit valid mainline parent", async () => temporary(async (repository) => {
  await commit(repository, { "base": "base\n" });
  const base = await head(repository);
  await runGit(repository, ["checkout", "--quiet", "-b", "side"], { write: true });
  await commit(repository, { "side": "side\n" }, "side");
  await runGit(repository, ["checkout", "--quiet", "main"], { write: true });
  await commit(repository, { "main": "main\n" }, "main");
  await runGit(repository, ["merge", "--no-ff", "--no-edit", "side"], { write: true, editor: "accept-git-message" });
  const merge = await head(repository);
  await runGit(repository, ["checkout", "--quiet", "-b", "target", base], { write: true });
  assert.ok((await previewWorkflow(repository, { kind: "cherry-pick", commitOid: merge })).blockers.some((message) => /parent/i.test(message)));
  assert.ok((await previewWorkflow(repository, { kind: "cherry-pick", commitOid: merge, mainline: 3 })).blockers.some((message) => /parent/i.test(message)));
  const picked = await perform(repository, { kind: "cherry-pick", commitOid: merge, mainline: 1 });
  assert.equal(picked.result.state, "succeeded", picked.result.error);
  assert.equal(await readFile(join(repository, "side"), "utf8"), "side\n");
  await assert.rejects(readFile(join(repository, "main")), { code: "ENOENT" });
}));

test("recovers an externally started revert using the actual revert operation without adding a proactive revert action", async () => temporary(async (repository) => {
  await commit(repository, { "file": "base\n" });
  await commit(repository, { "file": "one\n" }, "one");
  const reverting = await head(repository);
  await commit(repository, { "file": "two\n" }, "two");
  const before = await head(repository);
  await runGit(repository, ["revert", "--no-edit", reverting], { write: true, allowedExitCodes: [1] });
  assert.equal((await readWorkflowCatalog(repository)).operation, "revert");
  assert.equal((await perform(repository, { kind: "abort", operation: "revert" })).result.state, "succeeded");
  assert.equal(await head(repository), before);
  await runGit(repository, ["revert", "--no-edit", reverting], { write: true, allowedExitCodes: [1] });
  await writeFile(join(repository, "file"), "resolved revert\n");
  await runGit(repository, ["add", "--", "file"], { write: true });
  const recovered = await perform(repository, { kind: "continue", operation: "revert" });
  assert.equal(recovered.result.state, "succeeded", recovered.result.error);
  assert.equal(recovered.result.status!.operation, null);
}));

test("cancelling an actual in-flight Pull never starts the Sync Push or rolls back completed local effects", async () => temporary(async (repository, directory) => {
  const { peer, remote } = await remoteFixture(repository, directory);
  await commit(repository, { "local": "local\n" }, "local");
  await commit(peer, { "remote": "remote\n" }, "remote");
  await runGit(peer, ["push"]);
  const expectedRemote = await head(peer);
  await runGit(repository, ["config", "pull.rebase", "false"]);
  const evidence = join(directory, "post-merge-started");
  const hook = join(repository, ".git/hooks/post-merge");
  await writeFile(hook, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(evidence)},'started');setTimeout(()=>{},5000);\n`);
  await chmod(hook, 0o755);
  const preview = await previewWorkflow(repository, { kind: "sync" });
  const controller = new AbortController();
  const running = runWorkflow(repository, preview, { signal: controller.signal });
  let observed = false;
  for (let attempt = 0; attempt < 500; attempt++) {
    try { await readFile(evidence); observed = true; break; } catch { await new Promise((resolve) => setTimeout(resolve, 10)); }
  }
  controller.abort();
  const result = await running;
  assert.equal(observed, true);
  assert.equal(result.state, "cancelled");
  assert.equal(result.steps.find((step) => step.name === "push")!.state, "skipped");
  assert.equal((await runGit(remote, ["rev-parse", "refs/heads/main"])).stdout.toString().trim(), expectedRemote);
  assert.ok(result.status);
  assert.equal(await readFile(join(repository, "remote"), "utf8"), "remote\n", "the already completed local merge is preserved rather than reset");
}));

test("cancelled workflows retain a result, mark pending steps skipped and refresh actual state", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": "base\n" });
  await writeFile(join(repository, "file.txt"), "next\n");
  const preview = await previewWorkflow(repository, { kind: "commit", message: "cancelled" });
  const controller = new AbortController(); controller.abort();
  const result = await runWorkflow(repository, preview, { confirmed: true, signal: controller.signal });
  assert.equal(result.state, "cancelled");
  assert.ok(result.steps.every((step) => step.state === "skipped"));
  assert.ok(result.status);
  assert.equal((await runGit(repository, ["show", "HEAD:file.txt"])).stdout.toString(), "base\n");
  assert.throws(() => actionSchema.parse({ kind: "branch.switch", branch: "main", expectedOid: "HEAD;rm" }));
}));

test("an unavailable progress observer cannot turn a successful commit into a failed retry", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": "base\n" });
  await writeFile(join(repository, "file.txt"), "next\n");
  const { result } = await perform(repository, { kind: "commit", message: "one commit" }, { confirmed: true, onStep: () => { throw new Error("observer closed"); } });
  assert.equal(result.state, "succeeded");
  assert.equal((await runGit(repository, ["rev-list", "--count", "HEAD"])).stdout.toString().trim(), "2");
}));

test("common-directory locking serializes ref changes made from different worktrees", async () => temporary(async (repository, directory) => {
  await commit(repository, { "file.txt": "base\n" });
  const worktree = join(directory, "linked");
  await runGit(repository, ["worktree", "add", "--quiet", "-b", "linked", worktree], { write: true });
  await writeFile(join(repository, "file.txt"), "main\n");
  await runGit(repository, ["add", "--", "file.txt"], { write: true });
  await writeFile(join(worktree, "file.txt"), "linked\n");
  await runGit(worktree, ["add", "--", "file.txt"], { write: true });
  const evidence = join(directory, "commit-hooks.log");
  const hook = join(repository, ".git/hooks/commit-msg");
  await writeFile(hook, `#!${process.execPath}\nconst fs=require('node:fs');const message=fs.readFileSync(process.argv[2],'utf8').trim();fs.appendFileSync(${JSON.stringify(evidence)},'start '+message+'\\n');setTimeout(()=>fs.appendFileSync(${JSON.stringify(evidence)},'end '+message+'\\n'),180);\n`);
  await chmod(hook, 0o755);
  const first = await previewWorkflow(repository, { kind: "commit", message: "first" });
  const second = await previewWorkflow(worktree, { kind: "commit", message: "second" });
  const running = runWorkflow(repository, first);
  for (let attempt = 0; attempt < 100; attempt++) {
    try { await readFile(evidence); break; } catch { await new Promise((resolve) => setTimeout(resolve, 10)); }
  }
  const later = runWorkflow(worktree, second);
  const [one, two] = await Promise.all([running, later]);
  assert.equal(one.state, "succeeded");
  assert.equal(two.code, "STALE_PREVIEW");
  assert.equal(await readFile(evidence, "utf8"), "start first\nend first\n");
}));
