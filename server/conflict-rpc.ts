import { createHash, randomUUID } from "node:crypto";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { conflictFindRpc, conflictDeleteRpc, conflictReadRpc, conflictSaveRpc, resolutionApplyRpc, resolutionPreviewRpc } from "../shared/conflicts.ts";
import { applyResolution, deleteConflict, previewResolution, readConflict, saveConflict, type ResolutionPlan } from "./conflicts.ts";
import type { RepositoryScopes } from "./scope.ts";
import type { JobService } from "./jobs.ts";
import type { JobTicket } from "../shared/jobs.ts";
import { workspaceDirectory } from "./workspace.ts";

export function registerConflictHandlers(server: Pick<PluginServerContext, "handle">, scopes: Pick<RepositoryScopes, "resolve">, jobs: JobService) {
  const pending = new Map<string, { expires: number; workspaceId: string; repositoryId: string; plan: ResolutionPlan }>();
  const started = new Map<string, { workspaceId: string; repositoryId: string; ticket: JobTicket }>();
  const direct = new Map<string, { workspaceId: string; repositoryId: string; binding: string; ticket: JobTicket }>();
  const resolve = async (input: { workspaceId: string; repositoryId: string }, { paseo }: PluginHandlerContext) => scopes.resolve(input.workspaceId, input.repositoryId, await workspaceDirectory(paseo, input.workspaceId));
  const expired = () => new Error("Conflict review or its retained operation expired. Old reviews cannot be run again; refresh and review the current files.");
  const prune = () => {
    for (const [id, item] of pending) if (item.expires <= Date.now()) pending.delete(id);
    // Retention starts when a job finishes, rather than when its start RPC returns.
    // Direct intents are recoverable for that window. Afterward their content
    // fingerprint must still pass the ordinary mutation's current-snapshot check.
    for (const map of [started, direct]) for (const [id, item] of map) { try { jobs.get(item.ticket); } catch { map.delete(id); } }
  };
  const replay = (input: { previewId: string; workspaceId: string; repositoryId: string }) => {
    const running = started.get(input.previewId);
    if (!running) return null;
    if (running.workspaceId !== input.workspaceId || running.repositoryId !== input.repositoryId) throw new Error("This conflict operation belongs to another repository or workspace.");
    try { jobs.get(running.ticket); } catch { started.delete(input.previewId); throw expired(); }
    return { ...running.ticket };
  };
  const replayDirect = (input: { requestId: string; workspaceId: string; repositoryId: string }, binding: string) => {
    const running = direct.get(input.requestId);
    if (!running) return null;
    if (running.workspaceId !== input.workspaceId || running.repositoryId !== input.repositoryId) throw new Error("This conflict operation belongs to another repository or workspace.");
    if (running.binding !== binding) throw new Error("This conflict request ID was already used with different content or another action. Start a new explicit action.");
    jobs.get(running.ticket);
    return { ...running.ticket };
  };
  // The intent ID distinguishes an explicit new attempt from transport retries.
  // Retain only a hash of its arguments, never another copy of editor contents.
  const requestBinding = (input: typeof conflictFindRpc.input._output) => {
    const values = ["content" in input ? "save" : "delete", input.workspaceId, input.repositoryId, input.path, input.fingerprint, "content" in input ? input.content : input.confirmed];
    return createHash("sha256").update(JSON.stringify(values)).digest("hex");
  };
  server.handle(conflictFindRpc, async input => {
    prune();
    return replayDirect(input, requestBinding(input));
  });
  server.handle(conflictReadRpc, async (input, context) => readConflict((await resolve(input, context)).path, input.path));
  server.handle(conflictSaveRpc, async (input, context) => {
    prune();
    const binding = requestBinding(input);
    const repeated = replayDirect(input, binding);
    if (repeated) return repeated;
    const repository = await resolve(input, context);
    prune();
    const concurrent = replayDirect(input, binding);
    if (concurrent) return concurrent;
    const ticket = jobs.start(async signal => ({ type: "conflict", ...await saveConflict(repository.path, input.path, input.fingerprint, input.content, { signal }) }));
    direct.set(input.requestId, { workspaceId: input.workspaceId, repositoryId: input.repositoryId, binding, ticket: { ...ticket } });
    return { ...ticket };
  });
  server.handle(conflictDeleteRpc, async (input, context) => {
    prune();
    const binding = requestBinding(input);
    const repeated = replayDirect(input, binding);
    if (repeated) return repeated;
    const repository = await resolve(input, context);
    prune();
    const concurrent = replayDirect(input, binding);
    if (concurrent) return concurrent;
    const ticket = jobs.start(async signal => ({ type: "conflict", ...await deleteConflict(repository.path, input.path, input.fingerprint, { signal }) }));
    direct.set(input.requestId, { workspaceId: input.workspaceId, repositoryId: input.repositoryId, binding, ticket: { ...ticket } });
    return { ...ticket };
  });
  server.handle(resolutionPreviewRpc, async (input, context) => {
    prune();
    if (pending.size >= 100) throw new Error("Too many pending conflict reviews. Wait two minutes and retry.");
    const repository = await resolve(input, context);
    const plan = await previewResolution(repository.path, input.paths, { directoryScope: input.directoryScope, expectedView: input.expectedView });
    const previewId = randomUUID();
    pending.set(previewId, { expires: Date.now() + 120_000, workspaceId: input.workspaceId, repositoryId: input.repositoryId, plan });
    return { previewId, targets: plan.targets.map(({ view }) => ({ path: view.path, missing: !view.exists, markers: view.markers, kind: view.kind })), issues: plan.issues };
  });
  server.handle(resolutionApplyRpc, async (input, context) => {
    prune();
    const repeated = replay(input);
    if (repeated) return repeated;
    const reviewed = pending.get(input.previewId);
    if (!reviewed) throw expired();
    if (reviewed.workspaceId !== input.workspaceId || reviewed.repositoryId !== input.repositoryId) throw new Error("This conflict review belongs to another repository or workspace.");
    const repository = await resolve(input, context);
    prune();
    const concurrentlyStarted = replay(input);
    if (concurrentlyStarted) return concurrentlyStarted;
    if (pending.get(input.previewId) !== reviewed || reviewed.expires <= Date.now()) throw expired();
    if (repository.path !== reviewed.plan.repositoryPath) throw new Error("The conflict review's repository changed.");
    const ticket = jobs.start(async signal => ({ type: "conflict", ...await applyResolution(repository.path, reviewed.plan, { signal }) }));
    // Register only an accepted start, with no await separating it from consuming
    // the review. A capacity error leaves the same pending review usable.
    jobs.bindPreview(ticket, input);
    started.set(input.previewId, { workspaceId: input.workspaceId, repositoryId: input.repositoryId, ticket: { ...ticket } });
    pending.delete(input.previewId);
    return { ...ticket };
  });
  return () => { pending.clear(); started.clear(); direct.clear(); };
}
