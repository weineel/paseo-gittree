import type { PluginServerContext } from "@getpaseo/plugin/server";
import { preferences } from "./shared/preferences.ts";
import { refreshRepositoryRpc, workspaceContextRpc } from "./shared/rpc.ts";
import { workspaceDirectory, realDirectory } from "./server/workspace.ts";
import { runGit } from "./server/git-process.ts";
import { scanWatch } from "./shared/discovery.ts";
import { WorkspaceRepositories } from "./server/workspace-repositories.ts";
import { RepositoryScopes } from "./server/scope.ts";
import { registerChangeHandlers } from "./server/change-rpc.ts";
import { JobService, registerJobHandlers } from "./server/jobs.ts";
import { AuthBroker, registerAuthHandlers } from "./server/auth.ts";
import { registerWorkflowHandlers } from "./server/workflow-rpc.ts";
import { registerConflictHandlers } from "./server/conflict-rpc.ts";
import { registerHistoryHandlers } from "./server/history-rpc.ts";

export default function contribute(server: PluginServerContext) {
  const scopes = new RepositoryScopes();
  const repositories = new WorkspaceRepositories(scopes);
  const jobs = new JobService();
  const auth = new AuthBroker(jobs);
  const stopJobs = registerJobHandlers(server, jobs);
  const stopAuth = registerAuthHandlers(server, auth);
  const stopChanges = registerChangeHandlers(server, scopes, jobs);
  const stopWorkflows = registerWorkflowHandlers(server, scopes, jobs, auth);
  const stopConflicts = registerConflictHandlers(server, scopes, jobs);
  const stopHistory = registerHistoryHandlers(server, scopes);
  server.registerSettings(preferences);
  server.handle(workspaceContextRpc, async ({ workspaceId }, { paseo }) => {
    const directory = await workspaceDirectory(paseo, workspaceId);
    const git = await runGit(directory, ["--version"]);
    return { workspaceId, directory, realDirectory: await realDirectory(directory), gitVersion: git.stdout.toString("utf8").trim() };
  });
  server.handle(refreshRepositoryRpc, async (input, { paseo }) => {
    const root = await realDirectory(await workspaceDirectory(paseo, input.workspaceId));
    return repositories.refresh(input.workspaceId, root, input.repositoryId);
  });
  server.handle(scanWatch, async (input, { paseo, push, signal }) => {
    const directory = await workspaceDirectory(paseo, input.workspaceId);
    await repositories.observe({ ...input, root: await realDirectory(directory) }, push, signal);
  });
  return async () => { stopChanges(); stopWorkflows(); stopConflicts(); stopHistory(); await repositories.close(); await stopAuth(); stopJobs(); };
}
