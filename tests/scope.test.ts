import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { discoverRepositories } from "../server/discovery.ts";
import { runGit } from "../server/git-process.ts";
import { RepositoryScopes } from "../server/scope.ts";

async function fixture(work: (root: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "gittree-scope-")));
  try { await work(root); } finally { await rm(root, { recursive: true, force: true }); }
}

test("RPC repository scopes bind live discoveries to the workspace and canonical root", () => fixture(async root => {
  const repo = join(root, "repo\nwith trailing space ");
  const outside = join(root, "outside");
  await mkdir(repo); await mkdir(outside);
  await runGit(repo, ["init"]); await runGit(outside, ["init"]);
  const result = await discoverRepositories(repo);
  const repository = result.repositories[0]!;
  const scopes = new RepositoryScopes();
  await assert.rejects(scopes.resolve("workspace", repository.id, repo), /scope/);
  const lease = scopes.open("workspace", repo);
  lease.update(result.repositories);
  assert.equal((await scopes.resolve("workspace", repository.id, repo)).path, repo);
  await assert.rejects(scopes.resolve("other", repository.id, repo), /scope/);
  await assert.rejects(scopes.resolve("workspace", repository.id, outside), /scope/);
  await assert.rejects(scopes.resolve("workspace", "fabricated", repo), /scope/);
  lease.close();
  await assert.rejects(scopes.resolve("workspace", repository.id, repo), /scope/);
}));

test("independent panel leases do not revoke each other and removed discoveries cannot operate", () => fixture(async root => {
  await runGit(root, ["init"]);
  const result = await discoverRepositories(root);
  const repository = result.repositories[0]!;
  const scopes = new RepositoryScopes();
  const a = scopes.open("workspace", root), b = scopes.open("workspace", root);
  a.update(result.repositories); b.update(result.repositories); a.close();
  assert.equal((await scopes.resolve("workspace", repository.id, root)).id, repository.id);
  b.update([]);
  await assert.rejects(scopes.resolve("workspace", repository.id, root), /scope/);
  b.update(result.repositories); scopes.close();
  await assert.rejects(scopes.resolve("workspace", repository.id, root), /scope/);
}));

test("a repository redirected to another Git directory is refused until refreshed", () => fixture(async root => {
  const repo = join(root, "repo"), other = join(root, "other");
  await mkdir(repo); await mkdir(other);
  await runGit(repo, ["init"]); await runGit(other, ["init"]);
  const result = await discoverRepositories(repo);
  const scopes = new RepositoryScopes();
  scopes.open("workspace", repo).update(result.repositories);
  await rename(join(repo, ".git"), join(repo, ".saved-git"));
  await writeFile(join(repo, ".git"), `gitdir: ${join(other, ".git")}\n`);
  await assert.rejects(scopes.resolve("workspace", result.repositories[0]!.id, repo), /identity changed/);
}));
