import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyChanges, assertSnapshot, ChangeError, previewChanges, removeWorktreeFile, snapshotFile, writeWorktreeFile } from "../server/changes.ts";
import { runGit, withRepositoryWrite } from "../server/git-process.ts";

async function temporary<T>(work: (directory: string) => Promise<T>): Promise<T> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "paseo-gittree-changes-")));
  try { return await work(directory); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

async function repository(directory: string) {
  await mkdir(directory, { recursive: true });
  await runGit(directory, ["init", "--quiet", "--initial-branch=main"]);
  await runGit(directory, ["config", "user.name", "GitTree Test"]);
  await runGit(directory, ["config", "user.email", "gittree@example.invalid"]);
  await runGit(directory, ["config", "commit.gpgsign", "false"]);
}

async function commit(directory: string) {
  await runGit(directory, ["add", "-A", "--", "."], { write: true });
  await runGit(directory, ["commit", "--quiet", "--message", "Fixture"], { write: true });
}

test("file staging and discarding operate on index/working tree independently", async () => temporary(async (directory) => {
  await repository(directory);
  await writeFile(join(directory, "file"), "one\ntwo\nthree\n");
  await commit(directory);
  await writeFile(join(directory, "file"), "ONE\ntwo\nthree\n");
  const toStage = await previewChanges(directory, "worktree", ["file"]);
  assert.equal(toStage.targets.length, 1);
  assert.equal((await applyChanges(directory, toStage, "stage")).results[0].ok, true);
  await writeFile(join(directory, "file"), "ONE\ntwo\nTHREE\n");
  const toDiscard = await previewChanges(directory, "worktree", ["file"]);
  const discarded = await applyChanges(directory, toDiscard, "discard");
  assert.deepEqual(discarded.results, [{ path: "file", ok: true }]);
  assert.equal(await readFile(join(directory, "file"), "utf8"), "ONE\ntwo\nthree\n");
  assert.equal((await runGit(directory, ["show", ":file"])).stdout.toString(), "ONE\ntwo\nthree\n");
  assert.equal((await runGit(directory, ["show", "HEAD:file"])).stdout.toString(), "one\ntwo\nthree\n");
  const toUnstage = await previewChanges(directory, "index", ["file"]);
  assert.equal((await applyChanges(directory, toUnstage, "unstage")).results[0].ok, true);
  assert.equal((await runGit(directory, ["show", ":file"])).stdout.toString(), "one\ntwo\nthree\n");
  assert.equal(await readFile(join(directory, "file"), "utf8"), "ONE\ntwo\nthree\n");
}));

test("directory scope expands explicit files and never stages a sibling directory", async () => temporary(async (directory) => {
  await repository(directory);
  await mkdir(join(directory, "src"));
  await mkdir(join(directory, "src-other"));
  await writeFile(join(directory, "src", "one"), "one\n");
  await writeFile(join(directory, "src", "two"), "two\n");
  await writeFile(join(directory, "src-other", "keep"), "outside selection\n");
  const preview = await previewChanges(directory, "worktree", ["src"]);
  assert.deepEqual(preview.targets.map((target) => target.path).sort(), ["src/one", "src/two"]);
  assert.equal(preview.warnings.length, 2);
  const result = await applyChanges(directory, preview, "stage");
  assert.ok(result.results.every((item) => item.ok));
  assert.equal((await runGit(directory, ["diff", "--cached", "--name-only", "-z"])).stdout.toString(), "src/one\0src/two\0");
  assert.equal(await readFile(join(directory, "src-other", "keep"), "utf8"), "outside selection\n");
}));

test("a stale file fails individually while unchanged targets continue", async () => temporary(async (directory) => {
  await repository(directory);
  await writeFile(join(directory, "first"), "base\n");
  await writeFile(join(directory, "second"), "base\n");
  await commit(directory);
  await writeFile(join(directory, "first"), "first edit\n");
  await writeFile(join(directory, "second"), "second edit\n");
  const preview = await previewChanges(directory, "worktree", ["."]);
  const times = await lstat(join(directory, "first"));
  await writeFile(join(directory, "first"), "other edit\n");
  await utimes(join(directory, "first"), times.atime, times.mtime);
  const applied = await applyChanges(directory, preview, "stage");
  assert.deepEqual(applied.results.map((item) => [item.path, item.ok, item.code]), [["first", false, "STALE_PREVIEW"], ["second", true, undefined]]);
  assert.equal((await runGit(directory, ["show", ":first"])).stdout.toString(), "base\n");
  assert.equal((await runGit(directory, ["show", ":second"])).stdout.toString(), "second edit\n");
  assert.equal(await readFile(join(directory, "first"), "utf8"), "other edit\n");
}));

test("index, HEAD, attributes and Git configuration changes invalidate previews", async () => temporary(async (directory) => {
  await repository(directory);
  await writeFile(join(directory, "file"), "base\n");
  await commit(directory);
  await writeFile(join(directory, "file"), "edit\n");
  const beforeIndex = await previewChanges(directory, "worktree", ["file"]);
  await runGit(directory, ["add", "--", "file"], { write: true });
  assert.equal((await applyChanges(directory, beforeIndex, "discard")).results[0].code, "STALE_PREVIEW");
  const beforeHead = await previewChanges(directory, "index", ["file"]);
  await runGit(directory, ["commit", "--quiet", "--message", "External commit"], { write: true });
  assert.equal((await applyChanges(directory, beforeHead, "unstage")).results[0].code, "STALE_PREVIEW");
  await writeFile(join(directory, "file"), "another edit\n");
  const beforeAttributes = await snapshotFile(directory, "file");
  await writeFile(join(directory, ".gitattributes"), "file text eol=lf\n");
  await assert.rejects(assertSnapshot(beforeAttributes), (error: unknown) => error instanceof ChangeError && error.code === "STALE_PREVIEW");
  const beforeConfig = await snapshotFile(directory, "file");
  await runGit(directory, ["config", "core.autocrlf", "false"]);
  await assert.rejects(assertSnapshot(beforeConfig), (error: unknown) => error instanceof ChangeError && error.code === "STALE_PREVIEW");
}));

test("unborn unstaging removes only exact index entries and keeps files", async () => temporary(async (directory) => {
  await repository(directory);
  await writeFile(join(directory, "one"), "one\n");
  await writeFile(join(directory, "two"), "two\n");
  await runGit(directory, ["add", "--", "one", "two"], { write: true });
  const result = await applyChanges(directory, await previewChanges(directory, "index", ["one"]), "unstage");
  assert.equal(result.results[0].ok, true);
  assert.equal((await runGit(directory, ["ls-files", "-z"])).stdout.toString(), "two\0");
  assert.equal(await readFile(join(directory, "one"), "utf8"), "one\n");
}));

test("rename operations include both paths and reject a directory scope that would cross its boundary", async () => temporary(async (directory) => {
  await repository(directory);
  await mkdir(join(directory, "before"));
  await mkdir(join(directory, "after"));
  await writeFile(join(directory, "before", "file"), "rename contents\n");
  await commit(directory);
  await runGit(directory, ["mv", "--", "before/file", "after/file"], { write: true });
  const scoped = await previewChanges(directory, "index", ["after"]);
  assert.equal(scoped.targets.length, 0);
  assert.equal(scoped.issues[0].code, "INVALID_SCOPE");
  const explicit = await previewChanges(directory, "index", ["after/file"]);
  assert.equal(explicit.targets[0].originalPath, "before/file");
  const result = await applyChanges(directory, explicit, "unstage");
  assert.equal(result.results[0].ok, true);
  assert.equal((await runGit(directory, ["ls-files", "-z"])).stdout.toString(), "before/file\0");
  assert.equal(await readFile(join(directory, "after", "file"), "utf8"), "rename contents\n");
}));

test("discarding an unstaged edit of a staged rename preserves the staged rename", async () => temporary(async (directory) => {
  await repository(directory);
  const oldPath = "old name\n.txt";
  const newPath = "new name\n.txt";
  await writeFile(join(directory, oldPath), "base rename\n");
  await commit(directory);
  await runGit(directory, ["mv", "--", oldPath, newPath], { write: true });
  await writeFile(join(directory, newPath), "unstaged edit\n");
  const result = await applyChanges(directory, await previewChanges(directory, "worktree", [newPath]), "discard");
  assert.equal(result.results[0].ok, true);
  assert.equal(await readFile(join(directory, newPath), "utf8"), "base rename\n");
  assert.equal((await runGit(directory, ["diff", "--cached", "--name-status", "-z"])).stdout.toString(), `R100\0${oldPath}\0${newPath}\0`);
}));

test("file deletion staging, unstaging and discard preserve the intended index baseline", async () => temporary(async (directory) => {
  await repository(directory);
  await writeFile(join(directory, "file"), "base\n");
  await commit(directory);
  await unlink(join(directory, "file"));
  assert.equal((await applyChanges(directory, await previewChanges(directory, "worktree", ["file"]), "stage")).results[0].ok, true);
  assert.equal((await applyChanges(directory, await previewChanges(directory, "index", ["file"]), "unstage")).results[0].ok, true);
  assert.equal((await applyChanges(directory, await previewChanges(directory, "worktree", ["file"]), "discard")).results[0].ok, true);
  assert.equal(await readFile(join(directory, "file"), "utf8"), "base\n");
}));

test("binary and large files remain operable without a text diff", async () => temporary(async (directory) => {
  await repository(directory);
  const binary = Buffer.from([0, 255, 128, 10]);
  const large = Buffer.alloc(9 * 1024 * 1024, 97);
  await writeFile(join(directory, "binary"), binary);
  await writeFile(join(directory, "large"), large);
  const staged = await applyChanges(directory, await previewChanges(directory, "worktree", ["binary", "large"]), "stage");
  assert.ok(staged.results.every((item) => item.ok));
  await writeFile(join(directory, "binary"), Buffer.from([1, 2, 0, 3]));
  await writeFile(join(directory, "large"), Buffer.alloc(9 * 1024 * 1024, 98));
  const discarded = await applyChanges(directory, await previewChanges(directory, "worktree", ["binary", "large"]), "discard");
  assert.ok(discarded.results.every((item) => item.ok));
  assert.deepEqual(await readFile(join(directory, "binary")), binary);
  assert.deepEqual(await readFile(join(directory, "large")), large);
}));

test("special filenames stay literal and untracked deletion is explicit and individually guarded", async () => temporary(async (directory) => {
  await repository(directory);
  const name = "\uFEFF $(touch MUST_NOT_RUN) [x]*\\literal\t\n.txt ";
  await writeFile(join(directory, name), "untracked\n");
  const preview = await previewChanges(directory, "worktree", [name]);
  assert.deepEqual(preview.warnings.map((warning) => warning.path), [name]);
  assert.equal(preview.targets[0].deleteUntracked, true);
  assert.equal((await applyChanges(directory, preview, "discard")).results[0].ok, true);
  await assert.rejects(readFile(join(directory, name)), { code: "ENOENT" });
  await assert.rejects(readFile(join(directory, "MUST_NOT_RUN")), { code: "ENOENT" });
}));

test("leaf symlinks can be staged and discarded without reading or changing an outside target", async () => temporary(async (directory) => {
  const repo = join(directory, "repo");
  const outside = join(directory, "outside");
  const other = join(directory, "other");
  await repository(repo);
  await writeFile(outside, "outside must survive\n");
  await writeFile(other, "other must survive\n");
  await symlink(outside, join(repo, "link"));
  assert.equal((await applyChanges(repo, await previewChanges(repo, "worktree", ["link"]), "stage")).results[0].ok, true);
  await unlink(join(repo, "link"));
  await symlink(other, join(repo, "link"));
  assert.equal((await applyChanges(repo, await previewChanges(repo, "worktree", ["link"]), "discard")).results[0].ok, true);
  assert.equal(await readlink(join(repo, "link")), outside);
  await symlink(outside, join(repo, "untracked-link"));
  assert.equal((await applyChanges(repo, await previewChanges(repo, "worktree", ["untracked-link"]), "discard")).results[0].ok, true);
  assert.equal(await readFile(outside, "utf8"), "outside must survive\n");
  assert.equal(await readFile(other, "utf8"), "other must survive\n");
}));

test("scope rejects metadata, traversal, nested repositories and a replaced symlink parent", async () => temporary(async (directory) => {
  const repo = join(directory, "repo");
  const nested = join(repo, "nested");
  const outside = join(directory, "outside");
  await repository(repo);
  await mkdir(join(repo, "tracked"));
  await writeFile(join(repo, "tracked", "file"), "base\n");
  await commit(repo);
  for (const path of ["../outside", "/tmp/outside", ".git/config", "tracked/../file", "tracked/.GIT/config"]) await assert.rejects(previewChanges(repo, "worktree", [path]), (error: unknown) => error instanceof ChangeError && error.code === "INVALID_SCOPE");
  await repository(nested);
  const nestedPreview = await previewChanges(repo, "worktree", ["."]);
  assert.ok(nestedPreview.issues.some((entry) => entry.path.startsWith("nested") && entry.code === "INVALID_SCOPE"));
  assert.ok(!nestedPreview.targets.some((entry) => entry.path.startsWith("nested")));
  await writeFile(join(repo, "ordinary"), "safe sibling\n");
  const mixedPreview = await previewChanges(repo, "worktree", ["ordinary", "nested/"]);
  assert.deepEqual(mixedPreview.targets.map((entry) => entry.path), ["ordinary"]);
  assert.ok(mixedPreview.issues.some((entry) => entry.path === "nested/" && entry.code === "INVALID_SCOPE"));
  const mixedResult = await applyChanges(repo, mixedPreview, "stage");
  assert.ok(mixedResult.results.some((entry) => entry.path === "ordinary" && entry.ok));
  assert.ok(mixedResult.results.some((entry) => entry.path === "nested/" && !entry.ok));
  await runGit(repo, ["init", "--bare", "--quiet", "bare.git"]);
  const barePreview = await previewChanges(repo, "worktree", ["bare.git/HEAD"]);
  assert.equal(barePreview.targets.length, 0);
  assert.equal(barePreview.issues[0].code, "INVALID_SCOPE");
  await writeFile(join(repo, "tracked", "file"), "reviewed edit\n");
  const beforeReplacement = await previewChanges(repo, "worktree", ["tracked"]);
  await mkdir(outside);
  await writeFile(join(outside, "file"), "outside must survive\n");
  await rm(join(repo, "tracked"), { recursive: true });
  await symlink(outside, join(repo, "tracked"), "dir");
  const result = await applyChanges(repo, beforeReplacement, "discard");
  assert.equal(result.results[0].ok, false);
  assert.equal(result.results[0].code, "INVALID_SCOPE");
  assert.equal(await readFile(join(outside, "file"), "utf8"), "outside must survive\n");
}));

test("batch failures retain an external index lock and report every selected file", async () => temporary(async (directory) => {
  await repository(directory);
  await writeFile(join(directory, "one"), "one\n");
  await writeFile(join(directory, "two"), "two\n");
  const preview = await previewChanges(directory, "worktree", ["."]);
  const lock = join(directory, ".git", "index.lock");
  await writeFile(lock, "external lock owner\n");
  const result = await applyChanges(directory, preview, "stage");
  assert.equal(result.results.length, 2);
  assert.ok(result.results.every((item) => !item.ok && item.code === "GIT_EXIT"));
  assert.equal(await readFile(lock, "utf8"), "external lock owner\n");
}));

test("parent submodule staging updates only the gitlink and never discards the child's files", async () => temporary(async (directory) => {
  const parent = join(directory, "parent");
  const source = join(directory, "source");
  const child = join(parent, "module");
  await repository(parent);
  await repository(source);
  await writeFile(join(source, "file"), "child base\n");
  await commit(source);
  await runGit(parent, ["-c", "protocol.file.allow=always", "submodule", "add", "--quiet", "--", source, "module"], { write: true });
  await commit(parent);
  await runGit(child, ["config", "user.name", "GitTree Test"]);
  await runGit(child, ["config", "user.email", "gittree@example.invalid"]);
  await runGit(child, ["config", "commit.gpgsign", "false"]);
  await writeFile(join(child, "file"), "child committed\n");
  await commit(child);
  const childHead = (await runGit(child, ["rev-parse", "HEAD"])).stdout.toString().trim();
  const staged = await applyChanges(parent, await previewChanges(parent, "worktree", ["module"]), "stage");
  assert.deepEqual(staged.results, [{ path: "module", ok: true }]);
  assert.equal((await runGit(parent, ["rev-parse", ":module"])).stdout.toString().trim(), childHead);
  await writeFile(join(child, "file"), "child uncommitted must survive\n");
  const discard = await applyChanges(parent, await previewChanges(parent, "worktree", ["module"]), "discard");
  assert.equal(discard.results[0].ok, false);
  assert.equal(discard.results[0].code, "UNSUPPORTED_CHANGE");
  assert.equal(await readFile(join(child, "file"), "utf8"), "child uncommitted must survive\n");
}));

test("safe partial-write helpers replace regular entries, restore missing parents and reject tracked unlink", async () => temporary(async (directory) => {
  await repository(directory);
  await mkdir(join(directory, "nested"));
  await writeFile(join(directory, "nested", "file"), "base\n");
  await commit(directory);
  await rm(join(directory, "nested"), { recursive: true });
  const missing = await snapshotFile(directory, "nested/file");
  await withRepositoryWrite(directory, async () => writeWorktreeFile(missing, Buffer.from("restored partial\n")));
  assert.equal(await readFile(join(directory, "nested", "file"), "utf8"), "restored partial\n");
  await assert.rejects(removeWorktreeFile(await snapshotFile(directory, "nested/file")), (error: unknown) => error instanceof ChangeError && error.code === "UNSUPPORTED_CHANGE");
  const untracked = join(directory, "untracked");
  await writeFile(untracked, "old\n");
  const snapshot = await snapshotFile(directory, "untracked");
  await withRepositoryWrite(directory, async () => writeWorktreeFile(snapshot, Buffer.from("new\n")));
  assert.equal(await readFile(untracked, "utf8"), "new\n");
}));

test("a preview cannot be applied to another repository or the wrong group/action", async () => temporary(async (directory) => {
  const first = join(directory, "first");
  const second = join(directory, "second");
  await repository(first);
  await repository(second);
  await writeFile(join(first, "file"), "one\n");
  const preview = await previewChanges(first, "worktree", ["file"]);
  await assert.rejects(previewChanges("relative", "worktree", ["file"]), (error: unknown) => error instanceof ChangeError && error.code === "INVALID_SCOPE");
  await assert.rejects(applyChanges(second, preview, "stage"), (error: unknown) => error instanceof ChangeError && error.code === "INVALID_SCOPE");
  await assert.rejects(applyChanges(first, preview, "unstage"), (error: unknown) => error instanceof ChangeError && error.code === "INVALID_ACTION");
  assert.equal((await previewChanges(first, "worktree", [])).targets.length, 0);
}));
