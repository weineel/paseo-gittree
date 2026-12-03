import type { DiffRequest } from "./diff-panel.tsx";

export interface SourceScan { available: boolean; repositories: { id: string; path: string }[] }

/** The public SDK opens a contribution, while this store selects its file. */
export function createDiffNavigation() {
  const requests = new Map<string, DiffRequest>();
  const revisions = new Map<string, number>();
  const busy = new Set<string>();
  const listeners = new Set<() => void>();
  const sources = new Map<string, Map<object, SourceScan>>();
  const scans = new Map<string, SourceScan>();
  const key = (hostId: string, workspaceId: string) => JSON.stringify([hostId, workspaceId]);
  const updateScan = (id: string) => {
    const values = [...(sources.get(id)?.values() ?? [])];
    const next = values.find(value => value.available) ?? values.at(-1);
    if (next) scans.set(id, next); else { scans.delete(id); sources.delete(id); }
    listeners.forEach(listener => listener());
  };
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    get(hostId: string, workspaceId: string) { return requests.get(key(hostId, workspaceId)) ?? null; },
    revision(hostId: string, workspaceId: string) { return revisions.get(key(hostId, workspaceId)) ?? 0; },
    source(hostId: string, workspaceId: string) { return scans.get(key(hostId, workspaceId)) ?? null; },
    publishSource(hostId: string, workspaceId: string, owner: object, scan: SourceScan) {
      const id = key(hostId, workspaceId);
      if (!sources.has(id)) sources.set(id, new Map());
      sources.get(id)!.set(owner, scan);
      updateScan(id);
    },
    removeSource(hostId: string, workspaceId: string, owner: object) {
      const id = key(hostId, workspaceId);
      sources.get(id)?.delete(owner);
      updateScan(id);
    },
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
