import { refreshTrace, tracingRefresh } from "./refresh-trace.ts";
import type { Repository } from "../shared/discovery.ts";
import type { Repository as Identity } from "./discovery.ts";
import type { FileVersions, readStatus } from "./status.ts";
import { redactGitDiagnostic } from "./git-process.ts";

type Status = Awaited<ReturnType<typeof readStatus>>;

/** The record itself is the identity token. Removing it invalidates every unfinished read. */
class Worktree {
  value: Repository;
  version = 0;
  refs = 0;
  queuedAt = 0;
  verifyRefs = false;
  lastRefs?: string;
  files: FileVersions = new Map();
  discoveryCycle = 0;
  constructor(identity: Identity) {
    this.value = { ...identity, ready: false, status: null, statusError: null };
  }
  invalidate(references: boolean) {
    this.version++;
    if (references) this.refs++;
  }
  complete(status: Status) {
    this.value = { ...this.value, ready: true, statusError: null, status: { ...status, referencesFingerprint: String(this.refs) } };
  }
  fail(error: unknown) {
    this.value = { ...this.value, ready: false, statusError: redactGitDiagnostic(error instanceof Error ? error.message : String(error)) };
  }
}

export class WorktreeStates {
  private readonly records = new Map<string, Worktree>();
  private order?: string[];
  private readonly queued = new Set<Worktree>();
  private readonly running = new Set<Worktree>();
  private readonly requested = new Map<Worktree, Set<{ resolve(value: Repository): void; reject(error: Error): void }>>();
  private readonly waiters = new Set<() => void>();
  constructor(private readonly options: {
    read: typeof readStatus; signal: AbortSignal;
    wanted(id: string): boolean; foreground(id: string): boolean;
    changed(value: Repository): void; revoke(id: string): void;
  }) {}
  values() { return Array.from(this.records.values(), tree => tree.value); }
  ordered() {
    this.order ??= this.values().sort((a, b) => a.path.localeCompare(b.path)).map(tree => tree.id);
    return this.order.map(id => this.records.get(id)!.value);
  }
  get(id: string) { return this.records.get(id)?.value; }
  fileVersion(id: string, file: string, group: "index" | "worktree") {
    const tree = this.records.get(id);
    return tree?.files.get(file)?.[group] ?? tree?.value.status?.head ?? "";
  }
  get size() { return this.records.size; }
  accept(identity: Identity, cycle: number, refresh: boolean) {
    let record = this.records.get(identity.id);
    if (!record || record.value.gitDirectory !== identity.gitDirectory || record.value.commonDirectory !== identity.commonDirectory) {
      this.remove(identity.id);
      record = new Worktree(identity);
      this.records.set(identity.id, record); this.order = undefined;
    }
    if (refresh && record.discoveryCycle !== cycle) {
      record.discoveryCycle = cycle;
      this.invalidate(identity.id);
    }
  }
  remove(id: string) {
    const record = this.records.get(id);
    if (!record) return;
    this.finishRequested(record, new Error("Repository identity changed during refresh."));
    this.records.delete(id); this.order = undefined;
    this.queued.delete(record);
    this.options.revoke(id);
  }
  refresh(id: string): Promise<Repository> {
    const record = this.records.get(id);
    if (!record || !this.options.wanted(id) || this.options.signal.aborted) return Promise.reject(new Error("Repository is no longer observed."));
    return new Promise((resolve, reject) => {
      const requests = this.requested.get(record) ?? new Set();
      requests.add({ resolve, reject });
      this.requested.set(record, requests);
      this.invalidate(id, true);
    });
  }
  private finishRequested(record: Worktree, error?: Error) {
    const requests = this.requested.get(record);
    if (!requests) return;
    this.requested.delete(record);
    for (const request of requests) {
      if (error) request.reject(error);
      else request.resolve(record.value);
    }
  }
  probe(id: string) {
    const tree = this.records.get(id);
    if (tree) { tree.verifyRefs = true; this.invalidate(id); }
  }
  invalidate(id: string, references = false) {
    const record = this.records.get(id);
    if (!record || !this.options.wanted(id)) return;
    record.invalidate(references);
    if (tracingRefresh && !this.queued.has(record)) record.queuedAt = performance.now();
    this.queued.add(record);
    this.drain();
  }
  drain() {
    if (!this.options.signal.aborted) {
      const foreground = (record: Worktree) => this.requested.has(record) || this.options.foreground(record.value.id);
      const candidates = [...this.queued].sort((a, b) => Number(foreground(b)) - Number(foreground(a)));
      for (const record of candidates) {
        if (this.running.has(record)) continue;
        if (!this.options.wanted(record.value.id)) { this.queued.delete(record); this.finishRequested(record, new Error("Repository observation ended.")); continue; }
        // Keep one execution slot for a view requesting a worktree during discovery.
        if (this.running.size >= (foreground(record) ? 4 : 3)) break;
        this.queued.delete(record);
        this.running.add(record);
        void this.read(record);
      }
    }
    if (!this.running.size && !this.queued.size) { for (const done of this.waiters) done(); this.waiters.clear(); }
  }
  private async read(record: Worktree) {
    const { value, version } = record;
    if (tracingRefresh) refreshTrace("read", { id: value.id, queueMs: performance.now() - record.queuedAt, running: this.running.size, waiting: this.queued.size });
    const current = () => !this.options.signal.aborted && this.records.get(value.id) === record && record.version === version;
    try {
      const fileVersions: FileVersions = new Map();
      const probe = record.verifyRefs;
      const status = await this.options.read(value.path, { signal: this.options.signal, references: probe, fileVersions });
      if (!current()) return;
      if (probe) {
        record.verifyRefs = false;
        if (status.referencesFingerprint !== record.lastRefs) record.refs++;
        record.lastRefs = status.referencesFingerprint;
      }
      record.files = fileVersions;
      if (!value.ready || value.status?.fingerprint !== status.fingerprint || value.status.referencesFingerprint !== String(record.refs)) {
        record.complete(status);
        this.options.changed(record.value);
      }
      this.finishRequested(record);
    } catch (error) {
      if (current()) { record.fail(error); this.options.changed(record.value); this.finishRequested(record, new Error(record.value.statusError ?? "Repository status failed.")); }
    } finally {
      this.running.delete(record);
      this.drain();
    }
  }
  idle(): Promise<void> {
    return this.running.size || this.queued.size ? new Promise(resolve => this.waiters.add(resolve)) : Promise.resolve();
  }
  close() {
    for (const record of this.requested.keys()) this.finishRequested(record, new Error("Repository observation closed."));
    this.queued.clear(); this.drain();
  }
}
