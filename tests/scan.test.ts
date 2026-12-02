import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { runGit } from "../server/git-process.ts";
import { watchWorkspace } from "../server/scan.ts";
import { scanStateSchema, type ScanState } from "../shared/discovery.ts";

const executeFile = promisify(execFile);
const delay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

async function temporary<T>(work: (directory: string) => Promise<T>): Promise<T> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "paseo-gittree-scan-")));
  try { return await work(directory); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

async function identity(directory: string) {
  await runGit(directory, ["config", "user.name", "GitTree Test"]);
  await runGit(directory, ["config", "user.email", "gittree@example.invalid"]);
  await runGit(directory, ["config", "commit.gpgsign", "false"]);
}

async function repository(directory: string, branch = "main") {
  await mkdir(directory, { recursive: true });
  await runGit(directory, ["init", "--quiet", `--initial-branch=${branch}`]);
  await identity(directory);
  await writeFile(join(directory, "file.txt"), "initial\n");
  await runGit(directory, ["add", "--", "file.txt"], { write: true });
  await runGit(directory, ["commit", "--quiet", "--message", "Initial"], { write: true });
}

function subscribe(root: string, exclusions: string[] = [], onPush?: (state: ScanState) => Promise<void>) {
  const controller = new AbortController();
  const states: ScanState[] = [];
  let failure: unknown;
  const done = watchWorkspace(root, exclusions, async (value) => {
    // Each snapshot crosses the actual shared wire schema, so server/schema
    // drift is a failing integration test rather than a client-only surprise.
    const state = scanStateSchema.parse(value);
    assert.equal(state.sequence, states.length + 1);
    states.push(state);
    await onPush?.(state);
  }, controller.signal).catch((error: unknown) => { failure = error; });
  return {
    states,
    controller,
    async waitFor(predicate: (state: ScanState) => boolean, afterSequence = 0): Promise<ScanState> {
      const deadline = Date.now() + 6_000;
      for (;;) {
        if (failure) throw failure;
        const found = states.find((state) => state.sequence > afterSequence && predicate(state));
        if (found) return found;
        assert.ok(Date.now() < deadline, `No matching scan snapshot: ${JSON.stringify(states.map((state) => ({ phase: state.phase, complete: state.complete, reason: state.reason, repositories: state.repositories.length, issues: state.issues })))}`);
        await delay(15);
      }
    },
    async stop() {
      controller.abort();
      await done;
      if (failure) throw failure;
    },
  };
}

test("progressively discovers multiple repositories and publishes their independent status through the shared schema", async () => temporary(async (directory) => {
  const root = join(directory, "workspace");
  const first = join(root, "first");
  const second = join(root, ".hidden", "deep", "second");
  const third = join(root, "third");
  await repository(first);
  await repository(second, "feature");
  await repository(third);
  await writeFile(join(first, "file.txt"), "first repository edit\n");
  await writeFile(join(second, "untracked.txt"), "second repository file\n");
  let firstDelivery = true;
  const subscription = subscribe(root, [], async () => {
    // Real delivery backpressure makes intermediate results observable without
    // mocking discovery, Git, filesystem watchers, or the final status reads.
    if (firstDelivery) { firstDelivery = false; await delay(120); }
  });
  try {
    const final = await subscription.waitFor((state) => state.phase === "watching" && state.complete && state.repositories.length === 3);
    assert.equal(final.root, root);
    assert.equal(final.reason, "opened-or-reconnected");
    assert.deepEqual(final.issues, []);
    assert.ok(subscription.states.some((state) => state.phase === "scanning" && state.repositories.length > 0 && state.repositories.length < 3));
    assert.ok(subscription.states.filter((state) => state.phase === "scanning").every((state) => !state.complete));
    const byPath = new Map(final.repositories.map((repo) => [repo.path, repo]));
    assert.equal(byPath.get(first)!.status!.changes[0].path, "file.txt");
    assert.equal(byPath.get(second)!.status!.branch, "feature");
    assert.equal(byPath.get(second)!.status!.changes[0].kind, "untracked");
    assert.deepEqual(byPath.get(third)!.status!.changes, []);
    assert.ok(final.repositories.every((repo) => repo.status !== null && repo.statusError === null));
  } finally { await subscription.stop(); }
}));

test("filesystem events reconcile repository addition, external edits and removal; abort stops delivery and reconnect rescans", async () => temporary(async (directory) => {
  const root = join(directory, "workspace");
  const first = join(root, "first");
  const added = join(root, "hidden", "deep", "added");
  const afterDisconnect = join(root, "after-disconnect");
  await repository(first);
  const subscription = subscribe(root);
  try {
    const initial = await subscription.waitFor((state) => state.phase === "watching" && state.complete && state.repositories.length === 1);
    await repository(added, "added-branch");
    const withAdded = await subscription.waitFor((state) => state.phase === "watching" && state.complete && state.repositories.some((repo) => repo.path === added), initial.sequence);
    assert.equal(withAdded.reason, "filesystem");
    assert.equal(withAdded.repositories.find((repo) => repo.path === added)!.status!.branch, "added-branch");
    await executeFile(process.execPath, ["-e", "require('node:fs').writeFileSync(process.argv[1], 'external write\\n')", join(first, "file.txt")]);
    const changed = await subscription.waitFor((state) => state.phase === "watching" && state.repositories.find((repo) => repo.path === first)?.status?.changes.some((change) => change.path === "file.txt") === true, withAdded.sequence);
    assert.equal(changed.reason, "filesystem");
    await rm(added, { recursive: true });
    const removed = await subscription.waitFor((state) => state.phase === "watching" && state.complete && !state.repositories.some((repo) => repo.path === added), changed.sequence);
    assert.equal(removed.repositories.length, 1);
    await subscription.stop();
    const count = subscription.states.length;
    await repository(afterDisconnect, "new-after-reconnect");
    await delay(160);
    assert.equal(subscription.states.length, count);
    const reconnected = subscribe(root);
    try {
      const fresh = await reconnected.waitFor((state) => state.phase === "watching" && state.complete && state.repositories.some((repo) => repo.path === afterDisconnect));
      assert.equal(fresh.reason, "opened-or-reconnected");
      assert.equal(fresh.repositories.find((repo) => repo.path === afterDisconnect)!.status!.branch, "new-after-reconnect");
      assert.ok(fresh.repositories.find((repo) => repo.path === first)!.status!.changes.some((change) => change.path === "file.txt"));
    } finally { await reconnected.stop(); }
  } finally { await subscription.stop(); }
}));

test("explicit exclusions remain visible and missing roots recover on a fresh subscription", async () => temporary(async (directory) => {
  const root = join(directory, "workspace");
  const visible = join(root, "visible");
  const excluded = join(root, "excluded");
  await repository(visible);
  await repository(excluded);
  const limited = subscribe(root, ["excluded"]);
  try {
    const final = await limited.waitFor((state) => state.phase === "watching" && state.complete);
    assert.deepEqual(final.repositories.map((repo) => repo.path), [visible]);
    assert.ok(final.issues.some((issue) => issue.kind === "excluded" && issue.path === excluded));
  } finally { await limited.stop(); }
  const missing = join(directory, "later-workspace");
  const unavailable = subscribe(missing);
  try {
    const final = await unavailable.waitFor((state) => state.phase === "watching");
    assert.equal(final.complete, false);
    assert.equal(final.repositories.length, 0);
    assert.ok(final.issues.some((issue) => issue.kind === "unreadable"));
    assert.ok(final.issues.some((issue) => issue.kind === "watcher"));
  } finally { await unavailable.stop(); }
  await repository(missing);
  const recovered = subscribe(missing);
  try {
    const final = await recovered.waitFor((state) => state.phase === "watching" && state.complete);
    assert.equal(final.repositories.length, 1);
    assert.deepEqual(final.issues, []);
  } finally { await recovered.stop(); }
}));

test("status errors preserve the discovered repository, mark the snapshot incomplete and recover after repair", async () => temporary(async (directory) => {
  await repository(directory);
  const index = join(directory, ".git", "index");
  await writeFile(index, "controlled corrupt index");
  const subscription = subscribe(directory);
  try {
    const failed = await subscription.waitFor((state) => state.phase === "watching" && state.repositories.length === 1);
    assert.equal(failed.complete, false);
    assert.equal(failed.repositories[0].status, null);
    assert.match(failed.repositories[0].statusError!, /index/);
    await unlink(index);
    const recovered = await subscription.waitFor((state) => state.phase === "watching" && state.complete, failed.sequence);
    assert.equal(recovered.repositories[0].statusError, null);
    assert.ok(recovered.repositories[0].status !== null);
  } finally { await subscription.stop(); }
}));

test("a recovered watcher clears its warning within the same subscription", async (context) => temporary(async (directory) => {
  // Advance only the periodic reconciliation clock; Git and filesystem watches
  // stay real, and no test waits fifteen wall-clock seconds for recovery.
  context.mock.timers.enable({ apis: ["setInterval"] });
  const missing = join(directory, "recover-in-place");
  const subscription = subscribe(missing);
  try {
    const unavailable = await subscription.waitFor((state) => state.phase === "watching" && state.issues.some((issue) => issue.kind === "watcher"));
    assert.equal(unavailable.complete, false);
    await repository(missing);
    context.mock.timers.tick(15_000);
    const recovered = await subscription.waitFor((state) => state.phase === "watching" && state.complete && state.repositories.length === 1, unavailable.sequence);
    assert.ok(!recovered.issues.some((issue) => issue.kind === "watcher"));
    assert.deepEqual(recovered.issues, []);
  } finally { await subscription.stop(); }
}));

test("watch reconciliation never fetches a configured remote or updates locally-known remote refs", async () => temporary(async (directory) => {
  const producer = join(directory, "producer");
  const remote = join(directory, "remote.git");
  const workspace = join(directory, "workspace");
  await repository(producer);
  await runGit(directory, ["init", "--bare", "--quiet", "--initial-branch=main", remote]);
  await runGit(producer, ["remote", "add", "origin", remote]);
  await runGit(producer, ["push", "--quiet", "--set-upstream", "origin", "main"], { write: true });
  await runGit(directory, ["clone", "--quiet", remote, workspace]);
  const oldRef = (await runGit(workspace, ["rev-parse", "refs/remotes/origin/main"])).stdout.toString();
  const fetchHead = join(workspace, ".git", "FETCH_HEAD");
  const beforeFetchHead = await readFile(fetchHead).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  await writeFile(join(producer, "file.txt"), "new remote commit\n");
  await runGit(producer, ["add", "--", "file.txt"], { write: true });
  await runGit(producer, ["commit", "--quiet", "--message", "Remote advance"], { write: true });
  await runGit(producer, ["push", "--quiet"], { write: true });
  const subscription = subscribe(workspace);
  try {
    const initial = await subscription.waitFor((state) => state.phase === "watching" && state.complete);
    assert.equal(initial.repositories[0].status!.behind, 0);
    await writeFile(join(workspace, "local-untracked"), "local event\n");
    const refreshed = await subscription.waitFor((state) => state.phase === "watching" && state.repositories[0]?.status?.changes.some((change) => change.path === "local-untracked") === true, initial.sequence);
    assert.equal(refreshed.repositories[0].status!.behind, 0);
    assert.equal((await runGit(workspace, ["rev-parse", "refs/remotes/origin/main"])).stdout.toString(), oldRef);
    const afterFetchHead = await readFile(fetchHead).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    assert.deepEqual(afterFetchHead, beforeFetchHead);
  } finally { await subscription.stop(); }
}));

test("abort during progress and a failed event consumer release the subscription without extra snapshots", async () => temporary(async (directory) => {
  await repository(directory);
  const controller = new AbortController();
  const states: ScanState[] = [];
  await watchWorkspace(directory, [], async (value) => {
    states.push(scanStateSchema.parse(value));
    controller.abort();
  }, controller.signal);
  assert.equal(states.length, 1);
  assert.equal(states[0].phase, "scanning");
  let attempted = 0;
  const failure = new Error("controlled event delivery failure");
  await assert.rejects(watchWorkspace(directory, [], async () => {
    attempted++;
    throw failure;
  }, new AbortController().signal), (error: unknown) => error === failure);
  await writeFile(join(directory, "after-release"), "must not emit\n");
  await delay(160);
  assert.equal(attempted, 1);
  assert.equal(states.length, 1);
}));
