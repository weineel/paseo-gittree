import type { DiffRequest } from "./diff-panel.tsx";

/** The public SDK opens a contribution, while this store selects its file. */
export function createDiffNavigation() {
  const requests = new Map<string, DiffRequest>();
  const revisions = new Map<string, number>();
  const busy = new Set<string>();
  const listeners = new Set<() => void>();
  const key = (hostId: string, workspaceId: string) => JSON.stringify([hostId, workspaceId]);
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    get(hostId: string, workspaceId: string) { return requests.get(key(hostId, workspaceId)) ?? null; },
    revision(hostId: string, workspaceId: string) { return revisions.get(key(hostId, workspaceId)) ?? 0; },
    select(hostId: string, request: DiffRequest) {
      const id = key(hostId, request.workspaceId);
      if (busy.has(id)) return false;
      requests.set(id, { ...request });
      revisions.set(id, (revisions.get(id) ?? 0) + 1);
      listeners.forEach(listener => listener());
      return true;
    },
    setBusy(hostId: string, workspaceId: string, value: boolean) {
      const id = key(hostId, workspaceId);
      if (value) busy.add(id); else busy.delete(id);
    },
  };
}
