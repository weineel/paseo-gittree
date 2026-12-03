import type { PluginClientContext, PluginSubscriptionHandle } from "@getpaseo/plugin/client";
import { authResponseRpc } from "../shared/auth.ts";
import { jobCancelRpc, jobReadRpc, jobWatch, type JobSnapshot, type JobTicket } from "../shared/jobs.ts";
import type { WorkspaceSession } from "./workspace-session.ts";

type Transport = Pick<PluginClientContext, "rpc" | "subscribe">;
export interface OperationState { busy: boolean; snapshot: JobSnapshot | null; connectionError: string | null; cancelError: string | null; authError: string | null; metadata: unknown }
const message = (reason: unknown) => String(reason instanceof Error ? reason.message : reason);

/** Retains tickets; only an attached, interactive view observes authentication. */
export class TrackedOperation {
  private state: OperationState = { busy: false, snapshot: null, connectionError: null, cancelError: null, authError: null, metadata: null };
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
  constructor(private readonly transport: Transport, private readonly session: WorkspaceSession, private readonly source: string, private readonly repository?: string) {}
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.state.busy && this.ticket && !this.handle) this.watch();
    return () => { this.listeners.delete(listener); if (!this.listeners.size) { this.release(); this.update({ snapshot: this.state.snapshot ? { ...this.state.snapshot, authPrompt: null } : null }); this.poll(); } };
  };
  private update(change: Partial<OperationState>) { this.state = { ...this.state, ...change }; this.listeners.forEach(listener => listener()); }
  private log(snapshot: JobSnapshot | null, error?: string) {
    if (error && !this.diagnostics.includes(error)) this.diagnostics = [...this.diagnostics, error].slice(-20);
    const metadata = this.state.metadata;
    const notes = typeof metadata === "object" && metadata !== null && "warnings" in metadata && Array.isArray(metadata.warnings) ? metadata.warnings.filter((value): value is string => typeof value === "string") : [];
    if (snapshot?.status === "succeeded" && typeof metadata === "object" && metadata !== null && "completedNotes" in metadata && Array.isArray(metadata.completedNotes)) notes.push(...metadata.completedNotes.filter((value): value is string => typeof value === "string"));
    this.session.job(this.entry, this.source, this.repository, snapshot, error, [...notes, ...this.diagnostics.filter(value => value !== error)]);
  }
  private release() { this.epoch++; if (this.timer) clearTimeout(this.timer); this.timer = null; const handle = this.handle; this.handle = null; handle?.release(); }
  private receive = (snapshot: JobSnapshot, fromWatch: boolean) => {
    if (!this.state.busy || snapshot.id !== this.ticket?.id) return;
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
        if (/Git operation is unavailable or access is denied/.test(error)) {
          this.update({ busy: false });
          this.pending?.reject(new Error(`${error} Check the repository's actual state.`)); this.pending = null;
        }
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
      if (/Git operation is unavailable or access is denied/.test(error)) {
        this.update({ busy: false }); this.release(); this.pending?.reject(new Error(`${error} Check the repository's actual state before retrying.`)); this.pending = null; return;
      }
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => this.watch(), [1000, 2000, 4000, 8000, 15000][Math.min(this.failures++, 4)]);
    };
    try {
      const handle = this.transport.subscribe(jobWatch, { ticket: this.ticket }, snapshot => { if (epoch === this.epoch) this.receive(snapshot, true); }, { onClosed: ({ error }) => failed(error ?? new Error("Operation observation closed; reconnecting without restarting it.")) });
      if (epoch !== this.epoch || !this.state.busy) void handle.release(); else this.handle = handle;
      void handle.ready.catch(failed);
    } catch (error) { failed(error); }
  }
  run = async (start: () => Promise<JobTicket>, metadata: unknown = null): Promise<JobSnapshot> => {
    if (this.state.busy) throw new Error("A Git operation is already running in this view.");
    this.entry = this.session.record({ source: this.source, repository: this.repository, title: this.source, level: "running" });
    this.ticket = null; this.failures = 0; this.diagnostics = [];
    this.update({ busy: true, snapshot: null, connectionError: null, cancelError: null, authError: null, metadata });
    try {
      const ticket = await start(); this.ticket = ticket;
      if (this.disposed) throw new Error("Client session ended; verify repository state before retrying.");
      return await new Promise<JobSnapshot>((resolve, reject) => { this.pending = { resolve, reject }; this.watch(); });
    } catch (error) {
      this.update({ busy: false, connectionError: message(error) });
      this.log(this.state.snapshot, message(error)); throw error;
    }
  };
  cancel = async () => {
    if (!this.ticket || !this.state.busy) return;
    this.update({ cancelError: null });
    try { this.receive(await this.transport.rpc(jobCancelRpc, this.ticket), false); }
    catch (error) { this.update({ cancelError: message(error) }); this.log(this.state.snapshot, message(error)); }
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
