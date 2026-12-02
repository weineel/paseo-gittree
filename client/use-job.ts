import { useRpc, useSubscription, type PluginSubscriptionState } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import { jobCancelRpc, jobWatch, type JobSnapshot, type JobTicket } from "../shared/jobs.ts";
import { authResponseRpc } from "../shared/auth.ts";

/** A transport error does not mean that the daemon's Git process has stopped. */
export function useTrackedJob() {
  const cancelRpc = useRpc(jobCancelRpc);
  const authResponse = useRpc(authResponseRpc);
  const [ticket, setTicket] = useState<JobTicket | null>(null);
  const [snapshot, setSnapshot] = useState<JobSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const current = useRef<JobTicket | null>(null);
  const pending = useRef<{ resolve(value: JobSnapshot): void; reject(reason: Error): void } | null>(null);
  const locked = useRef(false);
  const live = useRef(true);
  const terminal = useRef(false);
  const failures = useRef(0);
  const observation = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestSubscription = useRef<PluginSubscriptionState | null>(null);
  const previousSubscription = useRef<PluginSubscriptionState | null>(null);
  const clearRetry = () => { if (retryTimer.current !== null) clearTimeout(retryTimer.current); retryTimer.current = null; };
  const clearPrompt = (owner: JobTicket) => {
    setSnapshot(value => value?.id === owner.id && value.authPrompt ? { ...value, authPrompt: null } : value);
    setAuthError(null);
  };
  const receive = (value: JobSnapshot, fromWatch: boolean) => {
    if (!live.current || value.id !== current.current?.id || terminal.current) return;
    if (fromWatch) { clearRetry(); failures.current = 0; setConnectionError(null); setAuthError(null); }
    // A cancel response can report progress, but does not repair a closed watcher.
    // Only a fresh watch event may display another authentication prompt.
    setSnapshot(fromWatch ? value : { ...value, authPrompt: null });
    if (value.status !== "running") {
      terminal.current = true; clearRetry();
      pending.current?.resolve(value); pending.current = null;
    }
  };
  const subscription = useSubscription(jobWatch, { ticket, revision }, value => receive(value, true));
  latestSubscription.current = subscription;
  useEffect(() => {
    // This effect follows the SDK's input-binding effect. Its rendered state may
    // still belong to the released ticket, even if it changed while start awaited.
    previousSubscription.current = subscription;
  }, [ticket, revision]);
  useEffect(() => {
    const owner = current.current;
    if (!owner || !pending.current || terminal.current || !live.current) return;
    // On a new ticket/revision, SDK 0.18.2 first returns the previous read's state.
    // Never attribute its unavailable/error object to the newly assigned ticket.
    if (subscription === previousSubscription.current) return;
    previousSubscription.current = null;
    if (subscription.status !== "error" && subscription.status !== "closed") return;
    clearPrompt(owner);
    if (subscription.status === "error" && /Git operation is unavailable or access is denied/.test(subscription.error.message)) {
      terminal.current = true; clearRetry();
      pending.current?.reject(new Error(`${subscription.error.message} Check the repository's actual state before retrying.`));
      pending.current = null;
      return;
    }
    setConnectionError(subscription.status === "error" ? subscription.error.message : "The Git operation observation connection closed. Reconnecting without restarting the operation; its actual result is not yet known.");
    const epoch = observation.current;
    const delay = [1000, 2000, 4000, 8000, 15000][Math.min(failures.current++, 4)]!;
    const timer = setTimeout(() => {
      if (!live.current || current.current !== owner || !pending.current || terminal.current || observation.current !== epoch) return;
      retryTimer.current = null;
      previousSubscription.current = latestSubscription.current;
      observation.current++;
      setRevision(value => value + 1); // Re-subscribe only jobs.watch with the same capability.
    }, delay);
    retryTimer.current = timer;
    return () => { clearTimeout(timer); if (retryTimer.current === timer) retryTimer.current = null; };
  }, [subscription]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      observation.current++; clearRetry();
      pending.current?.reject(new Error("This client closed while the Git operation may still be running. Check the repository's actual state before retrying."));
      pending.current = null;
    };
  }, []);

  const run = async (start: () => Promise<JobTicket>): Promise<JobSnapshot> => {
    if (locked.current) throw new Error("A Git operation is already running in this view.");
    locked.current = true;
    terminal.current = false; failures.current = 0; observation.current++; clearRetry();
    setBusy(true); setSnapshot(null); setCancelError(null); setAuthError(null); setConnectionError(null);
    try {
      const next = await start();
      if (!live.current) throw new Error("The operation was started on the daemon; check its actual state before retrying.");
      current.current = next;
      return await new Promise<JobSnapshot>((resolve, reject) => {
        pending.current = { resolve, reject };
        previousSubscription.current = latestSubscription.current;
        setTicket(next);
      });
    } finally {
      observation.current++; clearRetry();
      locked.current = false;
      current.current = null;
      if (live.current) { setTicket(null); setBusy(false); }
    }
  };
  const cancel = async () => {
    const value = current.current;
    if (!value) return;
    setCancelError(null);
    try {
      const next = await cancelRpc(value);
      if (live.current && current.current === value) receive(next, false);
    } catch (reason) { if (live.current && current.current === value) setCancelError(String(reason instanceof Error ? reason.message : reason)); }
  };
  const respond = async (promptId: string, answer: string | null) => {
    const owner = current.current;
    if (!owner) throw new Error("The authentication request has ended.");
    setAuthError(null);
    try { await authResponse({ ticket: owner, promptId, answer }); }
    catch (reason) { const message = String(reason instanceof Error ? reason.message : reason); if (live.current && current.current === owner) setAuthError(message); throw new Error(message); }
  };
  const retry = () => {
    const owner = current.current;
    if (!owner || !pending.current || terminal.current || !live.current) return;
    clearRetry(); clearPrompt(owner); observation.current++;
    previousSubscription.current = latestSubscription.current;
    setRevision(value => value + 1);
  };
  return { run, busy, snapshot, cancel, respond, authError, canCancel: ticket !== null && !snapshot?.cancelRequested, retry, connectionError: busy && ticket ? connectionError : null, cancelError };
}
