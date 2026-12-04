import { useSubscription } from "@getpaseo/plugin/client";
import { useEffect, useMemo, useRef, useState } from "react";
import { scanWatch, type Repository, type ScanState } from "../shared/discovery.ts";
import { applyWorkspaceUpdate } from "../shared/workspace-updates.ts";
import { useWorkspaceSession } from "./session-context.tsx";

type Target = { id: string; path?: string; file?: string; group?: "index" | "worktree" };
type Options = { summary?: boolean; preferred?: string[]; details?: string[] };

export function useRepositories(workspaceId: string, exclusions: string[], target?: Target, discover = true, options: Options = {}) {
  const { session } = useWorkspaceSession();
  const summaryKey = JSON.stringify(["repository-summaries", exclusions]);
  const cached = discover ? session.values.get(summaryKey) as ScanState | undefined : undefined;
  const [state, setState] = useState<ScanState | null>(() => cached ? {
    ...cached, complete: false, phase: "scanning", repositories: cached.repositories.map(tree => ({ ...tree, ready: false })),
  } : null);
  type Cause = "snapshot" | "manual" | "reconnect";
  const [observation, setObservation] = useState<{ revision: number; refreshCause: Cause }>({ revision: 0, refreshCause: "snapshot" });
  const resubscribe = (refreshCause: Cause) => setObservation(previous => ({ revision: previous.revision + 1, refreshCause }));
  const failures = useRef(0);
  const baseline = useRef<ScanState | null>(null);
  // The SDK uses shallow equality. Keep nested subscription arguments stable.
  const input = useMemo(() => ({ workspaceId, exclusions, ...observation, target, discover, incremental: true, ...options }),
    [workspaceId, JSON.stringify(exclusions), observation, JSON.stringify(target), discover, JSON.stringify(options)]);
  const subscription = useSubscription(scanWatch, input, incoming => {
    const next = applyWorkspaceUpdate(baseline.current, incoming);
    if (!next) { baseline.current = null; resubscribe("snapshot"); return; }
    baseline.current = next;
    let displayed = next;
    if (discover && next.phase === "scanning" && cached) {
      const missing = cached.repositories.filter(old => !next.repositories.some(tree => tree.id === old.id));
      if (missing.length) displayed = { ...next, repositories: [...next.repositories, ...missing.map(old => ({ ...old, ready: false }))].sort((a, b) => a.path.localeCompare(b.path)) };
    }
    if (next.phase === "watching") {
      failures.current = 0;
      if (discover) session.values.set(summaryKey, next);
    }
    setState(displayed);
    for (const repository of incoming.repositories) session.values.set(`repository:${repository.id}`, repository.path);
    if (discover) session.record({ id: "scan", source: { key: "workspace" }, title: { key: next.phase === "watching" ? "watching" : "discovering" }, level: "info", details: [{ quantity: "directories", count: next.scannedDirectories }, ...next.issues.map(issue => `${issue.path}: ${issue.message}`)] });
    for (const repository of incoming.repositories) if (repository.statusError) session.record({ id: `status:${repository.id}`, source: { key: "repositoryStatus" }, repository: repository.path, title: { key: "repositoryStatusFailed" }, level: "error", details: [repository.statusError] });
  });
  useEffect(() => {
    if (subscription.status !== "error" && subscription.status !== "closed") return;
    session.record({ id: `connection:${discover ? "workspace" : target?.id}`, source: { key: "connection" }, title: { key: "reconnecting" }, level: "warning", details: subscription.status === "error" ? [subscription.error.message] : [] });
    const timer = setTimeout(() => resubscribe("reconnect"), Math.min(15000, 1000 * 2 ** Math.min(failures.current++, 4)));
    return () => clearTimeout(timer);
  }, [subscription]);
  const available = subscription.status === "live";
  return { state, available, refresh: () => resubscribe("manual"), ready: (repository: Repository) => available && (repository.ready ?? state?.phase === "watching") };
}
