import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import type { WatchEventType } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { observeDirectories, type DirectoryWatch, type RefreshReason, type WatchFactory, type WatchWarning } from "../server/refresh.ts";

const runFile = promisify(execFile);
const delay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

async function temporary<T>(work: (directory: string) => Promise<T>): Promise<T> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "paseo-gittree-refresh-")));
  try { return await work(directory); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

async function eventually(condition: () => boolean, message: string) {
  const deadline = Date.now() + 5_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, message);
    await delay(10);
  }
}

class FakeWatch extends EventEmitter implements DirectoryWatch {
  closed = 0;
  constructor(readonly changed: (event: WatchEventType, filename: string | Buffer | null) => void) { super(); }
  close() { this.closed += 1; }
}

function controlledWatches() {
  const opened: Array<{ path: string; handle: FakeWatch }> = [];
  const factory: WatchFactory = (path, settings, listener) => {
    assert.deepEqual(settings, { recursive: true, persistent: false });
    const handle = new FakeWatch(listener);
    opened.push({ path, handle });
    return handle;
  };
  return { factory, opened };
}

test("real recursive filesystem watching notices nested creation, external writes and deletion", async () => temporary(async (directory) => {
  const changes: RefreshReason[] = [];
  const warnings: WatchWarning[] = [];
  const service = await observeDirectories({ roots: [directory], debounceMs: 10, onChange: (reason) => changes.push(reason), onWarning: (warning) => warnings.push(warning) });
  try {
    const nested = join(directory, "hidden", "deep");
    const file = join(nested, "external.txt");
    await mkdir(nested, { recursive: true });
    await eventually(() => changes.includes("filesystem"), "Creation was not observed");
    const beforeWrite = changes.length;
    await runFile(process.execPath, ["-e", "require('node:fs').writeFileSync(process.argv[1], 'external write\\n')", file]);
    await eventually(() => changes.length > beforeWrite, "External process write was not observed");
    const beforeDelete = changes.length;
    await rm(join(directory, "hidden"), { recursive: true });
    await eventually(() => changes.length > beforeDelete, "Deletion was not observed");
    assert.deepEqual(warnings, []);
  } finally { service.close(); }
}));

test("canonical root aliases share one handle and root updates release retired watches", async () => temporary(async (directory) => {
  const first = join(directory, "first");
  const second = join(directory, "second");
  const alias = join(directory, "alias");
  await mkdir(first);
  await mkdir(second);
  await symlink(first, alias, "dir");
  const controlled = controlledWatches();
  const changes: RefreshReason[] = [];
  const service = await observeDirectories({ roots: [first, alias, first], watchFactory: controlled.factory, onChange: (reason) => changes.push(reason), onWarning: (warning) => assert.fail(warning.message) });
  try {
    assert.equal(controlled.opened.length, 1);
    assert.equal(controlled.opened[0].path, first);
    await service.setRoots([alias]);
    assert.equal(controlled.opened.length, 1);
    assert.equal(controlled.opened[0].handle.closed, 0);
    await service.setRoots([second]);
    assert.equal(controlled.opened.length, 2);
    assert.equal(controlled.opened[0].handle.closed, 1);
    assert.equal(controlled.opened[0].handle.listenerCount("error"), 0);
    // Even a callback already queued by a retired watcher no longer invalidates state.
    controlled.opened[0].handle.changed("change", "stale.txt");
    await service.setRoots([]);
    assert.equal(controlled.opened[1].handle.closed, 1);
    assert.deepEqual(changes, []);
  } finally { service.close(); }
  service.close();
  assert.ok(controlled.opened.every(({ handle }) => handle.closed === 1));
}));

test("injected watcher failures are visible, trigger reconciliation and can recover", async (context) => temporary(async (directory) => {
  // These controlled EventEmitters test error handling, not physical-device coverage.
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const controlled = controlledWatches();
  const changes: RefreshReason[] = [];
  const warnings: WatchWarning[] = [];
  let unavailable = true;
  const service = await observeDirectories({
    roots: [directory], debounceMs: 10, watchFactory: (...args) => {
      if (unavailable) throw new Error("ENOSPC controlled watcher limit");
      return controlled.factory(...args);
    }, onChange: (reason) => changes.push(reason), onWarning: (warning) => warnings.push(warning),
  });
  try {
    context.mock.timers.tick(10);
    assert.deepEqual(changes, ["watch-error"]);
    assert.match(warnings[0].message, /watching is unavailable.*ENOSPC/);
    assert.equal(warnings[0].path, directory);
    unavailable = false;
    await service.reconcile();
    context.mock.timers.tick(10);
    assert.equal(changes.at(-1), "reconcile");
    assert.equal(controlled.opened.length, 1);
    controlled.opened[0].handle.emit("error", new Error("controlled connection lost"));
    await service.reconcile();
    context.mock.timers.tick(10);
    assert.equal(changes.at(-1), "watch-error");
    assert.equal(controlled.opened[0].handle.closed, 1);
    assert.equal(controlled.opened.length, 2);
    assert.match(warnings.at(-1)!.message, /connection lost/);
  } finally { service.close(); }
  assert.ok(controlled.opened.every(({ handle }) => handle.closed === 1));
}));

test("unknown rename paths warn and reconcile without dropping index, HEAD or refs events", async (context) => temporary(async (directory) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const controlled = controlledWatches();
  const changes: RefreshReason[] = [];
  const warnings: WatchWarning[] = [];
  const service = await observeDirectories({ roots: [directory], watchFactory: controlled.factory, debounceMs: 10, onChange: (reason) => changes.push(reason), onWarning: (warning) => warnings.push(warning) });
  try {
    const handle = controlled.opened[0].handle;
    for (const filename of [".git/index", ".git/HEAD", ".git/refs/heads/main", "nested/.git", "new-repo"]) {
      handle.changed("rename", filename);
      context.mock.timers.tick(10);
      assert.equal(changes.at(-1), "filesystem");
    }
    assert.equal(changes.length, 5);
    handle.changed("rename", null);
    await service.reconcile();
    context.mock.timers.tick(10);
    assert.equal(changes.at(-1), "watch-error");
    assert.match(warnings[0].message, /omitted its path/);
    assert.equal(controlled.opened.length, 1);
  } finally { service.close(); }
}));

test("bounded debounce refreshes during a continuous write storm", async (context) => temporary(async (directory) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const controlled = controlledWatches();
  const changes: RefreshReason[] = [];
  const service = await observeDirectories({ roots: [directory], watchFactory: controlled.factory, debounceMs: 20, maxWaitMs: 60, onChange: (reason) => changes.push(reason), onWarning: (warning) => assert.fail(warning.message) });
  try {
    for (let tick = 0; tick < 12; tick++) {
      controlled.opened[0].handle.changed("change", "busy.txt");
      context.mock.timers.tick(10);
    }
    assert.deepEqual(changes, ["filesystem", "filesystem"]);
    controlled.opened[0].handle.changed("change", "last.txt");
    context.mock.timers.tick(19);
    assert.equal(changes.length, 2);
    context.mock.timers.tick(1);
    assert.equal(changes.length, 3);
  } finally { service.close(); }
}));

test("manual and periodic reconciliation recover a missing root without filesystem events", async () => temporary(async (directory) => {
  const missing = join(directory, "later");
  const controlled = controlledWatches();
  const changes: RefreshReason[] = [];
  const warnings: WatchWarning[] = [];
  const service = await observeDirectories({ roots: [missing], watchFactory: controlled.factory, debounceMs: 5, reconcileMs: 25, onChange: (reason) => changes.push(reason), onWarning: (warning) => warnings.push(warning) });
  try {
    assert.equal(controlled.opened.length, 0);
    assert.match(warnings[0].message, /watching is limited/);
    await mkdir(missing);
    await eventually(() => controlled.opened.length === 1 && changes.includes("reconcile"), "Periodic reconciliation did not recover the root");
    const beforeManual = changes.length;
    await service.reconcile();
    await eventually(() => changes.length > beforeManual, "Manual reconciliation did not invalidate local state");
    assert.equal(controlled.opened.length, 1);
    await rm(missing, { recursive: true });
    await service.reconcile();
    assert.equal(controlled.opened[0].handle.closed, 1);
  } finally { service.close(); }
}));

test("abort and close release handles and all pending notifications", async (context) => temporary(async (directory) => {
  context.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const controlled = controlledWatches();
  const changes: RefreshReason[] = [];
  const controller = new AbortController();
  const service = await observeDirectories({ roots: [directory], watchFactory: controlled.factory, signal: controller.signal, debounceMs: 10, reconcileMs: 20, onChange: (reason) => changes.push(reason), onWarning: (warning) => assert.fail(warning.message) });
  controlled.opened[0].handle.changed("change", "pending.txt");
  controller.abort();
  context.mock.timers.tick(60_000);
  await service.reconcile();
  await service.setRoots([directory]);
  controlled.opened[0].handle.changed("change", "already-queued.txt");
  context.mock.timers.tick(60_000);
  assert.deepEqual(changes, []);
  assert.equal(controlled.opened.length, 1);
  assert.equal(controlled.opened[0].handle.closed, 1);
  assert.equal(controlled.opened[0].handle.listenerCount("error"), 0);
  service.close();
  const aborted = await observeDirectories({ roots: [directory], watchFactory: controlled.factory, signal: controller.signal, onChange: assert.fail, onWarning: (warning) => assert.fail(warning.message) });
  aborted.close();
  assert.equal(controlled.opened.length, 1);
}));

test("concurrent root updates and abort during initialization cannot install stale handles", async () => temporary(async (directory) => {
  const first = join(directory, "first");
  const second = join(directory, "second");
  await mkdir(first);
  await mkdir(second);
  const controlled = controlledWatches();
  const service = await observeDirectories({ roots: [], watchFactory: controlled.factory, onChange: () => {}, onWarning: (warning) => assert.fail(warning.message) });
  try {
    const superseded = service.setRoots([first]);
    const latest = service.setRoots([second]);
    await Promise.all([superseded, latest]);
    assert.deepEqual(controlled.opened.map(({ path }) => path), [second]);
    const pending = service.setRoots([first]);
    service.close();
    await pending;
    assert.equal(controlled.opened.length, 1);
    assert.equal(controlled.opened[0].handle.closed, 1);
  } finally { service.close(); }

  const controller = new AbortController();
  const initializing = observeDirectories({ roots: [first], signal: controller.signal, watchFactory: controlled.factory, onChange: assert.fail, onWarning: (warning) => assert.fail(warning.message) });
  controller.abort();
  (await initializing).close();
  assert.equal(controlled.opened.length, 1);
}));

test("recovery clears only prior warnings once, preserves alias paths and stops after close", async () => temporary(async (directory) => {
  const target = join(directory, "target");
  const alias = join(directory, "alias");
  await mkdir(target);
  const controlled = controlledWatches();
  const warnings: WatchWarning[] = [];
  const recoveries: string[] = [];
  let unavailable = false;
  const service = await observeDirectories({
    roots: [target, alias],
    watchFactory: (...args) => {
      if (unavailable) throw new Error("controlled watcher unavailable");
      return controlled.factory(...args);
    },
    onChange: () => {},
    onWarning: (warning) => warnings.push(warning),
    onRecovery: (path) => recoveries.push(path),
  });
  try {
    assert.deepEqual(warnings.map(({ path }) => path), [alias]);
    assert.deepEqual(recoveries, []); // A healthy root has never warned.
    await symlink(target, alias, "dir");
    await service.reconcile();
    await service.reconcile();
    assert.deepEqual(recoveries, [alias]); // Alias recovers to an existing canonical watch.
    assert.equal(controlled.opened.length, 1);

    unavailable = true;
    controlled.opened[0].handle.emit("error", new Error("controlled failure"));
    await service.reconcile();
    assert.equal(warnings.at(-1)!.path, target);
    unavailable = false;
    await service.reconcile();
    await service.reconcile();
    assert.deepEqual(recoveries, [alias, target]); // Retry clears the canonical warning once.

    unavailable = true;
    controlled.opened.at(-1)!.handle.emit("error", new Error("another controlled failure"));
    await service.reconcile();
    await service.setRoots([]);
    await service.setRoots([]);
    assert.deepEqual(recoveries, [alias, target, target]); // An excluded root clears its warning.

    await service.setRoots([alias]);
    assert.equal(warnings.at(-1)!.path, target);
    const beforeClose = recoveries.length;
    service.close();
    unavailable = false;
    await service.reconcile();
    await service.setRoots([]);
    assert.equal(recoveries.length, beforeClose);
  } finally { service.close(); }
}));

test("invalid roots are reported and invalid timer settings are rejected", async () => temporary(async (directory) => {
  const warnings: WatchWarning[] = [];
  const controlled = controlledWatches();
  const service = await observeDirectories({ roots: ["relative"], watchFactory: controlled.factory, onChange: () => {}, onWarning: (warning) => warnings.push(warning) });
  service.close();
  assert.equal(controlled.opened.length, 0);
  assert.match(warnings[0].message, /absolute directory/);
  for (const settings of [{ debounceMs: 0 }, { reconcileMs: -1 }, { debounceMs: 20, maxWaitMs: 10 }, { reconcileMs: Number.POSITIVE_INFINITY }]) {
    await assert.rejects(observeDirectories({ roots: [directory], onChange: () => {}, onWarning: () => {}, ...settings }));
  }
}));

test("a persistently exhausted native watch backs off per root and releases retries on close", async context => temporary(async directory => {
  context.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1000 });
  let attempts = 0, exhausted = true;
  const watches = controlledWatches();
  const service = await observeDirectories({
    roots: [directory], onChange() {}, onWarning() {},
    watchFactory: (...args) => {
      attempts++;
      if (exhausted) throw new Error("EMFILE simulated native file descriptor limit");
      return watches.factory(...args);
    },
  });
  try {
    for (let i = 0; i < 20; i++) await service.setRoots([directory]);
    assert.equal(attempts, 1);
    context.mock.timers.tick(1000);
    await service.setRoots([directory]);
    assert.equal(attempts, 2);
    context.mock.timers.tick(1999);
    await service.setRoots([directory]);
    assert.equal(attempts, 2);
    exhausted = false;
    context.mock.timers.tick(1);
    await service.setRoots([directory]);
    assert.equal(attempts, 3);
    assert.equal(watches.opened.length, 1);
  } finally { service.close(); }
  context.mock.timers.tick(120000);
  await service.setRoots([directory]);
  assert.equal(attempts, 3);
  assert.equal(watches.opened[0].handle.closed, 1);
}));
