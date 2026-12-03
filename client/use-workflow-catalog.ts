import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import type { Repository } from "../shared/discovery.ts";
import type { WorkflowCatalog } from "../shared/workflow-data.ts";
import { catalogRpc } from "../shared/workflows.ts";

/** Ref/config data is demand-read; file saves do not invalidate this read. */
export function useWorkflowCatalog(workspaceId: string, repository: Repository, available: boolean, active: boolean) {
  const read = useRpc(catalogRpc);
  const key = JSON.stringify([workspaceId, repository.id, repository.gitDirectory, repository.commonDirectory, repository.status?.referencesFingerprint ?? repository.status?.fingerprint]);
  const [state, setState] = useState<{ key: string; value: WorkflowCatalog | null; loading: boolean; error: string | null }>({ key, value: null, loading: false, error: null });
  const slot = useRef<{ key: string; value: WorkflowCatalog | null; promise: Promise<WorkflowCatalog> | null }>({ key, value: null, promise: null });
  const mounted = useRef(true), epoch = useRef(0);
  if (slot.current.key !== key) { slot.current = { key, value: null, promise: null }; epoch.current++; }
  const load = (force = false): Promise<WorkflowCatalog> => {
    if (!available || !repository.status) return Promise.reject(new Error("Repository has not been verified for this connection."));
    if (!force && slot.current.value) return Promise.resolve(slot.current.value);
    if (slot.current.promise) return slot.current.promise;
    const readKey = slot.current.key;
    const request = ++epoch.current;
    setState(previous => ({ ...previous, key: readKey, loading: true, error: null }));
    const promise = read({ workspaceId, repositoryId: repository.id }).then(value => {
      if (request === epoch.current && slot.current.key === readKey) {
        slot.current.value = value;
        if (mounted.current) setState({ key: readKey, value, loading: false, error: null });
      }
      return value;
    }, reason => {
      if (request === epoch.current && mounted.current) setState(previous => ({ ...previous, key: readKey, loading: false, error: String(reason instanceof Error ? reason.message : reason) }));
      throw reason;
    }).finally(() => { if (slot.current.promise === promise) slot.current.promise = null; });
    slot.current.promise = promise;
    return promise;
  };
  useEffect(() => { if (active && available && repository.status) void load().catch(() => {}); }, [key, active, available]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const invalidate = () => { slot.current.value = null; if (active) void load(true).catch(() => {}); };
  return { catalog: state.value, loading: state.loading && state.key === key, error: state.error, ready: available && state.key === key && !!slot.current.value && !state.loading && !state.error, load, invalidate, refresh: () => load(true) };
}
