import { useSubscription } from "@getpaseo/plugin/client";
import { useEffect, useMemo, useRef, useState } from "react";
import { scanWatch, type Repository, type ScanState } from "../shared/discovery.ts";
import { useWorkspaceSession } from "./session-context.tsx";

/** The same binding observes either discovery or one independently verified target. */
export function useRepositories(workspaceId: string, exclusions: string[], target?: { id: string; path?: string }, discover = true) {
  const { session } = useWorkspaceSession();
  const [state, setState] = useState<ScanState | null>(null);
  const [revision, setRevision] = useState(0);
  const failures = useRef(0);
  const known = useRef<Repository[]>([]);
  // SDK 0.18.2 compares subscription input shallowly, including nested values.
  const stableExclusions = useMemo(() => [...exclusions], [JSON.stringify(exclusions)]);
  const stableTarget = useMemo(() => target ? { ...target } : undefined, [target?.id, target?.path]);
  const subscription = useSubscription(scanWatch, { workspaceId, exclusions: stableExclusions, revision, target: stableTarget, discover }, incoming => {
    if (incoming.phase === "watching") { known.current = incoming.repositories; failures.current = 0; }
    else {
      const merged = new Map<string, Repository>(known.current.map(repository => [repository.id, { ...repository, ready: false }]));
      for (const repository of incoming.repositories) merged.set(repository.id, repository);
      known.current = [...merged.values()];
    }
    setState({ ...incoming, repositories: known.current });
    for (const repository of incoming.repositories) session.values.set(`repository:${repository.id}`, repository.path);
    session.record({ id: "scan", source: "Workspace", title: incoming.phase === "watching" ? "Watching local changes" : "Discovering repositories", level: "info", details: [`${incoming.scannedDirectories} directories`, ...incoming.issues.map(issue => `${issue.path}: ${issue.message}`)] });
    for (const repository of incoming.repositories) if (repository.statusError) session.record({ id: `status:${repository.id}`, source: "Repository status", repository: repository.path, title: repository.statusError, level: "error" });
  });
  useEffect(() => {
    if (subscription.status !== "error" && subscription.status !== "closed") return;
    session.record({ id: `connection:${discover ? "workspace" : target?.id}`, source: "Connection", title: subscription.status === "error" ? subscription.error.message : "Read observation closed; reconnecting", level: "warning" });
    const timer = setTimeout(() => setRevision(value => value + 1), Math.min(15000, 1000 * 2 ** Math.min(failures.current++, 4)));
    return () => clearTimeout(timer);
  }, [subscription]);
  const available = subscription.status === "live";
  return { state, available, refresh: () => setRevision(value => value + 1), ready: (repository: Repository) => available && (repository.ready ?? state?.phase === "watching") };
}
