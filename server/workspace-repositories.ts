import { lstat } from "node:fs/promises";
import { relative, isAbsolute, dirname, sep } from "node:path";
import { discoverRepositories, type DiscoveryOptions } from "./discovery.ts";
import { observeDirectories, type DirectoryObservation, type PathChange } from "./refresh.ts";
import { readStatus } from "./status.ts";
import { RepositoryScopes } from "./scope.ts";
import { redactGitDiagnostic } from "./git-process.ts";
import type { Repository, ScanState } from "../shared/discovery.ts";

type Interest = { workspaceId: string; root: string; exclusions: string[]; revision: number; discover?: boolean; target?: { id: string; path?: string } };
type Dependencies = { discover: typeof discoverRepositories; status: typeof readStatus; observe: typeof observeDirectories; discoveryOptions?: DiscoveryOptions };
const inside = (root: string, path: string) => { const suffix = relative(root, path); return suffix === "" || (!isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(`..${sep}`)); };
const diagnostic = (error: unknown) => redactGitDiagnostic(String(error instanceof Error ? error.message : error));

/** Daemon-owned discovery and per-worktree reads, shared by all live consumers. */
export class WorkspaceRepositories {
  private readonly workspaces = new Map<string, ReturnType<WorkspaceRepositories["create"]>>();
  private readonly known = new Map<string, Map<string, Repository>>();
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
  async close() { await Promise.all([...this.workspaces.values()].map(workspace => workspace.close())); this.workspaces.clear(); this.scopes.close(); }

  private create(initial: Interest, key: string) {
    const controller = new AbortController();
    const lease = this.scopes.open(initial.workspaceId, initial.root, initial.exclusions);
    const cache = this.known.get(key) ?? new Map<string, Repository>();
    this.known.set(key, cache);
    const repositories = new Map<string, Repository>();
    const directories = new Set<string>();
    const references = new Map<string, number>();
    const generations = new Map<string, number>();
    const queue = new Set<string>();
    const reading = new Set<string>();
    const idleWaiters = new Set<() => void>();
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
    const cycleReads = new Map<string, number>();
    const warnings = new Map<string, { path: string; kind: string; message: string }>();
    const wantsAll = () => [...consumers].some(consumer => consumer.interest.discover !== false);
    const wanted = (id: string) => wantsAll() || [...consumers].some(consumer => consumer.interest.target?.id === id);
    const publish = () => {
      if (closed) return;
      const values = [...repositories.values()].sort((a, b) => a.path.localeCompare(b.path));
      lease.update(values.filter(repository => repository.ready));
      const snapshot = { ...state, repositories: values, complete: state.phase === "watching" && state.complete && !warnings.size && values.filter(repository => wanted(repository.id)).every(repository => repository.ready), issues: [...state.issues.filter(issue => issue.kind !== "watcher"), ...warnings.values()] };
      for (const consumer of consumers) consumer.emit({ ...snapshot, repositories: consumer.interest.discover === false ? values.filter(repository => repository.id === consumer.interest.target?.id) : values });
    };
    const settle = () => { if (!reading.size && !queue.size) { idleWaiters.forEach(resolve => resolve()); idleWaiters.clear(); } };
    const drain = () => {
      if (closed) return;
      for (const id of queue) {
        if (reading.size >= 4) break;
        if (reading.has(id)) continue;
        queue.delete(id); const repository = repositories.get(id);
        if (!repository || !wanted(id)) continue;
        const generation = generations.get(id) ?? 0;
        reading.add(id);
        void this.dependencies.status(repository.path, { signal: controller.signal, references: false }).then(status => {
          if (closed || generation !== generations.get(id) || repositories.get(id)?.gitDirectory !== repository.gitDirectory) return;
          const next = { ...repository, status: { ...status, referencesFingerprint: String(references.get(id) ?? 0) }, statusError: null, ready: true };
          repositories.set(id, next); cache.set(id, next); publish();
        }, error => {
          if (!closed && generation === generations.get(id)) { repositories.set(id, { ...repository, ready: false, statusError: diagnostic(error) }); publish(); }
        }).finally(() => { reading.delete(id); drain(); settle(); });
      }
      settle();
    };
    const invalidate = (id: string, refs = false) => {
      generations.set(id, (generations.get(id) ?? 0) + 1);
      if (refs) references.set(id, (references.get(id) ?? 0) + 1);
      queue.add(id); drain();
    };
    const idle = () => !reading.size && !queue.size ? Promise.resolve() : new Promise<void>(resolve => idleWaiters.add(resolve));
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
          const paths = [...new Set(targets.flatMap(target => target.path ?? cache.get(target.id)?.path ?? []))];
          const onlyTargets = !wantsAll() && targets.length > 0 && paths.length === targets.length;
          state = { ...state, phase: "scanning", complete: false }; publish();
          const accept = (found: readonly Omit<Repository, "status" | "statusError">[]) => {
            for (const identity of found) {
              const old = repositories.get(identity.id);
              if (!old || old.gitDirectory !== identity.gitDirectory || old.commonDirectory !== identity.commonDirectory) {
                repositories.set(identity.id, { ...identity, status: null, statusError: null, ready: false });
              }
              if (wanted(identity.id) && (!subtrees || subtrees.some(path => inside(path, identity.path)) || !old?.ready) && cycleReads.get(identity.id) !== currentCycle) { cycleReads.set(identity.id, currentCycle); invalidate(identity.id); }
            }
          };
          const result = await this.dependencies.discover(initial.root, {
            ...this.dependencies.discoveryOptions, exclusions: initial.exclusions, signal: controller.signal, priorityPaths: paths, onlyTargets, subtrees,
            onDirectory: path => directories.add(path),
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
            for (const [id, repository] of repositories) if (!found.has(id) && (!onlyTargets || wanted(id)) && (!subtrees || subtrees.some(path => inside(path, repository.path)))) { repositories.delete(id); cache.delete(id); generations.set(id, (generations.get(id) ?? 0) + 1); }
          }
          fullDiscovered ||= !onlyTargets && !subtrees;
          const issues = subtrees ? [...previous.issues.filter(issue => !subtrees.some(path => inside(path, issue.path))), ...result.issues] : result.issues;
          state = { ...state, root: result.root, scannedDirectories: subtrees ? previous.scannedDirectories : result.scannedDirectories, issues, complete: result.complete && (!subtrees || fullDiscovered && !issues.some(issue => issue.kind === "git" || issue.kind === "unreadable")) };
          await idle();
          if (closed) break;
          state = { ...state, phase: "watching", reason: currentReason }; publish();
          await observer?.setRoots(roots());
        }
      })().catch(error => { if (!closed) for (const consumer of [...consumers]) consumer.stop(error); }).finally(() => { discovery = null; if (requested && !closed) scan(); });
    };
    const change = async (reason: string, paths: readonly PathChange[]) => {
      if (closed) return;
      state = { ...state, reason };
      pendingReason = reason;
      if (reason !== "filesystem" || !paths.length) { scan(); return; }
      const structural = new Set<string>();
      const affected = new Map<string, boolean>();
      for (const change of paths) {
        const path = change.path;
        const metadata = [...repositories.values()].filter(repository => inside(repository.gitDirectory, path) || inside(repository.commonDirectory, path));
        if (metadata.length) {
          if (path.endsWith(".lock")) continue;
          for (const repository of metadata) {
            const index = path === `${repository.gitDirectory}${sep}index`;
            affected.set(repository.id, (affected.get(repository.id) ?? false) || !index);
          }
          for (const repository of metadata) if (path === repository.gitDirectory || path === repository.commonDirectory) structural.add(repository.path);
          continue;
        }
        const owners = [...repositories.values()].filter(repository => inside(repository.path, path)).sort((a, b) => b.path.length - a.path.length);
        if (owners[0]) {
          affected.set(owners[0].id, affected.get(owners[0].id) ?? false);
          for (const parent of owners.slice(1)) if (parent.status?.changes.some(item => item.submodule && inside(`${parent.path}${sep}${item.path}`, path))) affected.set(parent.id, false);
        }
        const segments = path.split(sep), marker = segments.findIndex(part => part.toLowerCase() === ".git");
        if (marker >= 0) structural.add(segments.slice(0, marker).join(sep) || sep);
        else {
          try { if ((await lstat(path)).isDirectory()) structural.add(path); }
          catch { if (directories.has(path)) structural.add(dirname(path)); }
        }
      }
      for (const [id, refs] of affected) invalidate(id, refs);
      if (structural.size && wantsAll()) {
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
    const start = this.dependencies.observe({ roots: [initial.root], signal: controller.signal,
      onChange: (reason, paths) => { void change(reason, paths).catch(error => { if (!closed) { warnings.set(initial.root, { path: initial.root, kind: "watcher", message: diagnostic(error) }); scan(); } }); },
      onWarning: warning => { warnings.set(warning.path, { ...warning, kind: "watcher" }); publish(); },
      onRecovery: path => { warnings.delete(path); publish(); },
    }).then(value => { observer = value; if (closed) value.close(); else scan(); });
    const close = async () => {
      if (!closed) { closed = true; controller.abort(); observer?.close(); lease.close(); queue.clear(); settle(); for (const consumer of [...consumers]) consumer.stop(); }
      await start; await discovery; await idle();
    };
    return {
      active: () => consumers.size > 0,
      close,
      attach: async (interest: Interest, push: (state: ScanState) => Promise<void>, signal: AbortSignal) => {
        const first = consumers.size === 0;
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
              while (pending && !stopped && !signal.aborted) { const value = pending; pending = null; await Promise.race([push({ ...value, sequence: ++sequence }), finished]); }
            })().catch(error => consumer.stop(error)).finally(() => { sending = false; if (pending && !stopped && !signal.aborted) consumer.emit(pending); });
          },
          stop(error) { if (stopped) return; stopped = true; failure = error; consumers.delete(consumer); signal.removeEventListener("abort", abort); resolve(); },
        };
        const abort = () => consumer.stop();
        consumers.add(consumer); signal.addEventListener("abort", abort, { once: true });
        publish();
        await start;
        if (!closed && !first && (interest.revision > 0 || interest.discover !== false && !fullDiscovered && !scanningAll || interest.target && !repositories.get(interest.target.id)?.ready && !scanningTargets.has(interest.target.id))) scan();
        try { await finished; await delivery; if (failure) throw failure; }
        finally { consumer.stop(); }
      },
    };
  }
}
