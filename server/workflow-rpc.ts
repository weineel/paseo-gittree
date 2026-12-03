import { randomUUID } from "node:crypto";
import type { PluginServerContext, PluginHandlerContext } from "@getpaseo/plugin/server";
import { catalogRpc, workflowPreviewRpc, workflowRunRpc } from "../shared/workflows.ts";
import { previewSchema } from "../shared/workflow-data.ts";
import type { JobTicket } from "../shared/jobs.ts";
import type { RepositoryScopes } from "./scope.ts";
import type { JobService } from "./jobs.ts";
import type { AuthBroker } from "./auth.ts";
import { workspaceDirectory } from "./workspace.ts";
import { previewWorkflow, readWorkflowCatalog, runWorkflow, type PreparedWorkflow } from "./workflows.ts";

export function registerWorkflowHandlers(server: Pick<PluginServerContext, "handle">, scopes: Pick<RepositoryScopes, "resolve">, jobs: JobService, auth: Pick<AuthBroker, "createAuthSession">) {
  const pending = new Map<string, { expires: number; workspaceId: string; repositoryId: string; prepared: PreparedWorkflow }>();
  const started = new Map<string, { workspaceId: string; repositoryId: string; ticket: JobTicket; requiresConfirmation: boolean }>();
  const resolve = async (input: { workspaceId: string; repositoryId: string }, { paseo }: PluginHandlerContext) => scopes.resolve(input.workspaceId, input.repositoryId, await workspaceDirectory(paseo, input.workspaceId));
  const expired = () => new Error("Workflow review or its retained operation expired. Old reviews cannot be run again; refresh and review a new action.");
  const prune = () => {
    for (const [id, item] of pending) if (item.expires <= Date.now()) pending.delete(id);
    // JobService owns the ten-minute completed-job retention policy. Keep a replay mapping
    // for running jobs and for exactly as long as the original capability remains valid.
    for (const [id, item] of started) { try { jobs.get(item.ticket); } catch { started.delete(id); } }
  };
  const replay = (input: { previewId: string; workspaceId: string; repositoryId: string; confirmed: boolean }): JobTicket | undefined => {
    const item = started.get(input.previewId);
    if (!item) return undefined;
    if (item.workspaceId !== input.workspaceId || item.repositoryId !== input.repositoryId) throw new Error("Workflow review belongs to another workspace or repository.");
    if (item.requiresConfirmation && !input.confirmed) throw new Error("Review and confirm the listed Git changes before continuing.");
    try { jobs.get(item.ticket); } catch { started.delete(input.previewId); throw expired(); }
    return { ...item.ticket };
  };
  server.handle(catalogRpc, async (input, context) => readWorkflowCatalog((await resolve(input, context)).path));
  server.handle(workflowPreviewRpc, async (input, context) => {
    prune();
    if (pending.size >= 100) throw new Error("Too many pending workflow reviews. Wait two minutes and retry.");
    const repository = await resolve(input, context);
    const prepared = await previewWorkflow(repository.path, input.action);
    const previewId = randomUUID();
    pending.set(previewId, { expires: Date.now() + 120_000, workspaceId: input.workspaceId, repositoryId: input.repositoryId, prepared });
    return { ...previewSchema.parse(prepared), previewId };
  });
  server.handle(workflowRunRpc, async (input, context) => {
    prune();
    const retained = replay(input);
    if (retained) return retained;
    const item = pending.get(input.previewId);
    if (!item) throw expired();
    if (item.workspaceId !== input.workspaceId || item.repositoryId !== input.repositoryId) throw new Error("Workflow review belongs to another workspace or repository.");
    const repository = await resolve(input, context);
    prune();
    const concurrent = replay(input);
    if (concurrent) return concurrent;
    if (pending.get(input.previewId) !== item || item.expires <= Date.now()) throw expired();
    if (item.prepared.repositoryPath !== repository.path) throw new Error("The reviewed repository identity changed. Refresh and review again.");
    if (item.prepared.confirmations.length && !input.confirmed) throw new Error("Review and confirm the listed Git changes before continuing.");
    if (item.prepared.blockers.length) throw new Error(item.prepared.blockers.join("\n"));
    let ticket: JobTicket;
    ticket = jobs.start(async signal => {
      const session = await auth.createAuthSession(ticket, signal);
      try {
        const result = await runWorkflow(repository.path, item.prepared, { signal: session.signal, gitProcess: session.gitProcess, confirmed: input.confirmed, onStep: progress => jobs.setProgress(ticket, progress) });
        return { type: "workflow", result };
      } finally { await session.close(); }
    });
    // No await separates the consumption, ticket registration and return. Concurrent calls
    // resuming after resolve therefore observe this exact job rather than starting another.
    jobs.bindPreview(ticket, input);
    started.set(input.previewId, { workspaceId: input.workspaceId, repositoryId: input.repositoryId, ticket: { ...ticket }, requiresConfirmation: Boolean(item.prepared.confirmations.length) });
    pending.delete(input.previewId);
    return { ...ticket };
  });
  return () => { pending.clear(); started.clear(); };
}
