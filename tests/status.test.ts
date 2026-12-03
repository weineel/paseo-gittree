import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { GitError, runGit } from "../server/git-process.ts";
import { parseStatus, readStatus, StatusParseError } from "../server/status.ts";

async function temporary<T>(work: (directory: string) => Promise<T>): Promise<T> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "paseo-gittree-status-")));
  try { return await work(directory); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

async function identity(directory: string) {
  await runGit(directory, ["config", "user.name", "GitTree Test"]);
  await runGit(directory, ["config", "user.email", "gittree@example.invalid"]);
  await runGit(directory, ["config", "commit.gpgsign", "false"]);
}

async function repository(directory: string) {
  await runGit(directory, ["init", "--quiet", "--initial-branch=main"]);
  await identity(directory);
}

async function commitFile(directory: string, path: string, contents: string, message: string) {
  await writeFile(join(directory, path), contents);
  await runGit(directory, ["add", "--", path], { write: true });
  await runGit(directory, ["commit", "--quiet", "--message", message], { write: true });
}

test("reads unborn and clean repositories without requiring an existing index", async () => temporary(async (directory) => {
  await repository(directory);
  const initial = await readStatus(directory);
  assert.equal(initial.branch, "main");
  assert.equal(initial.head, null);
  assert.equal(initial.upstream, null);
  assert.equal(initial.operation, null);
  assert.deepEqual(initial.changes, []);
  assert.equal(initial.fingerprint, (await readStatus(directory)).fingerprint);
  await commitFile(directory, "file", "initial\n", "Initial");
  const clean = await readStatus(directory);
  assert.match(clean.head!, /^[a-f\d]{40}$/);
  assert.notEqual(clean.fingerprint, initial.fingerprint);
  assert.deepEqual(clean.changes, []);
}));

test("non-HEAD refs and Git configuration update a separate reference hint without changing the file hint", async () => temporary(async directory => {
  await repository(directory);
  await commitFile(directory, "file", "base\n", "base");
  const before = await readStatus(directory);
  assert.match(before.referencesFingerprint!, /^[a-f\d]{64}$/);
  await runGit(directory, ["branch", "another-reference"]);
  const branch = await readStatus(directory);
  assert.equal(branch.head, before.head);
  assert.equal(branch.fingerprint, before.fingerprint);
  assert.notEqual(branch.referencesFingerprint, before.referencesFingerprint);
  await runGit(directory, ["config", "remote.test.url", "https://example.invalid/repository.git"]);
  const remote = await readStatus(directory);
  assert.equal(remote.fingerprint, branch.fingerprint);
  assert.notEqual(remote.referencesFingerprint, branch.referencesFingerprint);
  assert.equal(remote.referencesFingerprint, (await readStatus(directory)).referencesFingerprint);
}));

test("keeps index and working-tree changes for the same file independent", async () => temporary(async (directory) => {
  await repository(directory);
  await commitFile(directory, "file", "one\ntwo\nthree\n", "Initial");
  await writeFile(join(directory, "file"), "ONE\ntwo\nthree\n");
  await runGit(directory, ["add", "--", "file"], { write: true });
  await writeFile(join(directory, "file"), "ONE\ntwo\nTHREE\n");
  const status = await readStatus(directory);
  assert.deepEqual(status.changes, [{ path: "file", indexStatus: "M", worktreeStatus: "M", kind: "ordinary" }]);
  assert.equal((await runGit(directory, ["show", ":file"])).stdout.toString(), "ONE\ntwo\nthree\n");
  assert.equal(await readFile(join(directory, "file"), "utf8"), "ONE\ntwo\nTHREE\n");
}));

test("parses real rename source and destination names containing spaces and newlines", async () => temporary(async (directory) => {
  await repository(directory);
  const originalPath = "\uFEFF old name\n.txt ";
  const path = " new name\n.txt ";
  const text = Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n") + "\n";
  await commitFile(directory, originalPath, text, "Initial");
  await runGit(directory, ["mv", "--", originalPath, path], { write: true });
  await writeFile(join(directory, path), text.replace("line 1\n", "modified line 1\n"));
  const status = await readStatus(directory);
  assert.deepEqual(status.changes, [{ path, originalPath, indexStatus: "R", worktreeStatus: "M", kind: "rename" }]);
}));

test("preserves untracked whitespace, Unicode and special characters without C-style unquoting", async () => temporary(async (directory) => {
  await repository(directory);
  const names = [" leading space ", "line\nbreak", "tab\tname", "quote\"and\\slash", "中文 文件", "[abc]*$(touch SHOULD_NOT_RUN)"];
  for (const name of names) await writeFile(join(directory, name), "untracked\n");
  const status = await readStatus(directory);
  assert.deepEqual(status.changes.map((change) => change.path).sort(), [...names].sort());
  assert.ok(status.changes.every((change) => change.kind === "untracked" && change.indexStatus === "?" && change.worktreeStatus === "?"));
}));

test("reports staged and unstaged deletions and reads paths relative to the repository root", async () => temporary(async (directory) => {
  await repository(directory);
  await mkdir(join(directory, "nested"));
  await commitFile(directory, "staged", "one\n", "First");
  await commitFile(directory, "unstaged", "two\n", "Second");
  await unlink(join(directory, "staged"));
  await unlink(join(directory, "unstaged"));
  await runGit(directory, ["add", "--", "staged"], { write: true });
  const status = await readStatus(join(directory, "nested"));
  assert.deepEqual(status.changes, [
    { path: "staged", indexStatus: "D", worktreeStatus: ".", kind: "ordinary" },
    { path: "unstaged", indexStatus: ".", worktreeStatus: "D", kind: "ordinary" },
  ]);
}));

test("detects working content changes when porcelain XY and file length stay unchanged", async () => temporary(async (directory) => {
  await repository(directory);
  await commitFile(directory, "file", "base\n", "Initial");
  await writeFile(join(directory, "file"), "first edit\n");
  const first = await readStatus(directory);
  const timestamps = await lstat(join(directory, "file"));
  await writeFile(join(directory, "file"), "other edit\n");
  await utimes(join(directory, "file"), timestamps.atime, timestamps.mtime);
  const second = await readStatus(directory);
  assert.deepEqual(first.changes, second.changes);
  assert.notEqual(first.fingerprint, second.fingerprint);
  assert.equal(second.fingerprint, (await readStatus(directory)).fingerprint);
}));

test("status uses no optional index writes and distinguishes detached HEAD", async () => temporary(async (directory) => {
  await repository(directory);
  await commitFile(directory, "file", "base\n", "Initial");
  const index = join(directory, ".git", "index");
  const before = await lstat(index, { bigint: true });
  await readStatus(directory);
  const after = await lstat(index, { bigint: true });
  assert.equal(before.mtimeNs, after.mtimeNs);
  assert.equal(before.ctimeNs, after.ctimeNs);
  await runGit(directory, ["checkout", "--detach", "--quiet"], { write: true });
  const detached = await readStatus(directory);
  assert.equal(detached.branch, null);
  assert.match(detached.head!, /^[a-f\d]{40}$/);
  assert.deepEqual(detached.changes, []);
}));

test("returns each repository's actual locally-known upstream ahead/behind counts", async () => temporary(async (directory) => {
  const first = join(directory, "first");
  const second = join(directory, "second");
  const remote = join(directory, "remote.git");
  await mkdir(first);
  await repository(first);
  await runGit(directory, ["init", "--bare", "--quiet", "--initial-branch=main", remote]);
  await commitFile(first, "base", "base\n", "Initial");
  await runGit(first, ["remote", "add", "origin", remote]);
  await runGit(first, ["push", "--quiet", "--set-upstream", "origin", "main"], { write: true });
  await runGit(directory, ["clone", "--quiet", remote, second]);
  await identity(second);
  await commitFile(second, "remote-change", "upstream\n", "Remote change");
  await runGit(second, ["push", "--quiet"], { write: true });
  await commitFile(first, "local-change", "local\n", "Local change");
  const beforeFetch = await readStatus(first);
  assert.equal(beforeFetch.ahead, 1);
  assert.equal(beforeFetch.behind, 0); // readStatus does not fetch.
  await runGit(first, ["fetch", "--quiet", "origin"], { write: true });
  const diverged = await readStatus(first);
  const upstream = await readStatus(second);
  assert.equal(diverged.upstream, "origin/main");
  assert.equal(diverged.ahead, 1);
  assert.equal(diverged.behind, 1);
  assert.equal(upstream.ahead, 0);
  assert.equal(upstream.behind, 0);
  assert.notEqual(diverged.head, upstream.head);
}));

async function conflictingBranches(directory: string) {
  await repository(directory);
  await commitFile(directory, "file", "base\n", "Base");
  await runGit(directory, ["checkout", "--quiet", "-b", "feature"], { write: true });
  await commitFile(directory, "file", "feature\n", "Feature");
  const featureHead = (await readStatus(directory)).head!;
  await runGit(directory, ["checkout", "--quiet", "main"], { write: true });
  await commitFile(directory, "file", "main\n", "Main");
  return featureHead;
}

for (const operation of ["merge", "rebase", "cherry-pick"] as const) {
  test(`identifies a real ${operation} conflict and keeps it in the conflict group`, async () => temporary(async (directory) => {
    const featureHead = await conflictingBranches(directory);
    const args = operation === "merge" ? ["merge", "--no-edit", "feature"] : operation === "rebase" ? ["rebase", "feature"] : ["cherry-pick", featureHead];
    await assert.rejects(runGit(directory, args, { write: true }), (error: unknown) => error instanceof GitError && error.code === "GIT_EXIT");
    const status = await readStatus(directory);
    assert.equal(status.operation, operation);
    assert.deepEqual(status.changes, [{ path: "file", indexStatus: "U", worktreeStatus: "U", kind: "conflict" }]);
    assert.match(await readFile(join(directory, "file"), "utf8"), /<<<<<<<[\s\S]*=======/);
  }));
}

test("identifies a real revert conflict", async () => temporary(async (directory) => {
  await repository(directory);
  await commitFile(directory, "file", "base\n", "Base");
  await commitFile(directory, "file", "target\n", "Target");
  const target = (await readStatus(directory)).head!;
  await commitFile(directory, "file", "later\n", "Later");
  await assert.rejects(runGit(directory, ["revert", "--no-edit", target], { write: true }), (error: unknown) => error instanceof GitError && error.code === "GIT_EXIT");
  const status = await readStatus(directory);
  assert.equal(status.operation, "revert");
  assert.equal(status.changes[0].kind, "conflict");
}));

test("uses a linked worktree's own HEAD, index and operation markers", async () => temporary(async (directory) => {
  const main = join(directory, "main");
  const worktree = join(directory, "worktree");
  await mkdir(main);
  await repository(main);
  await commitFile(main, "file", "base\n", "Base");
  await runGit(main, ["worktree", "add", "--quiet", "-b", "linked", worktree], { write: true });
  await writeFile(join(worktree, "file"), "linked edit\n");
  await runGit(worktree, ["add", "--", "file"], { write: true });
  const mainStatus = await readStatus(main);
  const linkedStatus = await readStatus(worktree);
  assert.equal(mainStatus.branch, "main");
  assert.equal(linkedStatus.branch, "linked");
  assert.deepEqual(mainStatus.changes, []);
  assert.deepEqual(linkedStatus.changes, [{ path: "file", indexStatus: "M", worktreeStatus: ".", kind: "ordinary" }]);
  assert.notEqual(mainStatus.fingerprint, linkedStatus.fingerprint);
}));

test("accepts additional protocol headers, SHA-256 object IDs and submodule flags", () => {
  const oid = "a".repeat(64);
  const raw = Buffer.from(`# branch.oid ${oid}\0# branch.head main\0# future.header supported\0` + `1 .M S.MU 160000 160000 160000 ${oid} ${oid} sub module\0`);
  const parsed = parseStatus(raw);
  assert.equal(parsed.head, oid);
  assert.deepEqual(parsed.changes, [{ path: "sub module", indexStatus: ".", worktreeStatus: "M", kind: "ordinary", submodule: "S.MU" }]);
});

test("refuses malformed, truncated and unrepresentable status instead of returning clean", () => {
  const headers = "# branch.oid (initial)\0# branch.head main\0";
  const oid = "0".repeat(40);
  const invalid = [
    Buffer.alloc(0),
    Buffer.from(headers.slice(0, -1)),
    Buffer.from(`${headers}1 .M N...\0`),
    Buffer.from(`${headers}2 R. N... 100644 100644 100644 ${oid} ${oid} R100 renamed\0`),
    Buffer.from(`${headers}unknown change\0`),
    Buffer.concat([Buffer.from(`${headers}? `), Buffer.from([255, 0])]),
  ];
  for (const buffer of invalid) assert.throws(() => parseStatus(buffer), StatusParseError);
});

test("propagates Git failure and cancellation without disguising either as a clean repository", async () => temporary(async (directory) => {
  await assert.rejects(readStatus(directory), (error: unknown) => error instanceof GitError && error.code === "GIT_EXIT");
  await repository(directory);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(readStatus(directory, { signal: controller.signal }), (error: unknown) => error instanceof GitError && error.code === "ABORTED");
}));
