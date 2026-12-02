import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { applyResolution, deleteConflict, previewResolution, readConflict, saveConflict } from "../server/conflicts.ts";
import { runGit } from "../server/git-process.ts";
import { readStatus } from "../server/status.ts";

async function fixture(work: (root: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "gittree-conflicts-")));
  try { await work(root); } finally { await rm(root, { recursive: true, force: true }); }
}
const git = async (repo: string, ...args: string[]) => (await runGit(repo, args)).stdout.toString("utf8");

async function conflicted(root: string, files: Record<string, { base: string | Buffer; ours: string | Buffer; theirs: string | Buffer }>) {
  const repo = join(root, "repo");
  await mkdir(repo);
  await git(repo, "init", "--initial-branch=main");
  await git(repo, "config", "user.name", "GitTree conflict fixture");
  await git(repo, "config", "user.email", "fixture@example.invalid");
  await git(repo, "config", "commit.gpgsign", "false");
  const hooks = join(root, "hooks"); await mkdir(hooks);
  await git(repo, "config", "core.hooksPath", hooks);
  for (const [path, value] of Object.entries(files)) { await mkdir(dirname(join(repo, path)), { recursive: true }); await writeFile(join(repo, path), value.base); }
  await git(repo, "add", "--all"); await git(repo, "commit", "-m", "base");
  await git(repo, "switch", "--create", "side");
  for (const [path, value] of Object.entries(files)) await writeFile(join(repo, path), value.theirs);
  await git(repo, "commit", "-am", "theirs");
  await git(repo, "switch", "main");
  for (const [path, value] of Object.entries(files)) await writeFile(join(repo, path), value.ours);
  await git(repo, "commit", "-am", "ours");
  assert.equal((await runGit(repo, ["merge", "--no-edit", "side"], { allowedExitCodes: [0, 1] })).status, 1);
  return repo;
}
const normal = { base: "base\n", ours: "ours\n", theirs: "theirs\n" };

test("conflict text can be edited without staging, then explicitly resolved without continuing merge", () => fixture(async root => {
  const repo = await conflicted(root, { "src/冲突 file\n.txt": normal });
  const path = "src/冲突 file\n.txt";
  const view = await readConflict(repo, path);
  assert.equal(view.kind, "text"); assert.equal(view.markers, true);
  assert.deepEqual(view.stages.map(stage => stage.stage), [1, 2, 3]);
  const saved = await saveConflict(repo, path, view.fingerprint, "resolved manually\n");
  assert.equal(saved.action, "saved");
  assert.ok((await git(repo, "ls-files", "--unmerged", "-z")).length);
  assert.equal(await git(repo, "show", `:2:${path}`), "ours\n");
  const review = await previewResolution(repo, [path]);
  assert.equal(review.targets[0]!.view.markers, false);
  assert.equal(review.targets[0]!.view.content, null, "review plans do not retain editor text");
  const applied = await applyResolution(repo, review);
  assert.deepEqual(applied.results, [{ path, ok: true }]);
  assert.equal(await git(repo, "ls-files", "--unmerged", "-z"), "");
  assert.equal(await git(repo, "show", `:${path}`), "resolved manually\n");
  assert.equal((await readStatus(repo)).operation, "merge");
}));

test("stale editor content and stale resolution reviews preserve the external file and unmerged index", () => fixture(async root => {
  const repo = await conflicted(root, { "file.txt": normal });
  const view = await readConflict(repo, "file.txt");
  await writeFile(join(repo, "file.txt"), "external edit\n");
  await assert.rejects(saveConflict(repo, "file.txt", view.fingerprint, "old editor draft\n"), /changed/);
  await assert.rejects(previewResolution(repo, ["file.txt"], { expectedView: { path: "file.txt", fingerprint: view.fingerprint } }), /changed/);
  await assert.rejects(previewResolution(repo, ["file.txt"], { expectedView: { path: "other-file", fingerprint: view.fingerprint } }), /does not match/);
  assert.equal(await readFile(join(repo, "file.txt"), "utf8"), "external edit\n");
  const plan = await previewResolution(repo, ["file.txt"]);
  await writeFile(join(repo, "file.txt"), "new external edit\n");
  const result = await applyResolution(repo, plan);
  assert.equal(result.results?.[0]?.ok, false);
  assert.ok((await git(repo, "ls-files", "--unmerged", "-z")).length);
  assert.equal(await readFile(join(repo, "file.txt"), "utf8"), "new external edit\n");
}));

test("directory resolution stays in scope and reports stale files individually", () => fixture(async root => {
  const repo = await conflicted(root, { "src/a.txt": normal, "src/b.txt": normal, "other/c.txt": normal });
  const plan = await previewResolution(repo, ["src/a.txt", "src/b.txt", "other/c.txt"], { directoryScope: "src" });
  assert.equal(plan.issues.length, 1);
  await writeFile(join(repo, "src/b.txt"), "changed after review\n");
  const result = await applyResolution(repo, plan);
  assert.equal(result.results?.find(item => item.path === "src/a.txt")?.ok, true);
  assert.equal(result.results?.find(item => item.path === "src/b.txt")?.ok, false);
  assert.equal(result.results?.find(item => item.path === "other/c.txt")?.ok, false);
  assert.deepEqual((await readStatus(repo)).changes.filter(change => change.kind === "conflict").map(change => change.path), ["other/c.txt", "src/b.txt"]);
}));

test("a missing conflict can be recreated with its executable mode or explicitly staged as deleted", () => fixture(async root => {
  const repo = await conflicted(root, { "file.txt": normal });
  // Turn all unmerged entries into executable entries, preserving their real object IDs.
  const stages = (await readConflict(repo, "file.txt")).stages;
  await runGit(repo, ["update-index", "-z", "--index-info"], { input: stages.map(entry => `100755 ${entry.oid} ${entry.stage}\tfile.txt\0`).join("") });
  await rm(join(repo, "file.txt"));
  const missing = await readConflict(repo, "file.txt");
  assert.equal(missing.kind, "missing");
  await saveConflict(repo, "file.txt", missing.fingerprint, "keep this executable\n");
  assert.equal((await stat(join(repo, "file.txt"))).mode & 0o111, 0o111);
  const current = await readConflict(repo, "file.txt");
  const result = await deleteConflict(repo, "file.txt", current.fingerprint);
  assert.equal(result.results?.[0]?.ok, true);
  await assert.rejects(stat(join(repo, "file.txt")), { code: "ENOENT" });
  assert.equal(await git(repo, "ls-files", "--unmerged", "-z"), "");
  assert.equal((await readStatus(repo)).operation, "merge");
}));

test("binary conflicts stay file-level, large text is explicit and the editor refuses metadata or unconflicted files", () => fixture(async root => {
  const repo = await conflicted(root, { "binary.bin": { base: Buffer.from([0, 1]), ours: Buffer.from([0, 2]), theirs: Buffer.from([0, 3]) }, "large.txt": normal });
  const binary = await readConflict(repo, "binary.bin");
  assert.equal(binary.kind, "binary"); assert.equal(binary.content, null);
  await assert.rejects(saveConflict(repo, "binary.bin", binary.fingerprint, "not binary\n"), /binary|text/i);
  await writeFile(join(repo, "large.txt"), "x".repeat(1024 * 1024 + 1));
  assert.equal((await readConflict(repo, "large.txt")).kind, "large");
  await assert.rejects(readConflict(repo, ".git/config"), /no longer conflicted/);
  await assert.rejects(readConflict(repo, "../outside"), /no longer conflicted/);
  const plan = await previewResolution(repo, ["binary.bin"]);
  assert.equal((await applyResolution(repo, plan)).results?.[0]?.ok, true);
  assert.deepEqual((await runGit(repo, ["show", ":binary.bin"])).stdout, Buffer.from([0, 2]));
}));

test("an ancestor symlink replacement never lets a conflict save change an outside file", () => fixture(async root => {
  const repo = await conflicted(root, { "src/file.txt": normal });
  const view = await readConflict(repo, "src/file.txt");
  const outside = join(root, "outside"); await mkdir(outside);
  await writeFile(join(outside, "file.txt"), "outside must survive\n");
  await rename(join(repo, "src"), join(repo, "saved-src"));
  await symlink(outside, join(repo, "src"));
  await assert.rejects(saveConflict(repo, "src/file.txt", view.fingerprint, "wrong target\n"));
  assert.equal(await readFile(join(outside, "file.txt"), "utf8"), "outside must survive\n");
}));

test("resolution retains external index locks and rejects another repository's review", () => fixture(async root => {
  const repo = await conflicted(root, { "file.txt": normal });
  const plan = await previewResolution(repo, ["file.txt"]);
  const other = join(root, "other"); await mkdir(other); await git(other, "init");
  await assert.rejects(applyResolution(other, plan), /another repository/);
  await writeFile(join(repo, ".git/index.lock"), "external lock owner\n");
  assert.equal((await applyResolution(repo, plan)).results?.[0]?.ok, false);
  assert.equal(await readFile(join(repo, ".git/index.lock"), "utf8"), "external lock owner\n");
  assert.ok((await git(repo, "ls-files", "--unmerged", "-z")).length);
}));
