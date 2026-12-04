import type { PluginClientContext, PluginSubscriptionHandle } from "@getpaseo/plugin/client";
import { refreshRepositoryRpc } from "../shared/rpc.ts";
import { authResponseRpc } from "../shared/auth.ts";
import { jobFindRpc, type JobOrigin, jobCancelRpc, jobReadRpc, jobWatch, type JobObservation, type JobSnapshot, type JobTicket } from "../shared/jobs.ts";
import type { OperationIssue } from "../shared/operation-issue.ts";
import type { LogDetail, LogText, WorkspaceSession } from "./workspace-session.ts";

type Transport = Pick<PluginClientContext, "rpc" | "subscribe">;
interface OperationMetadata {
  warnings?: string[];
  warningIssues?: Array<OperationIssue | null>;
  completedNotes?: LogText[];
}
export interface OperationState { busy: boolean; snapshot: JobSnapshot | null; connectionError: string | null; cancelError: string | null; authError: string | null; metadata: OperationMetadata | null }
const message = (reason: unknown) => String(reason instanceof Error ? reason.message : reason);
type CheckedRepository = { head: string | null; changes: number; staged: number };

class UnknownGitOutcome extends Error {
  constructor(reason: unknown, readonly checked?: CheckedRepository) {
    const detail = checked
      ? `Current HEAD ${checked.head ?? "(unborn)"}, ${checked.changes} changed paths, ${checked.staged} staged.`
      : "Reopen the worktree to verify its current state.";
    super(`Git outcome is unknown. ${detail} ${message(reason)}`);
  }

  notes(): LogText[] {
    return this.checked
      ? [{ key: "outcomeUnknownChecked" }, { key: "checkedState", values: { ...this.checked, head: this.checked.head ?? "∅" } }]
      : [{ key: "outcomeUnknown" }];
  }
}

/** Retains tickets; only an attached, interactive view observes authentication. */
export class TrackedOperation {
  private state: OperationState = { busy: false, snapshot: null, connectionError: null, cancelError: null, authError: null, metadata: null };
  private origin?: Omit<JobOrigin, "previewId"> & { previewId?: string };
  private ticket: JobTicket | null = null;
  private handle: PluginSubscriptionHandle | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<() => void>();
  private failures = 0;
  private epoch = 0;
  private entry = "";
  private diagnostics: string[] = [];
  private disposed = false;
  private pending: { resolve(value: JobSnapshot): void; reject(reason: Error): void } | null = null;
  constructor(private readonly transport: Transport, private readonly session: WorkspaceSession, private readonly source: LogText, private readonly repository?: string) {}
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.state.busy && this.ticket && !this.handle) this.watch();
    return () => { this.listeners.delete(listener); if (!this.listeners.size) { this.release(); this.update({ snapshot: this.state.snapshot ? { ...this.state.snapshot, authPrompt: null } : null }); this.poll(); } };
  };
  private update(change: Partial<OperationState>) { this.state = { ...this.state, ...change }; this.listeners.forEach(listener => listener()); }
  private log(snapshot: JobSnapshot | null, error?: string, extra: readonly LogText[] = []) {
    if (error && !this.diagnostics.includes(error)) this.diagnostics = [...this.diagnostics, error].slice(-20);
    const metadata = this.state.metadata;
    const notes: LogDetail[] = (metadata?.warnings ?? []).map((fallback, index) => {
      const warning = metadata?.warningIssues?.[index];
      return warning ? { warning, fallback } : fallback;
    });
    if (snapshot?.status === "succeeded") notes.push(...(metadata?.completedNotes ?? []));
    this.session.job(this.entry, this.source, this.repository, snapshot, error, [...extra, ...notes, ...this.diagnostics.filter(value => value !== error)]);
  }
  private release() { this.epoch++; if (this.timer) clearTimeout(this.timer); this.timer = null; const handle = this.handle; this.handle = null; handle?.release(); }
  private loseTicket(error: string) {
    const pending = this.pending;
    this.release();
    this.ticket = null;
    // Keep this operation busy until the actual repository check has finished.
    // A remounted observer must not restart the expired ticket during that check.
    void this.verifyUnknown(error).then(reason => {
      if (this.pending !== pending) return;
      this.pending = null;
      pending?.reject(reason);
    });
  }
  private receive = (snapshot: JobObservation, fromWatch: boolean) => {
    if (!this.state.busy || !this.ticket) return;
    if ("unavailable" in snapshot) {
      const error = "Git operation is unavailable or access is denied.";
      this.update({ connectionError: error, snapshot: this.state.snapshot ? { ...this.state.snapshot, authPrompt: null } : null });
      this.log(this.state.snapshot, error, [{ key: "jobUnavailable" }]);
      this.loseTicket(error);
      return;
    }
    if (snapshot.id !== this.ticket.id) return;
    if (fromWatch) this.failures = 0;
    this.update({ snapshot: fromWatch ? snapshot : { ...snapshot, authPrompt: null }, ...(fromWatch ? { connectionError: null, authError: null } : {}) });
    this.log(snapshot);
    if (snapshot.status !== "running") { this.update({ busy: false, connectionError: null, cancelError: null }); this.release(); this.pending?.resolve(snapshot); this.pending = null; }
  };
  private poll() {
    if (this.disposed || !this.ticket || !this.state.busy || this.listeners.size) return;
    const epoch = this.epoch, ticket = this.ticket;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.transport.rpc(jobReadRpc, ticket).then(snapshot => {
        if (epoch === this.epoch) this.receive(snapshot, false);
      }, reason => {
        if (epoch !== this.epoch) return;
        const error = message(reason);
        this.update({ connectionError: error });
        this.log(this.state.snapshot, error);
      }).finally(() => { if (epoch === this.epoch) this.poll(); });
    }, 500);
  }
  private watch() {
    if (this.disposed || !this.ticket || !this.state.busy) return;
    if (!this.listeners.size) { this.poll(); return; }
    this.release(); const epoch = this.epoch;
    const failed = (reason: unknown) => {
      if (epoch !== this.epoch || !this.state.busy) return;
      const error = message(reason);
      this.update({ connectionError: error, snapshot: this.state.snapshot ? { ...this.state.snapshot, authPrompt: null } : null });
      this.log(this.state.snapshot, error);
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => this.watch(), [1000, 2000, 4000, 8000, 15000][Math.min(this.failures++, 4)]);
    };
    try {
      const handle = this.transport.subscribe(jobWatch, { ticket: this.ticket }, snapshot => { if (epoch === this.epoch) this.receive(snapshot, true); }, { onClosed: ({ error }) => failed(error ?? new Error("Operation observation closed; reconnecting without restarting it.")) });
      if (epoch !== this.epoch || !this.state.busy) void handle.release(); else this.handle = handle;
      void handle.ready.catch(failed);
    } catch (error) { failed(error); }
  }
  private async findAfterDisconnect(lookup: () => Promise<JobTicket | null>) {
    let delay = 250;
    while (!this.disposed) {
      try { return await lookup(); }
      catch (reason) {
        const error = message(reason);
        if (!/timed? ?out|timeout|connection|disconnect|socket|transport|network|plugin stopped|closed/i.test(error)) throw reason;
        this.update({ connectionError: error });
        await new Promise(resolve => setTimeout(resolve, delay));
        delay = Math.min(5000, delay * 2);
      }
    }
    return null;
  }

  private async verifyUnknown(reason: unknown): Promise<UnknownGitOutcome> {
    const origin = this.origin;
    let checked: CheckedRepository | undefined;
    if (origin) {
      try {
        checked = await this.transport.rpc(refreshRepositoryRpc, { workspaceId: origin.workspaceId, repositoryId: origin.repositoryId });
      } catch { /* Reopening the workspace will revalidate it when the daemon returns. */ }
    }
    return new UnknownGitOutcome(reason, checked);
  }

  run = async (start: () => Promise<JobTicket>, metadata: OperationMetadata | null = null, origin?: Omit<JobOrigin, "previewId"> & { previewId?: string }, lookup?: () => Promise<JobTicket | null>): Promise<JobSnapshot> => {
    if (this.state.busy) throw new Error("A Git operation is already running in this view.");
    this.entry = this.session.record({ source: this.source, repository: this.repository, title: this.source, level: "running" });
    this.origin = origin; this.ticket = null; this.failures = 0; this.diagnostics = [];
    this.update({ busy: true, snapshot: null, connectionError: null, cancelError: null, authError: null, metadata });
    try {
      try { this.ticket = await start(); }
      catch (reason) {
        if (!/timed? ?out|timeout|connection|disconnect|socket|transport|network|plugin stopped|closed/i.test(message(reason))) throw reason;
        if (origin?.previewId) {
          const reviewed = { workspaceId: origin.workspaceId, repositoryId: origin.repositoryId, previewId: origin.previewId };
          lookup = () => this.transport.rpc(jobFindRpc, reviewed);
        }
        if (lookup) {
          try { this.ticket = await this.findAfterDisconnect(lookup); }
          catch (readError) { throw await this.verifyUnknown(readError); }
        }
        if (!this.ticket) throw await this.verifyUnknown(reason);
      }
      if (this.disposed) throw new Error("Client session ended; verify repository state before retrying.");
      return await new Promise<JobSnapshot>((resolve, reject) => { this.pending = { resolve, reject }; this.watch(); });
    } catch (error) {
      this.update({ busy: false, connectionError: message(error) });
      this.log(this.state.snapshot, message(error), error instanceof UnknownGitOutcome ? error.notes() : []);
      throw error;
    }
  };
  cancel = async () => {
    if (!this.ticket || !this.state.busy) return;
    const ticket = this.ticket;
    this.update({ cancelError: null });
    try {
      const observation = await this.transport.rpc(jobCancelRpc, ticket);
      if (this.ticket === ticket) this.receive(observation, false);
    } catch (error) {
      if (this.ticket === ticket) { this.update({ cancelError: message(error) }); this.log(this.state.snapshot, message(error)); }
    }
  };
  respond = async (promptId: string, answer: string | null) => {
    if (!this.ticket || !this.state.busy) throw new Error("The authentication request has ended.");
    this.update({ authError: null });
    try { await this.transport.rpc(authResponseRpc, { ticket: this.ticket, promptId, answer }); }
    catch (error) { this.update({ authError: message(error) }); throw error; }
  };
  retry = () => this.watch();
  dispose() { this.disposed = true; this.release(); this.listeners.clear(); this.pending?.reject(new Error("Client session ended; verify repository state before retrying.")); this.pending = null; }
  get canCancel() { return this.state.busy && this.ticket !== null && !this.state.snapshot?.cancelRequested; }
}
