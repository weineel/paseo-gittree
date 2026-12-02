import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { previewChanges, snapshotFile } from "../server/changes.ts";
import { assertReviewedDiff, readDiff } from "../server/diff.ts";
import { runGit } from "../server/git-process.ts";

async function fixture(work: (root: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "gittree-diff-review-")));
  try {
    await runGit(root, ["init", "--quiet"]);
    for (const [key, value] of [["user.name", "GitTree Review"], ["user.email", "review@example.invalid"], ["commit.gpgsign", "false"]]) await runGit(root, ["config", key, value]);
    await writeFile(join(root, "file.txt"), "base\n");
    await writeFile(join(root, "other.txt"), "base\n");
    await runGit(root, ["add", "-A", "--", "."], { write: true });
    await runGit(root, ["commit", "--quiet", "-m", "base"], { write: true });
    await work(root);
  } finally { await rm(root, { recursive: true, force: true }); }
}

const stale = (error: unknown) => error instanceof Error && "code" in error && error.code === "STALE_PREVIEW";

test("a current file plan is bound to the exact displayed worktree diff", () => fixture(async (root) => {
  await writeFile(join(root, "file.txt"), "reviewed edit\n");
  const diff = await readDiff(root, "file.txt", "worktree");
  const plan = await previewChanges(root, "worktree", ["file.txt"]);
  await assertReviewedDiff(plan.targets[0].snapshot, "worktree", diff.fingerprint);
  assert.equal(await readFile(join(root, "file.txt"), "utf8"), "reviewed edit\n");
  assert.equal((await runGit(root, ["show", ":file.txt"])).stdout.toString(), "base\n");
}));

test("new file plans cannot silently replace the content shown by an older diff", () => fixture(async (root) => {
  await writeFile(join(root, "file.txt"), "reviewed edit\n");
  const reviewed = await readDiff(root, "file.txt", "worktree");
  await writeFile(join(root, "file.txt"), "late unseen edit\n");
  const newPlan = await previewChanges(root, "worktree", ["file.txt"]);
  await assert.rejects(assertReviewedDiff(newPlan.targets[0].snapshot, "worktree", reviewed.fingerprint), stale);
  assert.equal(await readFile(join(root, "file.txt"), "utf8"), "late unseen edit\n");
}));

test("a current diff cannot authorize an older server-owned file plan", () => fixture(async (root) => {
  await writeFile(join(root, "file.txt"), "first edit\n");
  const oldPlan = await previewChanges(root, "worktree", ["file.txt"]);
  await writeFile(join(root, "file.txt"), "newer edit\n");
  const current = await readDiff(root, "file.txt", "worktree");
  await assert.rejects(assertReviewedDiff(oldPlan.targets[0].snapshot, "worktree", current.fingerprint), stale);
}));

test("review tokens cannot cross filenames or index/worktree groups for an MM file", () => fixture(async (root) => {
  await writeFile(join(root, "file.txt"), "staged\n");
  await runGit(root, ["add", "--", "file.txt"], { write: true });
  await writeFile(join(root, "file.txt"), "working\n");
  await writeFile(join(root, "other.txt"), "working\n");
  const index = await readDiff(root, "file.txt", "index");
  const working = await readDiff(root, "file.txt", "worktree");
  const file = await snapshotFile(root, "file.txt");
  await assertReviewedDiff(file, "index", index.fingerprint);
  await assertReviewedDiff(file, "worktree", working.fingerprint);
  await assert.rejects(assertReviewedDiff(file, "worktree", index.fingerprint), stale);
  await assert.rejects(assertReviewedDiff(file, "index", working.fingerprint), stale);
  await assert.rejects(assertReviewedDiff(await snapshotFile(root, "other.txt"), "worktree", working.fingerprint), stale);
}));

test("matching binary and large-file reviews retain their file-level operation path", () => fixture(async (root) => {
  for (const [path, data, expected] of [["binary.bin", Buffer.from([0, 255, 1]), "binary"], ["large.txt", Buffer.alloc(1024 * 1024 + 1, 97), "large"]] as const) {
    await writeFile(join(root, path), data);
    const diff = await readDiff(root, path, "worktree");
    assert.equal(diff.kind, expected);
    const plan = await previewChanges(root, "worktree", [path]);
    await assertReviewedDiff(plan.targets[0].snapshot, "worktree", diff.fingerprint);
  }
}));
