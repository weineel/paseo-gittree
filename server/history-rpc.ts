import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { historyCheckRpc, historyDetailRpc, historyFileRpc, historyMessageRpc, historyNextRpc, historyOpenRpc } from "../shared/history.ts";
import { HistoryService } from "./history.ts";
import type { RepositoryScopes } from "./scope.ts";
import { workspaceDirectory } from "./workspace.ts";

/** Read-only requests still revalidate the current workspace lease and repository identity. */
export function registerHistoryHandlers(server: Pick<PluginServerContext, "handle">, scopes: Pick<RepositoryScopes, "resolve">, service = new HistoryService()) {
  const scopeKey = (input: { workspaceId: string; repositoryId: string }) => JSON.stringify([input.workspaceId, input.repositoryId]);
  const resolve = async (input: { workspaceId: string; repositoryId: string }, context: PluginHandlerContext) => {
    try { return await scopes.resolve(input.workspaceId, input.repositoryId, await workspaceDirectory(context.paseo, input.workspaceId)); }
    catch (error) { service.releaseScope(scopeKey(input)); throw error; }
  };
  server.handle(historyOpenRpc, async (input, context) => {
    const repository = await resolve(input, context);
    const result = await service.open(repository.path, { filter: input.filter, pageSize: input.pageSize, scopeKey: scopeKey(input) });
    await resolve(input, context); return result;
  });
  server.handle(historyNextRpc, async (input, context) => {
    const repository = await resolve(input, context);
    const result = await service.next(repository.path, input.cursor, { scopeKey: scopeKey(input) });
    await resolve(input, context); return result;
  });
  server.handle(historyCheckRpc, async (input, context) => {
    const repository = await resolve(input, context);
    const result = await service.check(repository.path, input.snapshotId, { scopeKey: scopeKey(input) });
    await resolve(input, context); return result;
  });
  server.handle(historyMessageRpc, async (input, context) => {
    const repository = await resolve(input, context);
    const result = await service.message(repository.path, input.snapshotId, input.oid, { scopeKey: scopeKey(input) });
    await resolve(input, context); return result;
  });
  server.handle(historyDetailRpc, async (input, context) => {
    const repository = await resolve(input, context);
    const result = await service.detail(repository.path, input.snapshotId, input.oid, { parent: input.parent, filesCursor: input.filesCursor, scopeKey: scopeKey(input) });
    await resolve(input, context); return result;
  });
  server.handle(historyFileRpc, async (input, context) => {
    const repository = await resolve(input, context);
    const result = await service.file(repository.path, input.snapshotId, input.fileToken, { scopeKey: scopeKey(input) });
    await resolve(input, context); return result;
  });
  return () => service.close();
}
