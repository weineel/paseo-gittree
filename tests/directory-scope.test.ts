import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyChanges, previewChanges } from "../server/changes.ts";
import { runGit } from "../server/git-process.ts";

async function fixture(work: (root: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "gittree-directory-scope-")));
  try {
    await runGit(root, ["init", "--quiet"]);
    for (const [key, value] of [["user.name", "GitTree Review"], ["user.email", "review@example.invalid"], ["commit.gpgsign", "false"]]) await runGit(root, ["config", key, value]);
    await mkdir(join(root, "outside")); await mkdir(join(root, "src"));
    await writeFile(join(root, "outside", "old"), "rename base\n");
    await writeFile(join(root, "src", "other"), "other base\n");
    await runGit(root, ["add", "-A", "--", "."], { write: true });
    await runGit(root, ["commit", "--quiet", "-m", "base"], { write: true });
    await runGit(root, ["mv", "--", "outside/old", "src/new"], { write: true });
    await writeFile(join(root, "src", "other"), "other staged\n");
    await runGit(root, ["add", "--", "src/other"], { write: true });
    await work(root);
  } finally { await rm(root, { recursive: true, force: true }); }
}

test("flattened visible leaves retain their directory boundary for a cross-directory rename", () => fixture(async (root) => {
  const before = (await runGit(root, ["ls-files", "--stage", "-z", "--", "outside/old", "src/new"])).stdout;
  const plan = await previewChanges(root, "index", ["src/new", "src/other"], { directoryScope: "src" });
  assert.deepEqual(plan.targets.map((target) => target.path), ["src/other"]);
  assert.ok(plan.issues.some((issue) => issue.path === "src/new" && issue.code === "INVALID_SCOPE"));
  const result = await applyChanges(root, plan, "unstage");
  assert.ok(result.results.some((item) => item.path === "src/new" && !item.ok));
  assert.ok(result.results.some((item) => item.path === "src/other" && item.ok));
  assert.deepEqual((await runGit(root, ["ls-files", "--stage", "-z", "--", "outside/old", "src/new"])).stdout, before);
  assert.equal((await runGit(root, ["show", ":src/other"])).stdout.toString(), "other base\n");
  assert.equal(await readFile(join(root, "src", "other"), "utf8"), "other staged\n");
}));

test("an explicitly selected rename file still authorizes both displayed paths", () => fixture(async (root) => {
  const plan = await previewChanges(root, "index", ["src/new"]);
  assert.equal(plan.issues.length, 0);
  assert.equal(plan.targets[0].originalPath, "outside/old");
  const result = await applyChanges(root, plan, "unstage");
  assert.equal(result.results[0].ok, true);
  assert.equal((await runGit(root, ["ls-files", "-z", "--", "outside/old", "src/new"])).stdout.toString(), "outside/old\0");
}));
