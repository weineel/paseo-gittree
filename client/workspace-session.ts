import type { JobSnapshot } from "../shared/jobs.ts";

export type LogLevel = "info" | "running" | "succeeded" | "warning" | "error" | "cancelled";
export interface LogRecord { id: string; time: number; source: string; repository?: string; title: string; level: LogLevel; details: string[] }
export interface LogSnapshot { records: readonly LogRecord[]; expanded: boolean; selected: string | null }

/** Display history belongs to the client session, independently of mounted views. */
export class WorkspaceSession {
  private state: LogSnapshot = { records: [], expanded: false, selected: null };
  private readonly listeners = new Set<() => void>();
  private readonly hidden = new Set<string>();
  private serial = 0;
  readonly values = new Map<string, unknown>();
  retain<T>(key: string, create: () => T): T { if (!this.values.has(key)) this.values.set(key, create()); return this.values.get(key) as T; }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.state;
  private publish(state: LogSnapshot) { this.state = state; this.listeners.forEach(listener => listener()); }
  record(value: Omit<LogRecord, "id" | "time" | "details"> & { id?: string; details?: string[] }): string {
    const id = value.id ?? `entry:${++this.serial}`;
    if (this.hidden.has(id)) return id;
    const previous = this.state.records.find(record => record.id === id);
    const repository = value.repository ? this.values.get(`repository:${value.repository}`) : undefined;
    const next = { ...value, repository: typeof repository === "string" ? repository : value.repository, id, time: previous?.time ?? Date.now(), details: value.details ?? [] };
    if (previous && JSON.stringify({ ...previous, time: 0 }) === JSON.stringify({ ...next, time: 0 })) return id;
    const records = previous ? this.state.records.map(record => record.id === id ? next : record) : [...this.state.records, next].slice(-100);
    const failed = value.level === "error";
    this.publish({ records, expanded: failed || this.state.expanded, selected: failed ? id : this.state.selected });
    return id;
  }
  clear = () => { for (const record of this.state.records) this.hidden.add(record.id); this.publish({ ...this.state, records: [], selected: null }); };
  reveal = (id: string | null = null) => this.publish({ ...this.state, expanded: true, selected: id });
  toggle = () => this.publish({ ...this.state, expanded: !this.state.expanded });
  job(id: string, source: string, repository: string | undefined, snapshot: JobSnapshot | null, error?: string, notes: readonly string[] = []) {
    const result = snapshot?.result;
    const workflow = result?.type === "workflow" ? result.result : null;
    const files = result && (result.type === "changes" || result.type === "conflict") ? result.results ?? [] : [];
    const state = workflow?.state ?? snapshot?.status ?? "running";
    const statusError = workflow?.statusError ?? (result && "statusError" in result ? result.statusError : undefined);
    this.record({ id, source, repository,
      title: workflow?.committedOid && state !== "succeeded" ? `Commit ${workflow.committedOid.slice(0, 8)} succeeded; remote step incomplete` : source,
      level: error || statusError || state === "failed" || files.some(file => !file.ok) ? "error" : state === "needs-resolution" ? "warning" : state === "cancelled" ? "cancelled" : state,
      details: [
        ...notes,
        ...(snapshot?.progress?.steps ?? workflow?.steps ?? []).map(step => `${step.state} · ${step.name}${step.message ? `: ${step.message}` : ""}`),
        ...files.map(file => `${file.ok ? "✓" : "✗"} ${file.path}${file.error ? `: ${file.error}` : ""}`),
        ...(error || workflow?.error || snapshot?.error ? [error ?? workflow?.error ?? snapshot?.error ?? ""] : []),
        ...(statusError ? [statusError] : []),
      ],
    });
  }
}
export function createWorkspaceSessions() {
  const sessions = new Map<string, WorkspaceSession>();
  return (hostId: string, workspaceId: string) => {
    const key = JSON.stringify([hostId, workspaceId]);
    if (!sessions.has(key)) sessions.set(key, new WorkspaceSession());
    return sessions.get(key)!;
  };
}
