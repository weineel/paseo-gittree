import { useMemo, useSyncExternalStore } from "react";
import { useWorkspaceSession } from "./session-context.tsx";
import type { LogText } from "./workspace-session.ts";

/** Views attach to session-owned operations; unmounting never loses a ticket. */
export function useTrackedJob(key: string, source: LogText, repository?: string) {
  const { runtime, hostId, workspaceId } = useWorkspaceSession();
  const operation = useMemo(() => runtime.operation(hostId, workspaceId, key, source, repository), [runtime, hostId, workspaceId, key]);
  const state = useSyncExternalStore(operation.subscribe, operation.snapshot);
  return { ...state, run: operation.run, cancel: operation.cancel, respond: operation.respond, retry: operation.retry, canCancel: operation.canCancel };
}
