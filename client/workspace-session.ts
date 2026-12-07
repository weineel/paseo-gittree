import type { JobResult, JobSnapshot } from "../shared/jobs.ts";
import type { OperationIssue } from "../shared/operation-issue.ts";
import type { WorkflowStep } from "../shared/workflow-data.ts";
import type { LogKey as CatalogLogKey } from "./i18n/index.ts";

export type LogLevel = "info" | "running" | "succeeded" | "warning" | "error" | "cancelled";
type LogValues = {
  checkedState: { head: string; changes: number; staged: number };
  conflictEdit: { path: string };
  diffSelection: { path: string };
  remoteIncomplete: { oid: string };
};
export type LogKey = Exclude<CatalogLogKey, keyof LogValues>;
type ParameterizedLogText = { [Key in keyof LogValues]: { key: Key; values: LogValues[Key] } }[keyof LogValues];
export type LogText = string | { key: LogKey } | ParameterizedLogText | { quantity: "directories"; count: number };
type FileResult = Extract<JobResult, { type: "changes" }>["results"][number];
export type LogDetail = LogText | { step: WorkflowStep } | { file: FileResult } | { issueCode: string } | { warning: OperationIssue; fallback: string };
export interface LogRecord { id: string; time: number; source: LogText; repository?: string; title: LogText; level: LogLevel; details: LogDetail[] }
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
  record(value: Omit<LogRecord, "id" | "time" | "details"> & { id?: string; details?: LogDetail[] }): string {
    const id = value.id ?? `entry:${++this.serial}`;
    if (this.hidden.has(id)) return id;
    const previous = this.state.records.find(record => record.id === id);
    const repository = value.repository ? this.values.get(`repository:${value.repository}`) : undefined;
    const next = { ...value, repository: typeof repository === "string" ? repository : value.repository, id, time: previous?.time ?? Date.now(), details: value.details ?? [] };
    if (previous && JSON.stringify({ ...previous, time: 0 }) === JSON.stringify({ ...next, time: 0 })) return id;
    const records = previous ? this.state.records.map(record => record.id === id ? next : record) : [...this.state.records, next].slice(-100);
    this.publish({ ...this.state, records, selected: value.level === "error" ? id : this.state.selected });
    return id;
  }
  clear = () => { for (const record of this.state.records) this.hidden.add(record.id); this.publish({ ...this.state, records: [], selected: null }); };
  reveal = (id: string | null = null) => this.publish({ ...this.state, expanded: true, selected: id });
  toggle = () => this.publish({ ...this.state, expanded: !this.state.expanded });
  job(id: string, source: LogText, repository: string | undefined, snapshot: JobSnapshot | null, error?: string, notes: readonly LogDetail[] = []) {
    const result = snapshot?.result;
    const workflow = result?.type === "workflow" ? result.result : null;
    const files = result && (result.type === "changes" || result.type === "conflict") ? result.results ?? [] : [];
    const state = workflow?.state ?? snapshot?.status ?? "running";
    const statusError = workflow?.statusError ?? (result && "statusError" in result ? result.statusError : undefined);
    const issueCode = workflow?.issueCode ?? workflow?.code ?? snapshot?.code ?? (state === "failed" ? "OPERATION_FAILED" : undefined);
    this.record({ id, source, repository,
      title: workflow?.committedOid && state !== "succeeded" ? { key: "remoteIncomplete", values: { oid: workflow.committedOid.slice(0, 8) } } : source,
      level: error || statusError || state === "failed" || files.some(file => !file.ok) ? "error" : state === "needs-resolution" ? "warning" : state === "cancelled" ? "cancelled" : state,
      details: [
        ...notes,
        ...(issueCode ? [{ issueCode }] : []),
        ...(snapshot?.progress?.steps ?? workflow?.steps ?? []).map(step => ({ step })),
        ...files.map(file => ({ file })),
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
