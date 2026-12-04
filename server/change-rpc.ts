import { randomUUID } from "node:crypto";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { applyChangesRpc, diffRpc, previewChangesRpc, selectionRpc } from "../shared/changes.ts";
import { applyChanges, previewChanges, type ChangePreview } from "./changes.ts";
import { applyDiffSelection, assertReviewedDiff, readDiff } from "./diff.ts";
import { withRepositoryWrite } from "./git-process.ts";
import type { RepositoryScopes } from "./scope.ts";
import { workspaceDirectory } from "./workspace.ts";
import type { JobService } from "./jobs.ts";
import type { JobTicket } from "../shared/jobs.ts";
import { imageFrameRpc } from "../shared/images.ts";
import { imagePreviews } from "./images.ts";

/** Keep reviewed plans on the daemon. RPC callers cannot replace their file snapshots. */
export function registerChangeHandlers(server: Pick<PluginServerContext, "handle">, scopes: Pick<RepositoryScopes, "resolve">, jobs: JobService) {
  const pending = new Map<string, { expires: number; workspaceId: string; repositoryId: string; action: "stage" | "unstage" | "discard"; preview: ChangePreview }>();
  const started = new Map<string, { workspaceId: string; repositoryId: string; ticket: JobTicket }>();
  const resolve = async (input: { workspaceId: string; repositoryId: string }, { paseo }: PluginHandlerContext) => scopes.resolve(input.workspaceId, input.repositoryId, await workspaceDirectory(paseo, input.workspaceId));
  const expired = () => new Error("Change preview or its retained operation expired. Old previews cannot be run again; refresh and review a new scope.");
  const prune = () => {
    for (const [id, plan] of pending) if (plan.expires <= Date.now()) pending.delete(id);
    for (const [id, item] of started) { try { jobs.get(item.ticket); } catch { started.delete(id); } }
  };
  const replay = (input: { previewId: string; workspaceId: string; repositoryId: string }): JobTicket | undefined => {
    const item = started.get(input.previewId);
    if (!item) return undefined;
    if (item.workspaceId !== input.workspaceId || item.repositoryId !== input.repositoryId) throw new Error("Change preview belongs to another workspace or repository.");
    try { jobs.get(item.ticket); } catch { started.delete(input.previewId); throw expired(); }
    return { ...item.ticket };
  };

  server.handle(diffRpc, async (input, context) => {
    const repository = await resolve(input, context);
    return readDiff(repository.path, input.path, input.group);
  });
  server.handle(imageFrameRpc, async (input, context) => {
    const repository = await resolve(input, context);
    const bytes = await imagePreviews.frame(repository.path, input.id, input.frame);
    await resolve(input, context);
    return bytes;
  });
  server.handle(selectionRpc, async (input, context) => {
    const repository = await resolve(input, context);
    return jobs.start(async signal => {
      await applyDiffSelection(repository.path, input.path, input.group, input.fingerprint, input.selection, input.action, { signal });
      return { type: "selection", applied: true };
    });
  });
  server.handle(previewChangesRpc, async (input, context) => {
    prune();
    if (pending.size >= 100) throw new Error("Too many pending change previews. Wait two minutes and retry.");
    const repository = await resolve(input, context);
    if (input.action === "unstage" ? input.group !== "index" : input.group !== "worktree") throw new Error("Action does not match the selected change group.");
    const preview = await withRepositoryWrite(repository.path, async () => {
      const plan = await previewChanges(repository.path, input.group, input.paths, { directoryScope: input.directoryScope });
      if (input.expectedDiff) {
        const target = plan.targets.find(item => item.path === input.expectedDiff?.path);
        if (input.paths.length !== 1 || input.paths[0] !== input.expectedDiff.path || !target) throw new Error("The displayed file no longer matches this change group. Refresh the diff.");
        await assertReviewedDiff(target.snapshot, input.group, input.expectedDiff.fingerprint);
      }
      return plan;
    });
    const previewId = randomUUID();
    pending.set(previewId, { expires: Date.now() + 120_000, workspaceId: input.workspaceId, repositoryId: input.repositoryId, action: input.action, preview });
    return { previewId, action: input.action, targets: preview.targets.map(target => ({ path: target.path, originalPath: target.originalPath, kind: target.kind, deleteUntracked: target.deleteUntracked })), issues: preview.issues, warnings: preview.warnings };
  });
  server.handle(applyChangesRpc, async (input, context) => {
    prune();
    const retained = replay(input);
    if (retained) return retained;
    const plan = pending.get(input.previewId);
    if (!plan) throw expired();
    if (plan.workspaceId !== input.workspaceId || plan.repositoryId !== input.repositoryId) throw new Error("Change preview belongs to another workspace or repository.");
    const repository = await resolve(input, context);
    prune();
    const concurrent = replay(input);
    if (concurrent) return concurrent;
    if (pending.get(input.previewId) !== plan || plan.expires <= Date.now()) throw expired();
    if (repository.path !== plan.preview.repositoryPath) throw new Error("Repository changed. Refresh and review the scope again.");
    const ticket = jobs.start(async signal => ({ type: "changes", ...await applyChanges(repository.path, plan.preview, plan.action, { signal }) }));
    jobs.bindPreview(ticket, input);
    started.set(input.previewId, { workspaceId: input.workspaceId, repositoryId: input.repositoryId, ticket: { ...ticket } });
    pending.delete(input.previewId);
    return { ...ticket };
  });
  return () => { pending.clear(); started.clear(); imagePreviews.close(); };
}
