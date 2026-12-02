import { discoverRepositories } from "./discovery.ts";
import { observeDirectories } from "./refresh.ts";
import { readStatus } from "./status.ts";
import type { ScanState } from "../shared/discovery.ts";
import { redactGitDiagnostic } from "./git-process.ts";

/** A subscription owns its watchers and scan. Reconnection creates a fresh reconciliation. */
export async function watchWorkspace(
  root: string,
  exclusions: string[],
  push: (state: ScanState) => Promise<void>,
  signal: AbortSignal,
) {
  let sequence = 0;
  let requested = true;
  let reason = "opened-or-reconnected";
  let active: Promise<void> | null = null;
  let started = false;
  const warnings = new Map<string, { path: string; kind: string; message: string }>();
  const previous = new Map<string, ScanState["repositories"][number]>();
  const observer = await observeDirectories({
    roots: [root], signal,
    onChange: nextReason => { requested = true; reason = nextReason; if (started) run(); },
    onWarning: warning => { warnings.set(warning.path, { ...warning, kind: "watcher" }); },
    onRecovery: path => { warnings.delete(path); },
  });
  const emit = async (state: Omit<ScanState, "sequence">) => {
    if (!signal.aborted) await push({ ...state, sequence: ++sequence });
  };
  let lastProgress = 0;
  async function reconcile() {
    while (requested && !signal.aborted) {
      requested = false;
      const currentReason = reason;
      const result = await discoverRepositories(root, {
        exclusions, signal,
        onProgress: async progress => {
          if (Date.now() - lastProgress < 100 && progress.phase === "scanning") return;
          lastProgress = Date.now();
          await emit({ root: progress.root, phase: "scanning", complete: false, repositories: progress.repositories.map(repository => ({ ...repository, status: previous.get(repository.id)?.status ?? null, statusError: previous.get(repository.id)?.statusError ?? null })), issues: [...progress.issues, ...warnings.values()], scannedDirectories: progress.scannedDirectories, reason: currentReason });
        },
      });
      if (signal.aborted) return;
      const repositories: ScanState["repositories"] = [];
      for (const repository of result.repositories) {
        if (signal.aborted) return;
        try {
          repositories.push({ ...repository, status: await readStatus(repository.path, { signal }), statusError: null });
        } catch (error) {
          if (signal.aborted) return;
          repositories.push({ ...repository, status: null, statusError: redactGitDiagnostic(error instanceof Error ? error.message : String(error)) });
        }
      }
      await observer.setRoots([root, ...result.repositories.flatMap(repository => [repository.path, repository.gitDirectory, repository.commonDirectory])]);
      if (signal.aborted) return;
      previous.clear();
      for (const repository of repositories) previous.set(repository.id, repository);
      await emit({ root: result.root, phase: "watching", complete: result.complete && repositories.every(repository => repository.status !== null), repositories, issues: [...result.issues, ...warnings.values()], scannedDirectories: result.scannedDirectories, reason: currentReason });
    }
  }
  let failure: unknown;
  let release!: () => void;
  const finished = new Promise<void>(resolve => { release = resolve; });
  function run() {
    if (active || signal.aborted) return;
    active = reconcile().catch(error => { failure = error; release(); }).finally(() => {
      active = null;
      if (requested && !failure && !signal.aborted) run();
    });
  }
  const abort = () => release();
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) release();
  started = true;
  run();
  try {
    await finished;
    if (failure) throw failure;
  } finally {
    observer.close();
    signal.removeEventListener("abort", abort);
    await active;
  }
}
