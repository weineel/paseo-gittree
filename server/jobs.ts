import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { authPromptSchema, jobFindRpc, type JobOrigin, jobCancelRpc, jobReadRpc, jobProgressSchema, jobResultSchema, jobWatch, unavailableJob, type AuthPrompt, type JobProgress, type JobResult, type JobSnapshot, type JobTicket } from "../shared/jobs.ts";
import { operationIssueCode, redactGitDiagnostic } from "./git-process.ts";

interface Job {
  key: string;
  origin?: JobOrigin;
  controller: AbortController;
  started: boolean;
  snapshot: JobSnapshot;
  listeners: Set<(snapshot: JobSnapshot) => void>;
  observerListeners: Set<(count: number) => void>;
  secrets: Set<string>;
  expiry?: ReturnType<typeof setTimeout>;
}
export interface JobServiceOptions { retentionMs?: number; maxJobs?: number }
const cancellation = "Cancelled. Refresh the repository to inspect changes already applied; cancellation does not roll them back.";

class JobUnavailableError extends Error {
  constructor() { super("Git operation is unavailable or access is denied."); }
}

function positive(value: number, name: string) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) throw new Error(`${name} must be a positive bounded integer.`);
  return value;
}

function safeError(value: unknown, secrets: Iterable<string>) {
  let result = redactGitDiagnostic(value instanceof Error ? value.message : String(value));
  for (const secret of secrets) if (secret) result = result.split(secret).join("[REDACTED]");
  return result.slice(0, 16_384);
}

/** Sanitize diagnostic fields only. Git paths, branch names and status are data. */
function safeResult(value: JobResult, secrets: Iterable<string>): JobResult {
  if (value.type === "selection") return value;
  if (value.type === "workflow") return { type: "workflow", result: {
    ...value.result,
    steps: value.result.steps.map(step => ({ ...step, ...(step.message !== undefined ? { message: safeError(step.message, secrets) } : {}) })),
    ...(value.result.error !== undefined ? { error: safeError(value.result.error, secrets) } : {}),
    ...(value.result.statusError !== undefined ? { statusError: safeError(value.result.statusError, secrets) } : {}),
  } };
  if (value.type === "conflict") return { ...value,
    ...(value.results ? { results: value.results.map(result => ({ ...result, ...(result.error !== undefined ? { error: safeError(result.error, secrets) } : {}) })) } : {}),
    ...(value.statusError !== undefined ? { statusError: safeError(value.statusError, secrets) } : {}),
  };
  return {
    ...value,
    results: value.results.map((result) => ({ ...result, ...(result.error !== undefined ? { error: safeError(result.error, secrets) } : {}) })),
    ...(value.statusError !== undefined ? { statusError: safeError(value.statusError, secrets) } : {}),
  };
}

async function deliveryUntilAbort(delivery: Promise<void>, signal: AbortSignal): Promise<void> {
  let onAbort!: () => void;
  const aborted = new Promise<void>((resolve) => { onAbort = resolve; signal.addEventListener("abort", onAbort, { once: true }); });
  try {
    if (signal.aborted) return;
    await Promise.race([delivery, aborted]);
  } finally { signal.removeEventListener("abort", onAbort); }
}

/**
 * Jobs outlive the short start RPC and a client's connection. Tickets are memory-only
 * capabilities, and a watcher ending never cancels the operation it was observing.
 */
export class JobService {
  private readonly jobs = new Map<string, Job>();
  private readonly shutdown = new AbortController();
  private readonly retentionMs: number;
  private readonly maxJobs: number;
  private closed = false;

  constructor(options: JobServiceOptions = {}) {
    this.retentionMs = positive(options.retentionMs ?? 10 * 60_000, "retentionMs");
    this.maxJobs = positive(options.maxJobs ?? 100, "maxJobs");
  }

  start(work: (signal: AbortSignal) => Promise<JobResult>): JobTicket {
    if (this.closed) throw new Error("The Git job service has stopped.");
    this.prune();
    if (this.jobs.size >= this.maxJobs) throw new Error("Too many retained Git operations. Wait for completed results to expire before starting another operation.");
    const id = randomUUID();
    const key = randomBytes(32).toString("base64url");
    const now = Date.now();
    const job: Job = { key, controller: new AbortController(), started: false, listeners: new Set(), observerListeners: new Set(), secrets: new Set([key]), snapshot: { id, status: "running", cancelRequested: false, authPrompt: null, createdAt: now, updatedAt: now } };
    this.jobs.set(id, job);
    // Return the capability before running any Git work, so the start RPC can acknowledge.
    void Promise.resolve().then(async () => {
      if (this.closed || job.controller.signal.aborted) return;
      job.started = true;
      try {
        const result = safeResult(jobResultSchema.parse(await work(job.controller.signal)), job.secrets);
        if (this.closed || this.jobs.get(id) !== job) return;
        this.finish(job, job.controller.signal.aborted ? "cancelled" : "succeeded", result, job.controller.signal.aborted ? cancellation : undefined);
      } catch (error) {
        if (this.closed || this.jobs.get(id) !== job) return;
        const code = job.controller.signal.aborted ? "ABORTED" : operationIssueCode(error);
        this.finish(job, job.controller.signal.aborted ? "cancelled" : "failed", undefined, job.controller.signal.aborted ? `${cancellation}\n${safeError(error, job.secrets)}` : safeError(error, job.secrets), code);
      }
    });
    return { id, key };
  }

  bindPreview(ticket: JobTicket, { workspaceId, repositoryId, previewId }: JobOrigin) {
    this.authorize(ticket).origin = { workspaceId, repositoryId, previewId };
  }

  find(input: JobOrigin): JobTicket | null {
    this.prune();
    for (const [id, job] of this.jobs) {
      const origin = job.origin;
      if (origin && origin.workspaceId === input.workspaceId && origin.repositoryId === input.repositoryId && origin.previewId === input.previewId) return { id, key: job.key };
    }
    return null;
  }

  get(ticket: JobTicket): JobSnapshot {
    return structuredClone(this.authorize(ticket).snapshot);
  }

  read(ticket: JobTicket): JobSnapshot {
    return { ...this.get(ticket), authPrompt: null };
  }

  isObserved(ticket: JobTicket): boolean { return this.authorize(ticket).listeners.size > 0; }

  onObservers(ticket: JobTicket, listener: (count: number) => void): () => void {
    const job = this.authorize(ticket);
    job.observerListeners.add(listener);
    listener(job.listeners.size);
    return () => job.observerListeners.delete(listener);
  }

  addSecret(ticket: JobTicket, secret: string): () => void {
    const job = this.authorize(ticket);
    if (job.snapshot.status !== "running" || job.snapshot.cancelRequested) throw new Error("Secrets belong only to an active operation.");
    if (secret) job.secrets.add(secret);
    return () => { if (secret !== job.key) job.secrets.delete(secret); };
  }

  setPrompt(ticket: JobTicket, prompt: AuthPrompt | null): void {
    const job = this.authorize(ticket);
    if (prompt === null && job.snapshot.authPrompt === null) return;
    if (prompt && (job.snapshot.status !== "running" || job.snapshot.cancelRequested || !job.listeners.size)) throw new Error("Authentication requires an active operation and its current client subscription.");
    job.snapshot = { ...job.snapshot, authPrompt: prompt ? { ...authPromptSchema.parse(prompt), message: safeError(prompt.message, job.secrets) } : null, updatedAt: Date.now() };
    this.publish(job);
  }

  setProgress(ticket: JobTicket, progress: JobProgress): void {
    const job = this.authorize(ticket);
    if (job.snapshot.status !== "running") return;
    const parsed = jobProgressSchema.parse(progress);
    job.snapshot = { ...job.snapshot, progress: { phase: safeError(parsed.phase, job.secrets), steps: parsed.steps.map(step => ({ ...step, ...(step.message !== undefined ? { message: safeError(step.message, job.secrets) } : {}) })) }, updatedAt: Date.now() };
    this.publish(job);
  }

  cancel(ticket: JobTicket): JobSnapshot {
    const job = this.authorize(ticket);
    if (job.snapshot.status !== "running" || job.snapshot.cancelRequested) return structuredClone(job.snapshot);
    job.controller.abort();
    if (!job.started) this.finish(job, "cancelled", undefined, cancellation);
    else {
      job.snapshot = { ...job.snapshot, cancelRequested: true, authPrompt: null, updatedAt: Date.now() };
      this.publish(job);
    }
    return structuredClone(job.snapshot);
  }

  async watch(ticket: JobTicket, push: (snapshot: JobSnapshot) => Promise<void>, signal: AbortSignal): Promise<void> {
    const job = this.authorize(ticket);
    const lifetime = AbortSignal.any([signal, this.shutdown.signal]);
    if (lifetime.aborted) return;
    const queue: JobSnapshot[] = [structuredClone(job.snapshot)];
    let wake: (() => void) | undefined;
    const notify = () => { const waiting = wake; wake = undefined; waiting?.(); };
    const listener = (snapshot: JobSnapshot) => {
      if (snapshot.status === "running" && queue.at(-1)?.status === "running") queue[queue.length - 1] = snapshot;
      else queue.push(snapshot);
      notify();
    };
    job.listeners.add(listener);
    this.observersChanged(job);
    let attached = true;
    const detach = () => {
      if (attached) { attached = false; job.listeners.delete(listener); this.observersChanged(job); }
      notify();
    };
    lifetime.addEventListener("abort", detach, { once: true });
    try {
      while (!lifetime.aborted) {
        if (!queue.length) { await new Promise<void>((resolve) => { wake = resolve; }); continue; }
        const snapshot = queue.shift()!;
        await deliveryUntilAbort(Promise.resolve().then(async () => { if (!lifetime.aborted) await push(snapshot); }), lifetime);
        if (lifetime.aborted || snapshot.status !== "running") return;
      }
    } finally {
      detach();
      lifetime.removeEventListener("abort", detach);
      wake = undefined;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.shutdown.abort();
    for (const job of this.jobs.values()) {
      clearTimeout(job.expiry);
      job.controller.abort();
      job.listeners.clear();
      this.observersChanged(job);
      job.observerListeners.clear();
      job.secrets.clear();
    }
    this.jobs.clear();
  }

  private authorize(ticket: JobTicket): Job {
    this.prune();
    const job = this.jobs.get(ticket.id);
    if (!job || typeof ticket.key !== "string" || Buffer.byteLength(ticket.key) !== Buffer.byteLength(job.key) || !timingSafeEqual(Buffer.from(ticket.key), Buffer.from(job.key))) throw new JobUnavailableError();
    return job;
  }

  private publish(job: Job) {
    for (const listener of job.listeners) listener(structuredClone(job.snapshot));
  }

  private observersChanged(job: Job) {
    if (!job.listeners.size && job.snapshot.authPrompt) job.snapshot = { ...job.snapshot, authPrompt: null, updatedAt: Date.now() };
    for (const listener of job.observerListeners) { try { listener(job.listeners.size); } catch { /* observers cannot break the job lifecycle */ } }
  }

  private finish(job: Job, status: "succeeded" | "failed" | "cancelled", result?: JobResult, error?: string, code?: string) {
    const finishedAt = Date.now();
    job.snapshot = { ...job.snapshot, status, authPrompt: null, cancelRequested: job.controller.signal.aborted, updatedAt: finishedAt, finishedAt, ...(result ? { result } : {}), ...(error ? { error } : {}), ...(code ? { code } : {}) };
    job.secrets.clear();
    this.publish(job);
    clearTimeout(job.expiry);
    job.expiry = setTimeout(() => { this.jobs.delete(job.snapshot.id); job.listeners.clear(); }, this.retentionMs);
    job.expiry.unref?.();
  }

  private prune() {
    const now = Date.now();
    for (const [id, job] of this.jobs) {
      if (job.snapshot.finishedAt !== undefined && now - job.snapshot.finishedAt >= this.retentionMs) {
        clearTimeout(job.expiry);
        job.listeners.clear();
        this.jobs.delete(id);
      }
    }
  }
}

export function registerJobHandlers(server: PluginServerContext, service: JobService): () => void {
  const observe = (read: () => JobSnapshot) => {
    try { return read(); }
    catch (error) { if (error instanceof JobUnavailableError) return unavailableJob; throw error; }
  };
  server.handle(jobWatch, async ({ ticket }, { push, signal }) => {
    if (!ticket) return;
    try { await service.watch(ticket, push, signal); }
    catch (error) { if (error instanceof JobUnavailableError) await push(unavailableJob); else throw error; }
  });
  server.handle(jobCancelRpc, async (ticket) => observe(() => service.cancel(ticket)));
  server.handle(jobFindRpc, async input => service.find(input));
  server.handle(jobReadRpc, async ticket => observe(() => service.read(ticket)));
  return () => service.close();
}
