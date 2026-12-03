import assert from "node:assert/strict";
import { mkdtemp, realpath, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { WorkspaceRepositories } from "../server/workspace-repositories.ts";
import { RepositoryScopes } from "../server/scope.ts";
import { discoverRepositories } from "../server/discovery.ts";
import { observeDirectories, type ObserveDirectoriesOptions } from "../server/refresh.ts";
import { readStatus } from "../server/status.ts";
import { runGit } from "../server/git-process.ts";
import type { ScanState } from "../shared/discovery.ts";
import { createHash } from "node:crypto";

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function until<T>(read: () => T | undefined): Promise<T> { const end = Date.now() + 8000; for (;;) { const value = read(); if (value !== undefined) return value; assert.ok(Date.now() < end, "workspace did not publish expected state"); await delay(10); } }
async function fixture(work: (root: string, a: string, b: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "gittree-shared-")));
  try {
    const paths = [join(root, "a"), join(root, "b")];
    for (const path of paths) { await mkdir(path); await runGit(path, ["init", "-q"]); await writeFile(join(path, "file.txt"), "original\n"); }
    // Finish fixture creation before measuring observation; macOS may deliver
    // coalesced directory-creation events after git init has returned.
    await delay(250);
    await work(root, paths[0], paths[1]);
  } finally { await rm(root, { recursive: true, force: true }); }
}
test("two consumers share discovery and ordinary saves read only their owning repository", async () => fixture(async (root, a, b) => {
  let discoveries = 0;
  const reads: string[] = [];
  const service = new WorkspaceRepositories(new RepositoryScopes(), {
    discover: async (...args) => { discoveries++; return discoverRepositories(...args); },
    status: async (path, options) => { reads.push(path); return readStatus(path, options); }, observe: observeDirectories,
  });
  const one = new AbortController(), two = new AbortController();
  const snapshots: ScanState[] = [];
  const interest = { workspaceId: "workspace", root, exclusions: [], revision: 0 };
  const first = service.observe(interest, async state => { snapshots.push(state); }, one.signal);
  const second = service.observe(interest, async () => {}, two.signal);
  try {
    await until(() => snapshots.find(state => state.complete));
    assert.equal(discoveries, 1, JSON.stringify(snapshots.map(state => ({ phase: state.phase, reason: state.reason, complete: state.complete, paths: state.repositories.map(repository => repository.path) }))));
    assert.equal(reads.filter(path => path === a).length, 1);
    assert.equal(reads.filter(path => path === b).length, 1);
    reads.length = 0;
    await writeFile(join(a, "file.txt"), "changed\n");
    await until(() => reads.includes(a) ? true : undefined);
    await delay(200);
    assert.equal(discoveries, 1);
    assert.ok(!reads.includes(b));
    one.abort(); await first;
    const before = reads.length;
    await writeFile(join(b, "file.txt"), "second consumer still alive\n");
    await until(() => reads.length > before && reads.includes(b) ? true : undefined);
  } finally { one.abort(); two.abort(); await Promise.all([first, second]); await service.close(); }
}));

test("a verified repository becomes operable while a later directory is still being discovered", async () => fixture(async (root, a) => {
  let unlock!: () => void;
  const gate = new Promise<void>(resolve => { unlock = resolve; });
  let entered = false;
  const scopes = new RepositoryScopes();
  const service = new WorkspaceRepositories(scopes, {
    discover: (...args) => discoverRepositories(...args), status: readStatus, observe: observeDirectories,
    discoveryOptions: { filesystem: { readDirectory: async path => {
      const { readdir } = await import("node:fs/promises");
      if (path.endsWith(`${join("", "b")}`)) { entered = true; await gate; }
      return readdir(path, { withFileTypes: true });
    } } },
  });
  const controller = new AbortController(), states: ScanState[] = [];
  const done = service.observe({ workspaceId: "w", root, exclusions: [], revision: 0 }, async state => { states.push(state); }, controller.signal);
  try {
    const early = await until(() => states.find(state => state.phase === "scanning" && state.repositories.some(repository => repository.path === a && repository.ready)));
    assert.ok(entered);
    const repository = early.repositories.find(repository => repository.path === a)!;
    assert.equal((await service.resolve("w", repository.id, root)).path, a);
    assert.equal(early.complete, false);
  } finally { unlock(); controller.abort(); await done; await service.close(); }
}));

test("an independent target revalidates its path without enumerating unrelated directories", async () => fixture(async (root, a, b) => {
  const reads: string[] = [];
  const service = new WorkspaceRepositories(new RepositoryScopes(), {
    discover: discoverRepositories, status: async (path, options) => { reads.push(path); return readStatus(path, options); }, observe: observeDirectories,
    discoveryOptions: { filesystem: { readDirectory: async () => { throw new Error("A target observation must not enumerate the workspace"); } } },
  });
  const controller = new AbortController(), states: ScanState[] = [];
  const id = createHash("sha256").update(a).digest("hex");
  const done = service.observe({ workspaceId: "w", root, exclusions: [], revision: 0, discover: false, target: { id, path: a } }, async state => { states.push(state); }, controller.signal);
  try {
    await until(() => states.find(state => state.repositories.some(repository => repository.ready)));
    assert.equal((await service.resolve("w", id, root)).path, a);
    assert.deepEqual(reads, [a]);
    await assert.rejects(service.resolve("w", createHash("sha256").update(b).digest("hex"), root), /outside/);
  } finally { controller.abort(); await done; await service.close(); }
}));

test("a new or removed subtree is discovered without enumerating an unrelated repository", async () => fixture(async (root, a, b) => {
  let observation!: ObserveDirectoriesOptions;
  const enumerated: string[] = [];
  const service = new WorkspaceRepositories(new RepositoryScopes(), {
    discover: discoverRepositories, status: readStatus,
    observe: async options => { observation = options; return { setRoots: async () => {}, reconcile: async () => {}, close() {} }; },
    discoveryOptions: { filesystem: { readDirectory: async path => {
      const { readdir } = await import("node:fs/promises"); enumerated.push(path); return readdir(path, { withFileTypes: true });
    } } },
  });
  const controller = new AbortController(), states: ScanState[] = [];
  const done = service.observe({ workspaceId: "w", root, exclusions: [], revision: 0 }, async state => { states.push(state); }, controller.signal);
  try {
    await until(() => states.find(state => state.complete));
    enumerated.length = 0;
    const subtree = join(a, "incoming"), child = join(subtree, "nested");
    await mkdir(child, { recursive: true }); await runGit(child, ["init", "-q"]);
    observation.onChange("filesystem", [{ root, path: subtree, event: "rename" }]);
    await until(() => states.at(-1)?.repositories.some(repository => repository.path === child && repository.ready) ? true : undefined);
    assert.ok(enumerated.includes(subtree)); assert.ok(!enumerated.includes(root)); assert.ok(!enumerated.includes(b));
    await rm(child, { recursive: true });
    observation.onChange("filesystem", [{ root, path: child, event: "rename" }]);
    await until(() => states.at(-1)?.phase === "watching" && !states.at(-1)?.repositories.some(repository => repository.path === child) ? true : undefined);
    assert.ok(!enumerated.includes(root)); assert.ok(!enumerated.includes(b));
  } finally { controller.abort(); await done; await service.close(); }
}));

test("a stalled consumer cannot block another consumer or prevent its own release", async () => fixture(async root => {
  const service = new WorkspaceRepositories();
  const slow = new AbortController(), fast = new AbortController();
  const interest = { workspaceId: "w", root, exclusions: [], revision: 0 };
  const blocked = service.observe(interest, () => new Promise<void>(() => {}), slow.signal);
  const states: ScanState[] = [];
  const live = service.observe(interest, async state => { states.push(state); }, fast.signal);
  try {
    await until(() => states.find(state => state.complete));
    slow.abort();
    await Promise.race([blocked, delay(500).then(() => { throw new Error("Aborted delivery remained blocked"); })]);
    assert.ok(states.at(-1)?.repositories.every(repository => repository.ready));
  } finally { slow.abort(); fast.abort(); await Promise.all([blocked, live]); await service.close(); }
}));
