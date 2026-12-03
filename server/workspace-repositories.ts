import { refreshTrace, tracingRefresh } from "./refresh-trace.ts";
import { lstat } from "node:fs/promises";
import { relative, dirname, sep } from "node:path";
import { discoverRepositories, type DiscoveryOptions } from "./discovery.ts";
import { observeDirectories, type DirectoryObservation, type PathChange } from "./refresh.ts";
import { readStatus } from "./status.ts";
import { workspaceDelivery } from "../shared/workspace-updates.ts";
import { affectedWorktrees, inside } from "./workspace-events.ts";
import { WorktreeStates } from "./worktree-state.ts";
import { RepositoryScopes } from "./scope.ts";
import { redactGitDiagnostic } from "./git-process.ts";
import type { Repository, ScanState } from "../shared/discovery.ts";

type Interest = { workspaceId: string; root: string; exclusions: string[]; revision: number; refreshCause?: "snapshot" | "manual" | "reconnect"; discover?: boolean; incremental?: boolean; summary?: boolean; preferred?: string[]; details?: string[]; target?: { id: string; path?: string; file?: string; group?: "index" | "worktree" } };
type Dependencies = { discover: typeof discoverRepositories; status: typeof readStatus; observe: typeof observeDirectories; discoveryOptions?: DiscoveryOptions };
const diagnostic = (error: unknown) => redactGitDiagnostic(String(error instanceof Error ? error.message : error));

/** Daemon-owned discovery and per-worktree reads, shared by all live consumers. */
export class WorkspaceRepositories {
  private readonly workspaces = new Map<string, ReturnType<WorkspaceRepositories["create"]>>();
  private readonly known = new Map<string, Map<string, string>>();
  constructor(private readonly scopes = new RepositoryScopes(), private readonly dependencies: Dependencies = { discover: discoverRepositories, status: readStatus, observe: observeDirectories }) {}
  async observe(interest: Interest, push: (state: ScanState) => Promise<void>, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    const key = JSON.stringify([interest.workspaceId, interest.root, [...interest.exclusions].sort()]);
    if (!this.workspaces.has(key)) this.workspaces.set(key, this.create(interest, key));
    const workspace = this.workspaces.get(key)!;
    try { await workspace.attach(interest, push, signal); }
    finally { if (!workspace.active()) { if (this.workspaces.get(key) === workspace) this.workspaces.delete(key); await workspace.close(); } }
  }
  resolve = (workspaceId: string, repositoryId: string, root: string) => this.scopes.resolve(workspaceId, repositoryId, root);
  async refresh(workspaceId: string, root: string, id: string) {
    await this.resolve(workspaceId, id, root);
    for (const workspace of this.workspaces.values()) {
      const read = workspace.refresh(workspaceId, root, id);
      if (!read) continue;
      const { status } = await read;
      if (status) return { head: status.head, changes: status.changes.length, staged: status.changes.filter(file => ![".", "?", " "].includes(file.indexStatus)).length };
    }
    throw new Error("The repository is no longer observed.");
  }
  async close() { await Promise.all([...this.workspaces.values()].map(workspace => workspace.close())); this.workspaces.clear(); this.scopes.close(); }

  private create(initial: Interest, key: string) {
    const controller = new AbortController();
    const lease = this.scopes.open(initial.workspaceId, initial.root, initial.exclusions);
    const cache = this.known.get(key) ?? new Map<string, string>();
    this.known.set(key, cache);
    const directories = new Map<string, number>();
    let directoryCursor = directories.entries();
    let healthRunning = false, healthTicks = 0, healthTree = 0;
    type Consumer = { interest: Interest; emit(state: Omit<ScanState, "sequence">): void; stop(error?: unknown): void };
    const consumers = new Set<Consumer>();
    let observer: DirectoryObservation | null = null;
    let state: Omit<ScanState, "sequence"> = { root: initial.root, phase: "scanning", complete: false, repositories: [], issues: [], scannedDirectories: 0, reason: "opened-or-reconnected" };
    let discovery: Promise<void> | null = null;
    let requested = false, closed = false, fullDiscovered = false;
    let fullRequested = false;
    const pendingSubtrees = new Set<string>();
    let cycle = 0, scanningAll = false;
    let pendingReason: string | null = null;
    const scanningTargets = new Set<string>();
    const warnings = new Map<string, { path: string; kind: string; message: string }>();
    const wantsAll = () => [...consumers].some(consumer => consumer.interest.discover !== false);
    const wanted = (id: string) => wantsAll() || [...consumers].some(consumer => consumer.interest.target?.id === id || consumer.interest.details?.includes(id));
    const repositories = new WorktreeStates({
      read: this.dependencies.status, signal: controller.signal, wanted,
      foreground: id => [...consumers].some(({ interest }) => interest.target?.id === id),
      changed: value => {
        if (value.ready) { cache.set(value.id, value.path); lease.register(value); }
        else lease.remove(value.id);
        publish();
      },
      revoke: id => { lease.remove(id); },
    });
    const publish = () => {
      if (closed) return;
      const values = repositories.ordered();
      const snapshot = { ...state, repositories: values, coverageComplete: state.complete, complete: state.phase === "watching" && state.complete && !warnings.size && values.filter(repository => wanted(repository.id)).every(repository => repository.ready), issues: [...state.issues.filter(issue => issue.kind !== "watcher"), ...warnings.values()] };
      for (const consumer of consumers) {
        const { target, discover, details } = consumer.interest;
        const visible = discover === false ? values.filter(tree => tree.id === target?.id || details?.includes(tree.id)) : values;
        const diffVersion = target?.file && target.group ? repositories.fileVersion(target.id, target.file, target.group) : undefined;
        consumer.emit({ ...snapshot, repositories: visible, diffVersion });
      }
    };
    const roots = () => [ ...(wantsAll() ? [initial.root] : []), ...[...repositories.values()].filter(repository => wanted(repository.id)).flatMap(repository => [repository.path, repository.gitDirectory, repository.commonDirectory]) ];
    const scan = (subtrees?: readonly string[]) => {
      if (subtrees && fullDiscovered) subtrees.forEach(path => pendingSubtrees.add(path));
      else fullRequested = true;
      requested = true;
      if (discovery || closed) return;
      discovery = (async () => {
        while (requested && !closed) {
          requested = false; const currentCycle = ++cycle; const currentReason = pendingReason ?? state.reason; pendingReason = null;
          const subtrees = fullRequested ? undefined : [...pendingSubtrees].filter(path => ![...pendingSubtrees].some(parent => parent !== path && inside(parent, path)));
          fullRequested = false; pendingSubtrees.clear();
          const previous = state;
          let lastProgress = 0, lastRepositoryCount = repositories.size;
          const targets = [...consumers].flatMap(consumer => consumer.interest.target ? [consumer.interest.target] : []);
          scanningTargets.clear(); targets.forEach(target => scanningTargets.add(target.id)); scanningAll = wantsAll();
          const paths = [...new Set([...targets.flatMap(target => target.path ?? cache.get(target.id) ?? []),
            ...[...consumers].flatMap(consumer => (consumer.interest.preferred ?? []).flatMap(id => cache.get(id) ?? []))])];
          const onlyTargets = !wantsAll() && targets.length > 0 && targets.every(target => target.path || cache.has(target.id));
          state = { ...state, phase: "scanning", complete: false }; publish();
          const accept = (found: readonly Omit<Repository, "status" | "statusError">[]) => {
            for (const identity of found) {
              const old = repositories.get(identity.id);
              const inCoverage = !subtrees || subtrees.some(path => inside(path, identity.path)) || !old?.ready;
              repositories.accept(identity, currentCycle, wanted(identity.id) && inCoverage);
            }
          };
          const result = await this.dependencies.discover(initial.root, {
            ...this.dependencies.discoveryOptions, exclusions: initial.exclusions, signal: controller.signal, priorityPaths: paths, onlyTargets, subtrees,
            onDirectory: (path, stamp) => directories.set(path, stamp),
            onProgress: progress => {
              if (closed) return;
              accept(progress.repositories);
              state = { ...state, root: progress.root, scannedDirectories: progress.scannedDirectories, issues: progress.issues };
              // Directory progress is replaceable; repository readiness and
              // final coverage still publish immediately through their paths.
              const now = Date.now();
              if (repositories.size !== lastRepositoryCount || now - lastProgress >= 100) { lastProgress = now; lastRepositoryCount = repositories.size; publish(); }
            },
          });
          if (closed) break;
          accept(result.repositories);
          if (result.complete) {
            const found = new Set(result.repositories.map(repository => repository.id));
            for (const repository of repositories.values()) if (!found.has(repository.id) && (!onlyTargets || wanted(repository.id)) && (!subtrees || subtrees.some(path => inside(path, repository.path)))) { repositories.remove(repository.id); cache.delete(repository.id); }
          }
          fullDiscovered ||= !onlyTargets && !subtrees;
          const issues = subtrees ? [...previous.issues.filter(issue => !subtrees.some(path => inside(path, issue.path))), ...result.issues] : result.issues;
          state = { ...state, root: result.root, scannedDirectories: subtrees ? previous.scannedDirectories : result.scannedDirectories, issues, complete: result.complete && (!subtrees || fullDiscovered && !issues.some(issue => issue.kind === "git" || issue.kind === "unreadable")) };
          publish();
          await repositories.idle();
          if (closed) break;
          state = { ...state, phase: "watching", reason: currentReason }; publish();
          await observer?.setRoots(roots());
        }
      })().catch(error => { if (!closed) for (const consumer of [...consumers]) consumer.stop(error); }).finally(() => { discovery = null; if (requested && !closed) scan(); });
    };
    const health = async () => {
      if (healthRunning || discovery || closed) return;
      healthRunning = true;
      try {
        const changed = new Set<string>();
        if (wantsAll()) {
          for (let i = 0; i < 64; i++) {
            const next = directoryCursor.next();
            if (next.done) { directoryCursor = directories.entries(); break; }
            const [path, previous] = next.value;
            try {
              const info = await lstat(path);
              if (!info.isDirectory() || info.isSymbolicLink()) { directories.delete(path); changed.add(dirname(path)); }
              else if (info.mtimeMs !== previous) { directories.set(path, info.mtimeMs); changed.add(path); }
            } catch { directories.delete(path); changed.add(dirname(path)); }
          }
        }
        if (closed) return;
        if (changed.size) scan([...changed]);
        // Regular file overwrites do not change directory mtimes. Rotate one worktree
        // through a status check each minute to recover silently omitted file events.
        const candidates = repositories.values().filter(tree => wanted(tree.id));
        if (++healthTicks % 4 === 0 && candidates.length) repositories.probe(candidates[healthTree++ % candidates.length]!.id);
      } finally { healthRunning = false; }
    };
    const change = async (reason: string, paths: readonly PathChange[]) => {
      if (closed) return;
      state = { ...state, reason };
      pendingReason = reason;
      if (reason === "reconcile" && !warnings.size && state.complete) {
        await health();
        if (!paths.length) return;
        reason = "filesystem";
      }
      if (reason !== "filesystem" || !paths.length) { scan(); return; }
      const structural = new Set<string>();
      const affected = new Map<string, boolean>();
      for (const change of paths) {
        const path = change.path;
        const current = repositories.values();
        const event = affectedWorktrees(current, path);
        for (const [id, refs] of event.affected) affected.set(id, affected.get(id) || refs);
        if (event.metadata) {
          if (event.identity) for (const tree of current) if (event.affected.has(tree.id)) structural.add(tree.path);
          continue;
        }
        const segments = path.split(sep), marker = segments.findIndex(part => part.toLowerCase() === ".git");
        if (marker >= 0) structural.add(segments.slice(0, marker).join(sep) || sep);
        else {
          try { if ((await lstat(path)).isDirectory()) structural.add(path); }
          catch { if (directories.has(path)) structural.add(dirname(path)); }
        }
      }
      for (const [id, refs] of affected) repositories.invalidate(id, refs);
      if (structural.size && !wantsAll()) { scan(); return; }
      if (structural.size) {
        const subtrees = new Set<string>();
        for (let path of structural) {
          if (!inside(initial.root, path)) { scan(); return; }
          // A removed directory is positively reconciled by its nearest
          // remaining parent, never by following a replacement symlink.
          while (path !== initial.root) {
            try { const info = await lstat(path); if (info.isDirectory() && !info.isSymbolicLink()) break; }
            catch (error) { if (!(error && typeof error === "object" && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR"))) throw error; }
            path = dirname(path);
          }
          subtrees.add(path);
        }
        scan([...subtrees]);
      }
    };
    const detachInterest = () => {
      if (!consumers.size || closed) return;
      if (!wantsAll()) {
        fullDiscovered = false;
        for (const tree of repositories.values()) if (!wanted(tree.id)) repositories.remove(tree.id);
      }
      void observer?.setRoots(roots());
    };
    const start = this.dependencies.observe({ roots: [initial.root], signal: controller.signal,
      onChange: (reason, paths) => { void change(reason, paths).catch(error => { if (!closed) { warnings.set(initial.root, { path: initial.root, kind: "watcher", message: diagnostic(error) }); scan(); } }); },
      onWarning: warning => { warnings.set(warning.path, { ...warning, kind: "watcher" }); publish(); },
      onRecovery: path => { warnings.delete(path); publish(); },
    }).then(value => { observer = value; if (closed) value.close(); else scan(); });
    const close = async () => {
      if (!closed) { closed = true; controller.abort(); observer?.close(); lease.close(); repositories.close(); for (const consumer of [...consumers]) consumer.stop(); }
      await start; await discovery; await repositories.idle();
    };
    return {
      refresh(workspaceId: string, root: string, id: string) {
        if (workspaceId === initial.workspaceId && root === initial.root && repositories.get(id)?.ready && wanted(id)) return repositories.refresh(id);
      },
      active: () => consumers.size > 0,
      close,
      attach: async (interest: Interest, push: (state: ScanState) => Promise<void>, signal: AbortSignal) => {
        const first = consumers.size === 0;
        const deliveryState = workspaceDelivery(!!interest.incremental, !!interest.summary);
        let sequence = 0, stopped = false, failure: unknown, resolve!: () => void;
        let delivery = Promise.resolve(), sending = false;
        let pending: Omit<ScanState, "sequence"> | null = null;
        const finished = new Promise<void>(done => { resolve = done; });
        const consumer: Consumer = {
          interest,
          emit(snapshot) {
            pending = snapshot;
            if (sending) return;
            sending = true;
            delivery = (async () => {
              while (pending && !stopped && !signal.aborted) {
                const value = pending; pending = null;
                const event = deliveryState(value, ++sequence);
                if (tracingRefresh) refreshTrace("workspace.watch", { sequence, bytes: Buffer.byteLength(JSON.stringify(event)), repositories: event.repositories.length });
                await Promise.race([push(event), finished]);
              }
            })().catch(error => consumer.stop(error)).finally(() => { sending = false; if (pending && !stopped && !signal.aborted) consumer.emit(pending); });
          },
          stop(error) { if (stopped) return; stopped = true; failure = error; consumers.delete(consumer); detachInterest(); signal.removeEventListener("abort", abort); resolve(); },
        };
        const abort = () => consumer.stop();
        consumers.add(consumer); signal.addEventListener("abort", abort, { once: true });
        publish();
        repositories.drain();
        await start;
        if (!closed && !first) {
          const manual = interest.refreshCause === "manual" || (interest.refreshCause === undefined && interest.revision > 0);
          const missingCoverage = interest.discover !== false && !fullDiscovered && !scanningAll;
          const missingTarget = interest.target && !repositories.get(interest.target.id)?.ready && !scanningTargets.has(interest.target.id);
          if (manual || missingCoverage || missingTarget) scan();
          else if (interest.refreshCause === "reconnect") {
            if (interest.target) repositories.probe(interest.target.id);
            else await health();
          }
        }
        try { await finished; await delivery; if (failure) throw failure; }
        finally { consumer.stop(); }
      },
    };
  }
}
