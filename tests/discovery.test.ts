import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { discoverRepositories, type DiscoveryProgress } from "../server/discovery.ts";
import { runGit } from "../server/git-process.ts";

async function temporary(work: (directory: string) => Promise<void>) {
  const path = await realpath(await mkdtemp(join(tmpdir(), "paseo-gittree-discovery-")));
  try { await work(path); }
  finally { await rm(path, { recursive: true, force: true }); }
}

async function repository(path: string, commit = false) {
  await mkdir(path, { recursive: true });
  await runGit(path, ["init", "--quiet"]);
  await runGit(path, ["config", "user.name", "GitTree Test"]);
  await runGit(path, ["config", "user.email", "gittree@example.invalid"]);
  await runGit(path, ["config", "commit.gpgsign", "false"]);
  if (commit) {
    await writeFile(join(path, "seed"), "initial\n");
    await runGit(path, ["add", "--", "seed"], { write: true });
    await runGit(path, ["commit", "--quiet", "-m", "seed"], { write: true });
  }
}

test("recurses through hidden, ignored, deep and conventional directories without entering .git or symlinks", async () => temporary(async (directory) => {
  const root = join(directory, "workspace");
  await mkdir(root);
  const main = join(root, "main");
  const nested = join(main, "nested");
  const hidden = join(root, ".hidden", "repo");
  const ignored = join(root, "ignored", "repo");
  const conventional = join(root, "node_modules", "vendor", "repo");
  const deep = join(root, ...Array.from({ length: 14 }, (_, index) => `depth-${index}`), "repo");
  const significant = join(root, "repository with space and\nnewline \r");
  const external = join(directory, "outside");
  for (const path of [main, nested, hidden, ignored, conventional, deep, significant, external]) await repository(path);
  await writeFile(join(root, ".gitignore"), "ignored/\n.hidden/\nnode_modules/\n");
  const metadataTrap = join(main, ".git", "nested-repository");
  await repository(metadataTrap);
  await symlink(external, join(root, "outside-link"), "dir");
  await symlink(main, join(root, "duplicate-link"), "dir");
  await symlink(root, join(root, "loop"), "dir");
  const updates: DiscoveryProgress[] = [];
  const result = await discoverRepositories(root, { onProgress: async (update) => { updates.push(update); } });
  assert.equal(result.complete, true);
  assert.equal(result.cancelled, false);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.repositories.map((repo) => repo.path).sort(), [main, nested, hidden, ignored, conventional, deep, significant].sort());
  assert.ok(result.repositories.every((repo) => repo.source === "descendant"));
  assert.ok(result.repositories.every((repo) => repo.kind === "repository"));
  assert.equal(new Set(result.repositories.map((repo) => repo.id)).size, result.repositories.length);
  assert.ok(result.repositories.every((repo) => repo.gitDirectory === join(repo.path, ".git")));
  assert.equal(updates[0]!.phase, "scanning");
  assert.equal(updates[0]!.repositories.length, 0);
  assert.ok(updates.some((update) => update.repositories.length > 0 && update.repositories.length < result.repositories.length && !update.complete));
  assert.equal(updates.at(-1)!.phase, "complete");
  assert.equal(updates.at(-1)!.pendingDirectories, 0);
  assert.ok(updates.every((update, index) => index === 0 || update.scannedDirectories >= updates[index - 1]!.scannedDirectories));
  assert.equal(updates[0]!.repositories.length, 0, "published snapshots must not later mutate");
}));

test("distinguishes initialized submodules, independent worktrees and bare repositories within the scope", async () => temporary(async (directory) => {
  const source = join(directory, "source");
  const root = join(directory, "workspace");
  const main = join(root, "main");
  await repository(source, true);
  await mkdir(root);
  await repository(main, true);
  const submodule = join(main, "modules", "dependency");
  await runGit(main, ["-c", "protocol.file.allow=always", "submodule", "add", "--quiet", source, "modules/dependency"], { write: true });
  const worktree = join(root, "linked-worktree");
  const outsideWorktree = join(directory, "outside-worktree");
  await runGit(main, ["worktree", "add", "--quiet", "-b", "inside", worktree], { write: true });
  await runGit(main, ["worktree", "add", "--quiet", "-b", "outside", outsideWorktree], { write: true });
  const bare = join(root, "bare.git");
  await runGit(directory, ["clone", "--bare", "--quiet", source, bare]);
  const bareWorktree = join(bare, "working-directory");
  await runGit(bare, ["worktree", "add", "--quiet", "--detach", bareWorktree], { write: true });
  const result = await discoverRepositories(root);
  assert.equal(result.complete, true);
  assert.deepEqual(result.repositories.map((repo) => repo.path).sort(), [main, submodule, worktree, bareWorktree].sort());
  assert.equal(result.repositories.find((repo) => repo.path === submodule)!.kind, "submodule");
  for (const path of [worktree, bareWorktree]) {
    const repo = result.repositories.find((entry) => entry.path === path)!;
    assert.equal(repo.kind, "worktree");
    assert.notEqual(repo.gitDirectory, repo.commonDirectory);
  }
  assert.equal(result.repositories.find((repo) => repo.path === worktree)!.commonDirectory, join(main, ".git"));
  assert.equal(result.repositories.find((repo) => repo.path === bareWorktree)!.commonDirectory, bare);
  assert.deepEqual(result.issues.map(({ path, kind }) => ({ path, kind })), [{ path: bare, kind: "bare" }]);
  const bareRoot = await discoverRepositories(bare);
  assert.equal(bareRoot.complete, true);
  assert.deepEqual(bareRoot.repositories.map((repo) => repo.path), [bareWorktree]);
  assert.ok(bareRoot.issues.some((issue) => issue.path === bare && issue.kind === "bare"));
}));

test("includes only the nearest containing repository and preserves root repository source", async () => temporary(async (directory) => {
  const outer = join(directory, "outer");
  const nearest = join(outer, "nearest");
  const root = join(nearest, "scope", "workspace");
  const child = join(root, "child");
  await repository(outer);
  await repository(nearest);
  await mkdir(root, { recursive: true });
  await repository(child);
  const result = await discoverRepositories(root);
  assert.equal(result.complete, true);
  assert.deepEqual(result.repositories.map((repo) => [repo.path, repo.source]), [[nearest, "parent"], [child, "descendant"]]);
  assert.ok(!result.repositories.some((repo) => repo.path === outer));
  const rootResult = await discoverRepositories(nearest);
  assert.equal(rootResult.repositories.find((repo) => repo.path === nearest)!.source, "workspace");
  assert.ok(!rootResult.repositories.some((repo) => repo.path === outer));
}));

test("applies the containing-parent rule to worktrees without importing their siblings", async () => temporary(async (directory) => {
  const main = join(directory, "main");
  const linked = join(directory, "linked");
  const root = join(linked, "scope");
  await repository(main, true);
  await runGit(main, ["worktree", "add", "--quiet", "-b", "linked", linked], { write: true });
  await mkdir(root);
  const result = await discoverRepositories(root);
  assert.equal(result.complete, true);
  assert.equal(result.repositories.length, 1);
  assert.equal(result.repositories[0]!.path, linked);
  assert.equal(result.repositories[0]!.source, "parent");
  assert.equal(result.repositories[0]!.kind, "worktree");
}));

test("canonicalizes an explicitly selected root symlink, keeps stable IDs and rejects out-of-scope exclusions", async () => temporary(async (directory) => {
  const root = join(directory, "workspace");
  const alias = join(directory, "alias");
  const excluded = join(root, "exclude");
  const similar = join(root, "excluded-name-prefix");
  await repository(root);
  await repository(excluded);
  await repository(similar);
  await symlink(root, alias, "dir");
  const result = await discoverRepositories(alias, { exclusions: ["exclude"] });
  assert.equal(result.root, root);
  assert.equal(result.complete, true);
  assert.deepEqual(result.repositories.map((repo) => repo.path).sort(), [root, similar].sort());
  assert.deepEqual(result.issues.map(({ path, kind }) => ({ path, kind })), [{ path: excluded, kind: "excluded" }]);
  const same = await discoverRepositories(root, { exclusions: [excluded] });
  assert.deepEqual(result.repositories, same.repositories);
  const canonicalExclusion = await discoverRepositories(alias, { exclusions: [excluded] });
  assert.deepEqual(result.repositories, canonicalExclusion.repositories);
  const none = await discoverRepositories(root, { exclusions: ["."] });
  assert.equal(none.complete, true);
  assert.deepEqual(none.repositories, []);
  assert.equal(none.scannedDirectories, 0);
  await assert.rejects(discoverRepositories(root, { exclusions: ["../outside"] }), /inside the workspace/);
  await assert.rejects(discoverRepositories(root, { exclusions: [""] }), /non-empty/);
  await assert.rejects(discoverRepositories(root, { exclusions: ["a\0b"] }), /NUL/);
  await assert.rejects(discoverRepositories("relative"), /absolute/);
}));

test("reports corrupt markers and deterministic unreadable directories without losing valid repositories", async () => temporary(async (directory) => {
  const root = join(directory, "workspace");
  const good = join(root, "good");
  const broken = join(root, "broken");
  const denied = join(root, "denied");
  await mkdir(root);
  await repository(good);
  await mkdir(broken);
  await writeFile(join(broken, ".git"), "gitdir: missing-target\n");
  await repository(join(denied, "hidden-repository"));
  const result = await discoverRepositories(root, { filesystem: {
    readDirectory: async (path) => {
      if (path === denied) throw Object.assign(new Error("Controlled permission denied"), { code: "EACCES" });
      return readdir(path, { withFileTypes: true });
    },
  } });
  assert.equal(result.complete, false);
  assert.equal(result.cancelled, false);
  assert.deepEqual(result.repositories.map((repo) => repo.path), [good]);
  assert.ok(result.issues.some((issue) => issue.path === broken && issue.kind === "git"));
  assert.ok(result.issues.some((issue) => issue.path === denied && issue.kind === "unreadable" && /EACCES/.test(issue.message)));
  const missing = await discoverRepositories(join(directory, "missing"));
  assert.equal(missing.complete, false);
  assert.equal(missing.scannedDirectories, 0);
  assert.equal(missing.issues[0]!.kind, "unreadable");
}));

test("uses actual filesystem permission failures when the operating system enforces them", async (context) => temporary(async (directory) => {
  const root = join(directory, "workspace");
  const denied = join(root, "denied");
  await mkdir(denied, { recursive: true });
  await chmod(denied, 0o000);
  try {
    try {
      await readdir(denied);
      context.skip("This runtime can read mode-000 directories; deterministic EACCES capability-injection coverage is separate.");
      return;
    } catch (error) {
      assert.equal((error as NodeJS.ErrnoException).code, "EACCES");
    }
    const result = await discoverRepositories(root);
    assert.equal(result.complete, false);
    assert.ok(result.issues.some((issue) => issue.path === denied && issue.kind === "unreadable"));
  } finally { await chmod(denied, 0o700); }
}));

test("retains progressive results on cancellation and never reports a cancelled scan complete", async () => temporary(async (directory) => {
  const first = join(directory, "a");
  const second = join(directory, "b");
  await repository(first);
  await repository(second);
  const controller = new AbortController();
  const phases: string[] = [];
  const result = await discoverRepositories(directory, { signal: controller.signal, onProgress: (update) => {
    phases.push(update.phase);
    if (update.repositories.length) controller.abort();
  } });
  assert.equal(result.cancelled, true);
  assert.equal(result.complete, false);
  assert.deepEqual(result.repositories.map((repo) => repo.path), [first]);
  assert.equal(phases.at(-1), "cancelled");
  assert.ok(!phases.includes("complete"));
  let reads = 0;
  const preCancelled = await discoverRepositories(directory, { signal: controller.signal, filesystem: {
    readDirectory: async () => { reads++; return []; },
  } });
  assert.equal(preCancelled.cancelled, true);
  assert.equal(reads, 0);
}));

test("rejects a failed progress sink instead of disguising delivery failure as repository state", async () => temporary(async (directory) => {
  await repository(directory);
  await assert.rejects(discoverRepositories(directory, { onProgress: (update) => {
    if (update.repositories.length) throw new Error("Subscriber unavailable");
  } }), /Subscriber unavailable/);
  let firstFailure = true;
  await assert.rejects(discoverRepositories(directory, { onProgress: (update) => {
    if (update.repositories.length && firstFailure) { firstFailure = false; throw new Error("One delivery failed"); }
  } }), /One delivery failed/);
}));

test("does not treat ordinary HEAD/objects/refs data as a bare repository and recalibrates after addition/removal", async () => temporary(async (directory) => {
  await writeFile(join(directory, "HEAD"), "ordinary data\n");
  await mkdir(join(directory, "objects"));
  await mkdir(join(directory, "refs"));
  const initial = await discoverRepositories(directory);
  assert.equal(initial.complete, true);
  assert.deepEqual(initial.repositories, []);
  assert.deepEqual(initial.issues, []);
  const added = join(directory, "objects", "new-repository");
  await repository(added);
  const afterAdd = await discoverRepositories(directory);
  assert.deepEqual(afterAdd.repositories.map((repo) => repo.path), [added]);
  await rm(added, { recursive: true });
  const afterRemove = await discoverRepositories(directory);
  assert.equal(afterRemove.complete, true);
  assert.deepEqual(afterRemove.repositories, []);
}));
