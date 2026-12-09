import type { PluginClientContext } from "@getpaseo/plugin/client";
import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode, type SetStateAction } from "react";
import { createWorkspaceSessions, type LogText, type WorkspaceSession } from "./workspace-session.ts";
import { TrackedOperation } from "./tracked-operation.ts";

export function createClientSession(client: PluginClientContext) {
  const workspace = createWorkspaceSessions();
  const operations = new Map<string, TrackedOperation>();
  return {
    workspace,
    composers: client.composers.bind(client),
    openLog(hostId: string, workspaceId: string) { workspace(hostId, workspaceId).reveal(); client.openPanel("source-control", { workspaceId }); },
    operation(hostId: string, workspaceId: string, key: string, source: LogText, repository?: string) {
      const id = JSON.stringify([hostId, workspaceId, key]);
      if (!operations.has(id)) operations.set(id, new TrackedOperation(client, workspace(hostId, workspaceId), source, repository));
      return operations.get(id)!;
    },
    close() { operations.forEach(operation => operation.dispose()); operations.clear(); },
  };
}
type Runtime = ReturnType<typeof createClientSession>;
const Context = createContext<{ runtime: Runtime; hostId: string; workspaceId: string; session: WorkspaceSession } | null>(null);
export function SessionProvider({ runtime, hostId, workspaceId, children }: { runtime: Runtime; hostId: string; workspaceId: string; children: ReactNode }) {
  const value = useMemo(() => ({ runtime, hostId, workspaceId, session: runtime.workspace(hostId, workspaceId) }), [runtime, hostId, workspaceId]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useWorkspaceSession() { const value = useContext(Context); if (!value) throw new Error("GitTree views require their client session."); return value; }
export function useLogSnapshot() { const { session } = useWorkspaceSession(); return useSyncExternalStore(session.subscribe, session.snapshot); }
export function useSessionState<T>(key: string, initial: T): [T, (next: SetStateAction<T>) => void] {
  const { session } = useWorkspaceSession();
  const slot = useMemo(() => session.retain(key, () => {
    let value = initial; const listeners = new Set<() => void>();
    return { read: () => value, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, write: (next: SetStateAction<T>) => { value = typeof next === "function" ? (next as (value: T) => T)(value) : next; listeners.forEach(listener => listener()); } };
  }), [session, key]);
  return [useSyncExternalStore(slot.subscribe, slot.read), slot.write];
}
