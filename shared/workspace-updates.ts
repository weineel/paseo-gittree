import type { Repository, ScanState } from "./discovery.ts";

/** Diff complete states only at delivery time, relative to what this subscriber received. */
export function workspaceDelivery(incremental: boolean, summary: boolean) {
  let previous: Map<string, Repository> | undefined;
  return (snapshot: Omit<ScanState, "sequence">, sequence: number): ScanState => {
    const current = new Map(snapshot.repositories.map(tree => [tree.id, tree]));
    const base = previous;
    previous = current;
    const patch = incremental && !!base;
    const repositories = snapshot.repositories.filter(tree => !patch || base.get(tree.id) !== tree).map(tree => {
      if (!summary || !tree.status) return tree;
      return { ...tree, changeCount: tree.status.changes.length, status: { ...tree.status, changes: [] } };
    });
    return { ...snapshot, sequence, repositories, ...(patch ? { baseSequence: sequence - 1, removed: [...base.keys()].filter(id => !current.has(id)) } : {}) };
  };
}

/** A missing base requires a new subscription snapshot. */
export function applyWorkspaceUpdate(previous: ScanState | null, event: ScanState): ScanState | null {
  if (event.baseSequence === undefined) return event;
  if (!previous || previous.sequence !== event.baseSequence || previous.root !== event.root) return null;
  if (!event.repositories.length && !event.removed?.length) return { ...event, repositories: previous.repositories };
  const trees = new Map(previous.repositories.map(tree => [tree.id, tree]));
  for (const id of event.removed ?? []) trees.delete(id);
  for (const tree of event.repositories) trees.set(tree.id, tree);
  return { ...event, repositories: [...trees.values()].sort((a, b) => a.path.localeCompare(b.path)) };
}
