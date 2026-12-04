import { z } from "zod";

const target = z.object({ workspaceId: z.string(), repositoryId: z.string(), path: z.string().min(1), repositoryPath: z.string().optional() });
export const diffRequestSchema = z.discriminatedUnion("group", [
  target.extend({ group: z.enum(["index", "worktree"]) }),
  target.extend({ group: z.literal("history"), oid: z.string(), parent: z.string().nullable(), snapshotId: z.string(), fileToken: z.string() }),
]);
export type DiffRequest = z.infer<typeof diffRequestSchema>;
export type HistoryDiffRequest = Extract<DiffRequest, { group: "history" }>;
const sameTarget = (a: DiffRequest, b: DiffRequest) => a.workspaceId === b.workspaceId && a.repositoryId === b.repositoryId && a.path === b.path && a.group === b.group
  && (a.group !== "history" || b.group === "history" && a.fileToken === b.fileToken && a.snapshotId === b.snapshotId);
export { sameTarget };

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
