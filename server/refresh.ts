import { watch, type WatchEventType } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve, relative, sep } from "node:path";

export type RefreshReason = "filesystem" | "reconcile" | "watch-error";
export interface PathChange { root: string; path: string; event: WatchEventType }

export interface WatchWarning {
  path: string;
  message: string;
}

/** The small part of FSWatcher needed here also permits controlled failure tests. */
export interface DirectoryWatch {
  on(event: "error", listener: (error: Error) => void): unknown;
  removeListener(event: "error", listener: (error: Error) => void): unknown;
  close(): void;
}

export type WatchFactory = (
  directory: string,
  options: { recursive: true; persistent: false },
  listener: (event: WatchEventType, filename: string | Buffer | null) => void,
) => DirectoryWatch;

export interface ObserveDirectoriesOptions {
  roots: string[];
  signal?: AbortSignal;
  onChange: (reason: RefreshReason, paths: readonly PathChange[]) => void;
  onWarning: (warning: WatchWarning) => void;
  /** Clears an earlier warning using exactly the path passed to onWarning. */
  onRecovery?: (path: string) => void;
  reconcileMs?: number;
  debounceMs?: number;
  /** A sustained stream of writes still produces a refresh at this interval. */
  maxWaitMs?: number;
  watchFactory?: WatchFactory;
}

export interface DirectoryObservation {
  /** Waits until the latest roots have been resolved and their watches installed. */
  setRoots(roots: string[]): Promise<void>;
  /** Use after reconnect and for manual refresh; retries unavailable watches too. */
  reconcile(): Promise<void>;
  close(): void;
}

interface ActiveWatch {
  handle: DirectoryWatch;
  onError: (error: Error) => void;
}

function positiveMilliseconds(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) {
    throw new Error(`${name} must be a positive timer interval.`);
  }
  return value;
}

/**
 * Observes local files only. The caller owns discovery and state reads; periodic
 * reconciliation never fetches Git remotes. No Git paths are filtered, so index,
 * HEAD, refs, nested repository creation and deletion all invalidate local state.
 */
export async function observeDirectories(options: ObserveDirectoriesOptions): Promise<DirectoryObservation> {
  const debounceMs = positiveMilliseconds(options.debounceMs ?? 100, "debounceMs");
  const maxWaitMs = positiveMilliseconds(options.maxWaitMs ?? Math.max(1_000, debounceMs), "maxWaitMs");
  const reconcileMs = positiveMilliseconds(options.reconcileMs ?? 15_000, "reconcileMs");
  if (maxWaitMs < debounceMs) throw new Error("maxWaitMs must be at least debounceMs.");
  const createWatch: WatchFactory = options.watchFactory ?? ((directory, settings, listener) => watch(directory, settings, listener));
  const watches = new Map<string, ActiveWatch>();
  const warnings = new Map<string, string>();
  const missingRoots = new Set<string>();
  const retries = new Map<string, { attempts: number; after: number }>();
  const failed = (path: string, message: string) => {
    const attempts = (retries.get(path)?.attempts ?? 0) + 1;
    retries.set(path, { attempts, after: Date.now() + Math.min(60_000, 1000 * 2 ** Math.min(6, attempts - 1)) });
    if (!warnings.has(path)) schedule("watch-error");
    warn(path, message);
  };
  let desiredRoots: string[] = [];
  let version = 0;
  let closed = false;
  let pendingReason: RefreshReason | undefined;
  const pendingPaths = new Map<string, PathChange>();
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let maxWaitTimer: ReturnType<typeof setTimeout> | undefined;
  let interval: ReturnType<typeof setInterval> | undefined;

  const warn = (path: string, message: string) => {
    if (closed || warnings.get(path) === message) return;
    warnings.set(path, message);
    options.onWarning({ path, message });
  };

  const recover = (path: string) => {
    if (closed || !warnings.delete(path)) return;
    options.onRecovery?.(path);
  };

  const clearPending = () => {
    clearTimeout(debounceTimer);
    clearTimeout(maxWaitTimer);
    debounceTimer = undefined;
    maxWaitTimer = undefined;
    pendingReason = undefined;
    pendingPaths.clear();
  };

  const flush = () => {
    const reason = pendingReason;
    const paths = [...pendingPaths.values()];
    clearPending();
    if (!closed && reason) options.onChange(reason, paths);
  };

  const schedule = (reason: RefreshReason) => {
    if (closed) return;
    const priority = { filesystem: 0, reconcile: 1, "watch-error": 2 };
    if (!pendingReason || priority[reason] > priority[pendingReason]) pendingReason = reason;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(flush, debounceMs);
    debounceTimer.unref?.();
    if (!maxWaitTimer) {
      maxWaitTimer = setTimeout(flush, maxWaitMs);
      maxWaitTimer.unref?.();
    }
  };

  const release = (path: string) => {
    const current = watches.get(path);
    if (!current) return;
    // Drop ownership before closing, so an already queued callback is ignored.
    watches.delete(path);
    current.handle.removeListener("error", current.onError);
    current.handle.close();
  };

  const synchronizeRoots = async (force = false) => {
    const currentVersion = version;
    const requested = [...desiredRoots];
    const resolved = await Promise.all(requested.map(async (path) => {
      try {
        if (!isAbsolute(path)) throw new Error("An absolute directory is required; no fallback was used.");
        const canonical = await realpath(path);
        if (!(await stat(canonical)).isDirectory()) throw new Error("The path is not a directory.");
        return { path, canonical };
      } catch (error) {
        return { path, error: error instanceof Error ? error.message : String(error) };
      }
    }));
    if (closed || currentVersion !== version) return;
    const allRoots = [...new Set(resolved.flatMap((root) => root.canonical ? [root.canonical] : []))];
    const canonicalRoots = new Set(allRoots.filter(path => !allRoots.some(parent => parent !== path && path.startsWith(`${parent}${sep}`))));
    const warningPaths = new Set([...requested, ...canonicalRoots]);
    for (const path of warnings.keys()) if (!warningPaths.has(path)) recover(path);
    for (const path of watches.keys()) if (!canonicalRoots.has(path)) release(path);
    for (const root of resolved) {
      if (root.error !== undefined) missingRoots.add(root.path);
      else if (missingRoots.delete(root.path)) retries.delete(root.path);
      if (root.error !== undefined && (force || Date.now() >= (retries.get(root.path)?.after ?? 0))) {
        failed(root.path, `Filesystem watching is limited: ${root.error}. Periodic local reconciliation will retry.`);
      }
    }

    for (const path of canonicalRoots) {
      if (closed || currentVersion !== version) return;
      if (watches.has(path)) {
        recover(path);
        // An unavailable input alias may recover to an already watched root.
        for (const root of resolved) if (root.canonical === path && root.path !== path) recover(root.path);
        continue;
      }
      if (!force && Date.now() < (retries.get(path)?.after ?? 0)) continue;
      try {
        let current: ActiveWatch;
        const handle = createWatch(path, { recursive: true, persistent: false }, (event, filename) => {
          if (closed || watches.get(path) !== current) return;
          if (event === "rename" && filename == null) {
            warn(path, "A filesystem rename event omitted its path; watching may be incomplete. Recalibrating local state.");
            schedule("watch-error");
            void synchronizeRoots();
          } else {
            if (filename !== null) {
              const changed = resolve(path, filename.toString());
              const suffix = relative(path, changed);
              if (isAbsolute(suffix) || suffix === ".." || suffix.startsWith(`..${sep}`)) { schedule("watch-error"); return; }
              pendingPaths.set(changed, { root: path, path: changed, event });
            }
            schedule("filesystem");
          }
        });
        const onError = (error: Error) => {
          if (closed || watches.get(path) !== current) return;
          release(path);
          failed(path, `Filesystem watching failed: ${error.message}. Recalibrating; periodic local reconciliation will retry.`);
        };
        current = { handle, onError };
        watches.set(path, current);
        // Keep the retry exponent until a healthy tick observes this handle surviving.
        handle.on("error", onError);
        recover(path);
        for (const root of resolved) if (root.canonical === path) recover(root.path);
      } catch (error) {
        release(path);
        const message = error instanceof Error ? error.message : String(error);
        failed(path, `Recursive filesystem watching is unavailable: ${message}. Periodic local reconciliation remains active.`);
      }
    }
    for (const path of retries.keys()) if (!warningPaths.has(path)) retries.delete(path);
    for (const path of missingRoots) if (!warningPaths.has(path)) missingRoots.delete(path);
  };

  const service: DirectoryObservation = {
    async setRoots(roots) {
      if (closed) return;
      desiredRoots = [...new Set(roots)];
      version += 1;
      await synchronizeRoots();
    },
    async reconcile() {
      if (closed) return;
      await synchronizeRoots(true);
      schedule("reconcile");
    },
    close() {
      if (closed) return;
      closed = true;
      version += 1;
      clearPending();
      clearInterval(interval);
      interval = undefined;
      for (const path of watches.keys()) release(path);
      warnings.clear(); retries.clear(); missingRoots.clear();
      desiredRoots = [];
      options.signal?.removeEventListener("abort", service.close);
    },
  };

  options.signal?.addEventListener("abort", service.close, { once: true });
  if (options.signal?.aborted) service.close();
  await service.setRoots(options.roots);
  if (!closed) {
    interval = setInterval(() => {
      for (const path of watches.keys()) retries.delete(path);
      void synchronizeRoots().then(() => { if (!closed) schedule("reconcile"); });
    }, reconcileMs);
    interval.unref?.();
  }
  return service;
}
