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
    const recovery = new AbortController(), replay: ScanState[] = [];
    const fresh = service.observe({ ...interest, incremental: true, revision: 4, refreshCause: "snapshot" }, async state => { replay.push(state); }, recovery.signal);
    try {
      const restored = await until(() => replay.find(state => state.repositories.length === 2));
      assert.equal(restored.baseSequence, undefined);
      assert.equal(discoveries, 1);
      assert.equal(reads.length, 2);
    } finally { recovery.abort(); await fresh; }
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

  // An older saved Diff has a worktree ID but no path hint. On a cold daemon
  // discover its identity, authorize only that target and then publish its file version.
  const cold = new WorkspaceRepositories();
  const reopened = new AbortController();
  const updates: ScanState[] = [];
  const restoring = cold.observe({ workspaceId: "w", root, exclusions: [], revision: 0, discover: false,
    target: { id, file: "file.txt", group: "worktree" } }, async state => { updates.push(state); }, reopened.signal);
  try {
    const ready = await until(() => updates.find(state => state.complete && state.repositories.some(tree => tree.ready)));
    assert.deepEqual(ready.repositories.map(tree => tree.path), [a]);
    assert.ok(ready.diffVersion);
    assert.equal((await cold.resolve("w", id, root)).path, a);
    await assert.rejects(cold.resolve("w", createHash("sha256").update(b).digest("hex"), root), /outside/);
  } finally { reopened.abort(); await restoring; await cold.close(); }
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

test("an ordinary save, a clean gitlink edit and a healthy tick stay within their scopes", async () => fixture(async (root, a, b) => {
  const commit = async (path: string) => {
    await runGit(path, ["add", "."]);
    await runGit(path, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture"]);
  };
  await commit(b);
  await runGit(a, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", b, "child"]);
  await commit(a);
  await writeFile(join(b, "unrelated.txt"), "B-only change");
  let observer!: ObserveDirectoriesOptions;
  const reads: string[] = [];
  let discovers = 0;
  const states: ScanState[] = [];
  const controller = new AbortController();
  const service = new WorkspaceRepositories(new RepositoryScopes(), {
    discover: (...args) => { discovers++; return discoverRepositories(...args); },
    status: (path, options) => { reads.push(path); return readStatus(path, options); },
    observe: async options => { observer = options; return { setRoots: async () => {}, reconcile: async () => {}, close() {} }; },
  });
  const interest = { workspaceId: "w", root, revision: 0, exclusions: [], incremental: true };
  const done = service.observe(interest, async state => { states.push(state); }, controller.signal);
  const save = async (file: string) => {
    await writeFile(file, "modified\n");
    observer.onChange("filesystem", [{ root, path: file, event: "change" }]);
  };
  try {
    await until(() => states.find(state => state.complete));
    states.length = reads.length = 0;
    const beforeSave = discovers;
    await save(join(a, "file.txt"));
    await until(() => states.find(state => state.repositories.some(r => r.path === a && r.status?.changes.length)));
    const ordinary = { reads: reads.map(path => path.slice(root.length)), scans: discovers - beforeSave, sentOtherFiles: JSON.stringify(states).includes("unrelated.txt") };
    states.length = reads.length = 0;
    await save(join(a, "child", "file.txt"));
    await until(() => states.find(state => state.repositories.some(r => r.path === join(a, "child") && r.status?.changes.length)));
    // Both reads are scheduled from the same notification before either can publish.
    if (reads.includes(a)) await until(() => states.find(state => state.repositories.some(r => r.path === a && r.status?.changes.some(c => c.path === "child"))));
    const parentObserved = states.some(state => state.repositories.some(r => r.path === a && r.status?.changes.some(c => c.path === "child")));
    assert.ok((await readStatus(a)).changes.some(c => c.path === "child"));
    const beforeTick = discovers;
    const tickStart = states.length;
    reads.length = 0;
    observer.onChange("reconcile", []);
    if (discovers > beforeTick) await until(() => states.slice(tickStart).find(event => event.phase === "watching" && event.reason === "reconcile"));
    else await delay(250);
    assert.deepEqual({ ordinary, parentObserved, idleScans: discovers - beforeTick, idleReadAll: new Set(reads).size === 3 }, {
      ordinary: { reads: ["/a"], scans: 0, sentOtherFiles: false }, parentObserved: true, idleScans: 0, idleReadAll: false,
    });
    for (let tick = 1; tick < 9; tick++) {
      reads.length = 0;
      observer.onChange("reconcile", []);
      await delay(45);
      assert.ok(new Set(reads).size <= 1, "each healthy tick may probe at most one worktree");
      assert.equal(discovers, beforeTick);
    }
    states.length = 0;
    await writeFile(join(a, "child", "file.txt"), "original\n");
    observer.onChange("filesystem", [{ root, path: join(a, "child", "file.txt"), event: "change" }]);
    await until(() => states.find(event => event.repositories.some(tree => tree.path === a && tree.status && !tree.status.changes.some(change => change.path === "child"))));
  } finally { controller.abort(); await done; await service.close(); }
}));

test("a foreground worktree becomes usable while three unrelated background reads are stalled", async () => fixture(async (root, a, b) => {
  const c = join(root, "c"), d = join(root, "d");
  for (const path of [c, d]) { await mkdir(path); await runGit(path, ["init", "-q"]); }
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const blocked = new Set<string>();
  const reads: string[] = [];
  const service = new WorkspaceRepositories(new RepositoryScopes(), {
    discover: discoverRepositories, observe: async () => ({ setRoots: async () => {}, close() {}, reconcile: async () => {} }),
    status: async (path, options) => { reads.push(path); if ([a,b,c].includes(path)) { blocked.add(path); await gate; } return readStatus(path, options); },
  });
  const one = new AbortController(), two = new AbortController();
  const all = service.observe({ workspaceId: "w", root, exclusions: [], revision: 0 }, async () => {}, one.signal);
  const id = createHash("sha256").update(d).digest("hex"), snapshots: ScanState[] = [];
  let target: Promise<void> | undefined;
  try {
    await until(() => blocked.size === 3 ? true : undefined);
    target = service.observe({ workspaceId: "w", root, exclusions: [], revision: 0, discover: false, target: { id, path: d } }, async value => { snapshots.push(value); }, two.signal);
    await until(() => snapshots.find(value => value.repositories.some(tree => tree.ready && tree.id === id)));
    assert.equal((await service.resolve("w", id, root)).path, d);
    assert.equal(reads.filter(path => path === d).length, 1);
  } finally { release(); one.abort(); two.abort(); await Promise.all([all, target]); await service.close(); }
}));

test("a dropped directory event and a dropped tracked-file event converge on later healthy ticks", async () => fixture(async (root, a) => {
  let observer!: ObserveDirectoriesOptions;
  const states: ScanState[] = [];
  const scanned: Array<readonly string[] | undefined> = [];
  const service = new WorkspaceRepositories(new RepositoryScopes(), {
    status: readStatus,
    discover: (path, options) => { scanned.push(options?.subtrees); return discoverRepositories(path, options); },
    observe: async options => { observer = options; return { setRoots: async () => {}, close() {}, reconcile: async () => {} }; },
  });
  const controller = new AbortController();
  const done = service.observe({workspaceId:"w", root, exclusions:[], revision:0}, async state => { states.push(state); }, controller.signal);
  try {
    await until(() => states.find(state => state.complete));
    const latest = () => states.at(-1)!;
    const original = latest().repositories.find(tree => tree.path === a)!.status!.fingerprint;
    const child = join(a, "missed");
    await mkdir(child); await runGit(child, ["init", "-q"]);
    observer.onChange("reconcile", []);
    await until(() => latest().complete && latest().repositories.some(tree => tree.path === child && tree.ready) ? true : undefined);
    assert.equal(scanned.filter(scope => !scope).length, 1);
    await writeFile(join(a, "file.txt"), "silent write after discovery");
    const expected = (await readStatus(a, {references:false})).fingerprint;
    assert.notEqual(expected, original);
    for (let i = 0; i < 16 && latest().repositories.find(tree => tree.path === a)?.status?.fingerprint !== expected; i++) {
      observer.onChange("reconcile", []); await delay(60);
    }
    assert.equal(latest().repositories.find(tree => tree.path === a)?.status?.fingerprint, expected);
    assert.equal(scanned.filter(scope => !scope).length, 1);
  } finally { controller.abort(); await done; await service.close(); }
}));

test("linked worktree private index and HEAD stay local while shared refs reach both trees", async () => fixture(async (root, a) => {
  await runGit(a, ["add", "."]);
  await runGit(a, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture"]);
  const linked = join(root, "linked");
  await runGit(a, ["worktree", "add", "-q", "-b", "linked-test", linked]);
  let observer!: ObserveDirectoriesOptions;
  const reads: string[] = [], states: ScanState[] = [];
  const service = new WorkspaceRepositories(new RepositoryScopes(), {
    discover: discoverRepositories,
    status: (path, options) => { reads.push(path); return readStatus(path, options); },
    observe: async options => { observer = options; return { setRoots: async () => {}, close() {}, reconcile: async () => {} }; },
  });
  const controller = new AbortController();
  const done = service.observe({workspaceId:"w", root, exclusions:[], revision:0}, async state => {states.push(state);}, controller.signal);
  try {
    const verified = await until(() => states.find(state => state.complete));
    const tree = verified.repositories.find(item => item.path === linked)!;
    for (const path of [join(tree.gitDirectory, "index"), join(tree.gitDirectory, "HEAD"), join(tree.commonDirectory, "refs", "heads", "linked-test")]) {
      reads.length = 0;
      observer.onChange("filesystem", [{root, path, event:"change"}]);
      await until(() => reads.includes(linked) ? true : undefined);
      assert.deepEqual(new Set(reads), new Set(path.includes("/refs/heads/") ? [a, linked] : [linked]));
      await service.refresh("w", root, tree.id);
    }
  } finally { controller.abort(); await done; await service.close(); }
}));

test("Diff alone narrows watch roots and tracks only the selected comparison after SCM closes", async () => fixture(async (root, a, b) => {
  await runGit(a, ["add", "."]);
  await runGit(a, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "initial"]);
  await writeFile(join(a, "file.txt"), "first change\n");
  let observer!: ObserveDirectoriesOptions, roots: string[] = [];
  const service = new WorkspaceRepositories(new RepositoryScopes(), {
    status: readStatus, discover: discoverRepositories,
    observe: async options => { observer = options; return { async setRoots(value) { roots = value; }, async reconcile() {}, close() {} }; },
  });
  const interest = { workspaceId: "w", root, exclusions: [], revision: 0 };
  const scm = new AbortController(), diff = new AbortController();
  const frames: ScanState[] = [], details: ScanState[] = [];
  const all = service.observe(interest, async state => { frames.push(state); }, scm.signal);
  let target: Promise<void> | undefined;
  try {
    const ready = await until(() => frames.find(state => state.complete));
    const repo = ready.repositories.find(tree => tree.path === a)!;
    const other = ready.repositories.find(tree => tree.path === b)!;
    target = service.observe({ ...interest, discover: false, summary: true, target: { id: repo.id, path: a, file: "file.txt", group: "worktree" } }, async state => { details.push(state); }, diff.signal);
    const initial = await until(() => details.find(state => state.diffVersion));
    scm.abort(); await all;
    assert.ok(roots.includes(a) && !roots.includes(root) && !roots.includes(b));
    await assert.rejects(service.resolve("w", other.id, root), /scope/);
    const signal = (path: string) => observer.onChange("filesystem", [{ root, path, event: "change" }]);
    const before = details.length;
    await writeFile(join(a, "another.txt"), "unrelated"); signal(join(a, "another.txt"));
    const unrelated = await until(() => details.slice(before).find(state => state.repositories[0]?.changeCount === 2));
    assert.equal(unrelated.diffVersion, initial.diffVersion);
    assert.deepEqual(unrelated.repositories[0]?.status?.changes, []);
    await writeFile(join(a, "file.txt"), "changed again"); signal(join(a, "file.txt"));
    const edited = await until(() => details.find(state => state.diffVersion !== initial.diffVersion && state.diffVersion));
    await runGit(a, ["add", "file.txt"]); signal(join(a, ".git", "index"));
    await until(() => details.at(-1)?.diffVersion !== edited.diffVersion ? true : undefined);
    const previous = details.length, indexed = details.at(-1)!.diffVersion;
    await runGit(a, ["mv", "file.txt", "moved.txt"]); signal(join(a, ".git", "index"));
    const moved = await until(() => details.slice(previous).find(state => state.diffVersion !== indexed));
    assert.equal(moved.repositories[0]?.path, a);
  } finally { scm.abort(); diff.abort(); await Promise.all([all, target]); await service.close(); }
}));

test("coalesced dirty reads cannot publish obsolete results after a worktree is removed", async () => fixture(async (root, a) => {
  let observer!: ObserveDirectoriesOptions;
  let release: (() => void) | undefined;
  let wait = false, reads = 0;
  const service = new WorkspaceRepositories(new RepositoryScopes(), {
    discover: discoverRepositories,
    observe: async options => { observer = options; return { async setRoots() {}, async reconcile() {}, close() {} }; },
    status: async (path, options) => {
      const status = await readStatus(path, options);
      if (path === a) {
        reads++;
        if (wait) await new Promise<void>(resolve => { release = resolve; });
      }
      return status;
    },
  });
  const control = new AbortController(), frames: ScanState[] = [];
  const all = service.observe({ workspaceId: "w", root, exclusions: [], revision: 0 }, async state => { frames.push(state); }, control.signal);
  const change = () => observer.onChange("filesystem", [{ root, path: join(a, "file.txt"), event: "change" }]);
  try {
    const ready = await until(() => frames.find(state => state.complete));
    const id = ready.repositories.find(repo => repo.path === a)!.id;
    wait = true;
    await writeFile(join(a, "file.txt"), "one"); change();
    await until(() => release);
    await writeFile(join(a, "file.txt"), "two");
    for (let i = 0; i < 8; i++) change();
    await delay(30);
    wait = false; release!(); release = undefined;
    await until(() => reads === 3 ? true : undefined);
    await delay(50);
    assert.equal(reads, 3);
    wait = true;
    await writeFile(join(a, "file.txt"), "last"); change();
    await until(() => release);
    await rm(a, { recursive: true });
    const start = frames.length;
    observer.onChange("filesystem", [{ root, path: a, event: "rename" }]);
    await until(() => frames.slice(start).find(state => !state.repositories.some(tree => tree.id === id)));
    wait = false; release!();
    await until(() => frames.slice(start).find(state => state.phase === "watching" && !state.repositories.some(tree => tree.id === id)));
    await assert.rejects(service.resolve("w", id, root), /scope/);
  } finally { wait = false; (release as (() => void) | undefined)?.(); control.abort(); await all; await service.close(); }
}));
