import assert from "node:assert/strict";
import test from "node:test";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { JobSnapshot, JobTicket } from "../shared/jobs.ts";
import { TrackedOperation } from "../client/tracked-operation.ts";
import { createWorkspaceSessions, WorkspaceSession } from "../client/workspace-session.ts";

test("workspace logs isolate hosts, replace scanning status, cap history and suppress cleared active records", () => {
  const workspace = createWorkspaceSessions();
  const log = workspace("host", "workspace");
  for (let i = 0; i < 5; i++) log.record({ id: "scan", source: "scan", title: String(i), level: "info" });
  assert.equal(log.snapshot().records.length, 1);
  const running = log.record({ source: "stage", repository: "/repo", title: "stage", level: "running" });
  log.clear();
  log.record({ id: running, source: "stage", title: "done", level: "succeeded" });
  assert.equal(log.snapshot().records.length, 0);
  for (let i = 0; i < 105; i++) log.record({ source: "diff", title: String(i), level: "info" });
  assert.equal(log.snapshot().records.length, 100);
  assert.equal(log.snapshot().records[0].title, "5");
  assert.equal(workspace("other-host", "workspace").snapshot().records.length, 0);
  assert.equal(workspace("host", "other-workspace").snapshot().records.length, 0);
});

test("partial results and status failures update the original task record and clearing keeps it hidden", () => {
  const session = new WorkspaceSession();
  const id = session.record({ source: "Stage", repository: "/repo", title: "Stage", level: "running" });
  const snapshot: JobSnapshot = {
    id: "f7805217-8141-40a3-80d2-692717c83cc9", status: "succeeded", authPrompt: null, cancelRequested: false, createdAt: 1, updatedAt: 2,
    result: { type: "changes", status: null, statusError: "Could not re-read repository", results: [{ path: "one", ok: true }, { path: "two", ok: false, error: "External change" }] },
  };
  session.job(id, "Stage", "/repo", snapshot);
  assert.equal(session.snapshot().records.length, 1);
  assert.equal(session.snapshot().records[0].level, "error");
  assert.ok(session.snapshot().expanded);
  assert.deepEqual(session.snapshot().records[0].details, ["✓ one", "✗ two: External change", "Could not re-read repository"]);
  session.clear();
  session.job(id, "Stage", "/repo", snapshot, "Connection lost");
  assert.equal(session.snapshot().records.length, 0);
});

test("an operation retains a late start ticket after unmount, reattaches without replay and does not log auth capabilities", async () => {
  const session = new WorkspaceSession();
  const ticket: JobTicket = { id: "f7805217-8141-40a3-80d2-692717c83cc9", key: "a".repeat(43) };
  let finishStart!: (ticket: JobTicket) => void;
  let receive: ((value: JobSnapshot) => void) | null = null;
  let starts = 0, releases = 0, watches = 0;
  const transport: Pick<PluginClientContext, "rpc" | "subscribe"> = {
    rpc: async (contract) => contract.output.parse({}),
    subscribe(contract, input, listener) {
      contract.input.parse(input); watches++;
      receive = value => listener(contract.event.parse(value));
      const release = async () => { releases++; receive = null; };
      return Object.assign(() => { void release(); }, { ready: Promise.resolve(), release });
    },
  };
  const operation = new TrackedOperation(transport, session, "Commit & Push", "/repo");
  const detach = operation.subscribe(() => {});
  const result = operation.run(() => { starts++; return new Promise<JobTicket>(resolve => { finishStart = resolve; }); });
  assert.equal(operation.snapshot().busy, true);
  detach(); finishStart(ticket); await Promise.resolve();
  assert.equal(watches, 0);
  const detachAgain = operation.subscribe(() => {});
  assert.equal(watches, 1);
  const deliver = (value: JobSnapshot) => { assert.ok(receive); receive(value); };
  deliver({ id: ticket.id, status: "running", cancelRequested: false, authPrompt: { id: "bdf461d4-4f38-418c-97cf-3f81aa04dd9e", kind: "password", message: "PRIVATE_PROMPT", expiresAt: Date.now() + 1000 }, createdAt: 1, updatedAt: 2 });
  assert.equal(operation.snapshot().snapshot?.authPrompt?.kind, "password");
  detachAgain();
  assert.equal(operation.snapshot().snapshot?.authPrompt, null);
  const finalDetach = operation.subscribe(() => {});
  session.clear();
  deliver({ id: ticket.id, status: "succeeded", cancelRequested: false, authPrompt: null, createdAt: 1, updatedAt: 3 });
  assert.equal((await result).status, "succeeded");
  assert.equal(starts, 1);
  assert.equal(session.snapshot().records.length, 0);
  assert.ok(releases >= 2);
  assert.ok(!JSON.stringify(session.snapshot()).includes(ticket.key));
  assert.ok(!JSON.stringify(session.snapshot()).includes("PRIVATE_PROMPT"));
  finalDetach(); operation.dispose();
});

test("a closed view can read a completed result without holding an authentication observer", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const session = new WorkspaceSession();
  const ticket: JobTicket = { id: "99e01d57-e837-4aa8-a015-934d1439a7f4", key: "b".repeat(43) };
  let watches = 0, reads = 0;
  const transport: Pick<PluginClientContext, "rpc" | "subscribe"> = {
    rpc: async contract => { assert.equal(contract.name, "jobs.read"); reads++; return contract.output.parse({ id: ticket.id, status: "succeeded", authPrompt: null, cancelRequested: false, createdAt: 1, updatedAt: 2 }); },
    subscribe() { watches++; throw new Error("No interactive view remains"); },
  };
  const operation = new TrackedOperation(transport, session, "Stage", "/repo");
  const result = operation.run(async () => ticket, { completedNotes: ["COMPLETION_NOTE"] });
  assert.ok(!JSON.stringify(session.snapshot()).includes("COMPLETION_NOTE"));
  await Promise.resolve();
  context.mock.timers.tick(500);
  assert.equal((await result).status, "succeeded");
  assert.equal(watches, 0);
  assert.equal(reads, 1);
  assert.equal(session.snapshot().records[0].level, "succeeded");
  assert.ok(session.snapshot().records[0].details.includes("COMPLETION_NOTE"));
  operation.dispose();
});
