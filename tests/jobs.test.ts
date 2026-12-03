import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setImmediate as immediate } from "node:timers/promises";
import { JobService } from "../server/jobs.ts";
import { jobSnapshotSchema, jobTicketSchema, jobWatch, type JobResult, type JobSnapshot } from "../shared/jobs.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const selection: JobResult = { type: "selection", applied: true };

test("reading a retained task cannot own or expose an authentication prompt", async () => {
  const service = new JobService();
  const controller = new AbortController();
  const work = deferred<JobResult>();
  const ticket = service.start(() => work.promise);
  const watch = service.watch(ticket, async () => {}, controller.signal);
  try {
    await immediate();
    service.setPrompt(ticket, { id: randomUUID(), kind: "password", message: "Interactive authentication", expiresAt: Date.now() + 1000 });
    assert.equal(service.read(ticket).authPrompt, null);
    assert.ok(service.get(ticket).authPrompt);
    controller.abort(); await watch;
    assert.equal(service.isObserved(ticket), false);
    assert.equal(service.read(ticket).authPrompt, null);
    assert.throws(() => service.read({ ...ticket, key: "x".repeat(43) }), /access is denied/);
    work.resolve(selection); await immediate();
    assert.equal(service.read(ticket).status, "succeeded");
    assert.equal(service.isObserved(ticket), false);
  } finally { controller.abort(); service.close(); }
});

test("start returns a capability immediately and a subscribed operation can run beyond thirty seconds", async (context) => {
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000 });
  const service = new JobService();
  try {
    let started = false;
    const ticket = service.start(async () => {
      started = true;
      await new Promise<void>((resolve) => setTimeout(resolve, 40_000));
      return selection;
    });
    assert.equal(started, false);
    jobTicketSchema.parse(ticket);
    assert.deepEqual(jobWatch.input.parse({ ticket: null }), { ticket: null });
    const events: JobSnapshot[] = [];
    const watch = service.watch(ticket, async (value) => { events.push(jobSnapshotSchema.parse(value)); }, new AbortController().signal);
    await immediate();
    assert.equal(started, true);
    assert.equal(events[0].status, "running");
    context.mock.timers.tick(31_000);
    await immediate();
    assert.equal(service.get(ticket).status, "running");
    context.mock.timers.tick(9_000);
    await watch;
    assert.equal(events.at(-1)!.status, "succeeded");
    assert.deepEqual(events.at(-1)!.result, selection);
    assert.ok(events.at(-1)!.finishedAt! - events[0].createdAt > 30_000);
    assert.ok(!JSON.stringify(events).includes(ticket.key));
  } finally { service.close(); }
});

test("disconnect releases only that observer and a new observer replays the retained result", async () => {
  const service = new JobService();
  try {
    const complete = deferred<JobResult>();
    let operationSignal: AbortSignal | undefined;
    const ticket = service.start(async (signal) => { operationSignal = signal; return complete.promise; });
    const firstController = new AbortController();
    const first: JobSnapshot[] = [];
    const disconnected = service.watch(ticket, async (snapshot) => { first.push(snapshot); }, firstController.signal);
    await immediate();
    assert.equal(first[0].status, "running");
    firstController.abort();
    await disconnected;
    assert.equal(operationSignal!.aborted, false);
    complete.resolve(selection);
    await immediate();
    assert.equal(first.length, 1);
    const replay: JobSnapshot[] = [];
    await service.watch(ticket, async (snapshot) => { replay.push(snapshot); }, new AbortController().signal);
    assert.equal(replay.length, 1);
    assert.equal(replay[0].status, "succeeded");
    assert.deepEqual(replay[0].result, selection);
  } finally { service.close(); }
});

test("wrong capabilities cannot read, cancel or watch a job and diagnostics expose no secret", async () => {
  const service = new JobService();
  try {
    let key = "";
    const ticket = service.start(async () => { throw new Error(`fatal: https://alice:password-secret@example.invalid/repo?token=query-secret\nAuthorization: Bearer header-secret\n${key}`); });
    key = ticket.key;
    const wrong = { ...ticket, key: "x".repeat(43) };
    const missing = { ...ticket, id: randomUUID() };
    const messages: string[] = [];
    for (const invalid of [wrong, missing, { ...ticket, key: "é".repeat(43) }]) {
      for (const action of [() => service.get(invalid), () => service.cancel(invalid)]) {
        assert.throws(action, (error: unknown) => { messages.push((error as Error).message); return /unavailable or access is denied/.test((error as Error).message); });
      }
      let pushes = 0;
      await assert.rejects(service.watch(invalid, async () => { pushes++; }, new AbortController().signal), /unavailable or access is denied/);
      assert.equal(pushes, 0);
    }
    assert.ok(messages.every((value) => value === messages[0]));
    await immediate();
    const result = service.get(ticket);
    assert.equal(result.status, "failed");
    const visible = JSON.stringify(result);
    for (const secret of [ticket.key, "alice", "password-secret", "query-secret", "header-secret"]) assert.ok(!visible.includes(secret), secret);
  } finally { service.close(); }
});

test("cancelling queued work prevents it from starting", async () => {
  const service = new JobService();
  try {
    let started = false;
    const ticket = service.start(async () => { started = true; return selection; });
    const cancelled = service.cancel(ticket);
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.cancelRequested, true);
    await immediate();
    assert.equal(started, false);
    const events: JobSnapshot[] = [];
    await service.watch(ticket, async (snapshot) => { events.push(snapshot); }, new AbortController().signal);
    assert.equal(events.length, 1);
    assert.equal(events[0].status, "cancelled");
    assert.match(events[0].error!, /does not roll/);
  } finally { service.close(); }
});

test("a running cancellation keeps applied results and becomes terminal only after work settles", async () => {
  const service = new JobService();
  try {
    const partial: JobResult = { type: "changes", results: [{ path: "already-staged", ok: true }, { path: "not-applied", ok: false, code: "ABORTED", error: "Cancelled" }], status: null };
    const completed = deferred<JobResult>();
    let operationSignal: AbortSignal | undefined;
    const ticket = service.start(async (signal) => { operationSignal = signal; return completed.promise; });
    await immediate();
    const requested = service.cancel(ticket);
    assert.equal(requested.status, "running");
    assert.equal(requested.cancelRequested, true);
    assert.equal(operationSignal!.aborted, true);
    assert.equal(service.get(ticket).status, "running");
    completed.resolve(partial);
    await immediate();
    const final = service.get(ticket);
    assert.equal(final.status, "cancelled");
    assert.deepEqual(final.result, partial);
    assert.match(final.error!, /inspect changes already applied/);
  } finally { service.close(); }
});

test("a rejected running operation is cancelled when its signal was aborted", async () => {
  const service = new JobService();
  try {
    const ticket = service.start(async (signal) => new Promise<JobResult>((_, reject) => signal.addEventListener("abort", () => reject(new Error("controlled aborted Git child")), { once: true })));
    const events: JobSnapshot[] = [];
    const watch = service.watch(ticket, async (snapshot) => { events.push(snapshot); }, new AbortController().signal);
    await immediate();
    service.cancel(ticket);
    await watch;
    assert.deepEqual(events.map((snapshot) => [snapshot.status, snapshot.cancelRequested]), [["running", false], ["running", true], ["cancelled", true]]);
    assert.match(events.at(-1)!.error!, /controlled aborted Git child/);
  } finally { service.close(); }
});

test("completed retention expires after ten minutes and capacity remains bounded", async (context) => {
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000 });
  const service = new JobService({ maxJobs: 2 });
  try {
    const first = service.start(async () => selection);
    service.start(async () => selection);
    await immediate();
    assert.throws(() => service.start(async () => selection), /Too many retained/);
    context.mock.timers.tick(599_999);
    assert.equal(service.get(first).status, "succeeded");
    context.mock.timers.tick(1);
    assert.throws(() => service.get(first), /unavailable or access is denied/);
    const newTicket = service.start(async () => selection);
    await immediate();
    assert.equal(service.get(newTicket).status, "succeeded");
  } finally { service.close(); }
});

test("close aborts active work, prevents pending starts and releases stalled subscribers", async () => {
  const service = new JobService();
  const delivery = deferred<void>();
  let activeSignal: AbortSignal | undefined;
  const active = service.start(async (signal) => {
    activeSignal = signal;
    return new Promise<JobResult>((_, reject) => signal.addEventListener("abort", () => reject(new Error("stopped")), { once: true }));
  });
  let pushes = 0;
  const watch = service.watch(active, async () => { pushes++; return delivery.promise; }, new AbortController().signal);
  await immediate();
  assert.equal(pushes, 1);
  let pendingStarted = false;
  const pending = service.start(async () => { pendingStarted = true; return selection; });
  service.close();
  await watch;
  await immediate();
  assert.equal(activeSignal!.aborted, true);
  assert.equal(pendingStarted, false);
  assert.throws(() => service.get(active), /unavailable or access is denied/);
  assert.throws(() => service.get(pending), /unavailable or access is denied/);
  assert.throws(() => service.start(async () => selection), /has stopped/);
  delivery.reject(new Error("late delivery rejection remains handled"));
  await immediate();
  service.close();
});

test("only diagnostic fields are redacted; Git filenames and branch data stay exact", async () => {
  const service = new JobService();
  try {
    const path = "token=literal-file\nname.txt";
    const ticket = service.start(async () => ({
      type: "changes",
      results: [{ path, ok: false, error: "https://alice:secret@example.invalid/?token=hidden" }],
      statusError: "Authorization: Bearer hidden-header",
      status: { branch: "password=branch-name", head: null, upstream: null, ahead: 0, behind: 0, operation: null, fingerprint: "fixture", changes: [{ path, indexStatus: "?", worktreeStatus: "?", kind: "untracked" }] },
    }));
    await immediate();
    const snapshot = jobSnapshotSchema.parse(service.get(ticket));
    assert.equal(snapshot.result!.type, "changes");
    if (snapshot.result!.type !== "changes") throw new Error("Wrong fixture result");
    assert.equal(snapshot.result!.results[0].path, path);
    assert.equal(snapshot.result!.status!.changes[0].path, path);
    assert.equal(snapshot.result!.status!.branch, "password=branch-name");
    assert.ok(!snapshot.result!.results[0].error!.includes("alice"));
    assert.ok(!snapshot.result!.statusError!.includes("hidden-header"));
    snapshot.result!.results[0].path = "consumer mutation";
    const retained = service.get(ticket).result;
    assert.ok(retained?.type === "changes" && retained.results[0].path === path);
  } finally { service.close(); }
});

test("a failed observer does not cancel work or break another observer", async () => {
  const service = new JobService();
  try {
    const completed = deferred<JobResult>();
    const ticket = service.start(async () => completed.promise);
    const failure = new Error("controlled observer failure");
    const failed = service.watch(ticket, async () => { throw failure; }, new AbortController().signal);
    const events: JobSnapshot[] = [];
    const healthy = service.watch(ticket, async (snapshot) => { events.push(snapshot); }, new AbortController().signal);
    await assert.rejects(failed, (error: unknown) => error === failure);
    assert.equal(service.get(ticket).status, "running");
    completed.resolve(selection);
    await healthy;
    assert.deepEqual(events.map((snapshot) => snapshot.status), ["running", "succeeded"]);
  } finally { service.close(); }
});

test("prompts require an active owner observer and disappear synchronously on disconnect", async () => {
  const service = new JobService();
  try {
    const completed = deferred<JobResult>();
    const ticket = service.start(async () => completed.promise);
    const counts: number[] = [];
    const stop = service.onObservers(ticket, count => counts.push(count));
    const prompt = { id: randomUUID(), kind: "password" as const, message: "Password for fixture", expiresAt: Date.now() + 1000 };
    assert.equal(service.isObserved(ticket), false);
    assert.throws(() => service.setPrompt(ticket, prompt), /active operation.*subscription/);
    const controller = new AbortController();
    const watch = service.watch(ticket, async () => {}, controller.signal);
    assert.equal(service.isObserved(ticket), true);
    service.setPrompt(ticket, prompt);
    assert.equal(service.get(ticket).authPrompt!.id, prompt.id);
    controller.abort();
    assert.equal(service.isObserved(ticket), false);
    assert.equal(service.get(ticket).authPrompt, null);
    await watch;
    assert.deepEqual(counts, [0, 1, 0]);
    stop();
    completed.resolve(selection);
    await immediate();
    assert.throws(() => service.setPrompt(ticket, prompt), /active operation/);
  } finally { service.close(); }
});

test("slow observers receive only the latest pending progress and the complete terminal result", async () => {
  const service = new JobService();
  try {
    const completed = deferred<JobResult>();
    const delivery = deferred<void>();
    const ticket = service.start(async () => completed.promise);
    const events: JobSnapshot[] = [];
    const watch = service.watch(ticket, async snapshot => { events.push(snapshot); if (events.length === 1) await delivery.promise; }, new AbortController().signal);
    await immediate();
    for (let index = 0; index < 1000; index++) service.setProgress(ticket, { phase: `step-${index}`, steps: [{ name: `step-${index}`, state: "running" }] });
    completed.resolve(selection);
    await immediate();
    delivery.resolve();
    await watch;
    assert.equal(events.length, 3);
    assert.equal(events[1].progress!.phase, "step-999");
    assert.equal(events[2].status, "succeeded");
    assert.equal(events[2].progress!.phase, "step-999");
    assert.deepEqual(events[2].result, selection);
  } finally { service.close(); }
});

test("dynamic answers and workflow diagnostic messages are scrubbed without altering Git data", async () => {
  const service = new JobService();
  try {
    const secret = "runtime-answer-fixture-9318";
    let ticket!: ReturnType<JobService["start"]>;
    ticket = service.start(async () => {
      service.addSecret(ticket, secret);
      service.setProgress(ticket, { phase: "git", steps: [{ name: "push", state: "failed", message: `helper echoed ${secret}` }] });
      return { type: "workflow", result: { state: "failed", action: "push", error: `remote echoed ${secret}`, statusError: "Authorization: Bearer hidden-value", steps: [{ name: "push", state: "failed", message: secret }], status: null } };
    });
    await immediate();
    const snapshot = jobSnapshotSchema.parse(service.get(ticket));
    assert.ok(!JSON.stringify(snapshot).includes(secret));
    assert.ok(!JSON.stringify(snapshot).includes("hidden-value"));
    assert.equal(snapshot.result?.type, "workflow");
    const conflict = service.start(async () => ({ type: "conflict", action: "resolved", results: [{ path: "token=literal-file", ok: false, error: "https://alice:password-secret@example.invalid" }], status: null }));
    await immediate();
    const result = service.get(conflict).result;
    assert.ok(result?.type === "conflict" && result.results?.[0].path === "token=literal-file");
    assert.ok(!JSON.stringify(result).includes("password-secret"));
  } finally { service.close(); }
});

test("preview lookup is scoped to the same worktree and expires with its retained job", async context => {
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const service = new JobService({ retentionMs: 50 });
  try {
    const origin = { workspaceId: "workspace", repositoryId: "worktree", previewId: randomUUID() };
    const ticket = service.start(async () => selection);
    service.bindPreview(ticket, origin);
    assert.deepEqual(service.find(origin), ticket);
    for (const key of ["workspaceId", "repositoryId", "previewId"]) assert.equal(service.find({ ...origin, [key]: randomUUID() }), null);
    await immediate();
    context.mock.timers.tick(50);
    assert.equal(service.find(origin), null);
    assert.throws(() => service.read(ticket), /unavailable/);
  } finally { service.close(); }
});
