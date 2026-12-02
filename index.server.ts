import type { PluginServerContext } from "@getpaseo/plugin/server";
import { preferences } from "./shared/preferences.ts";
import { workspaceContextRpc } from "./shared/rpc.ts";
import { workspaceDirectory, realDirectory } from "./server/workspace.ts";
import { runGit } from "./server/git-process.ts";
import { scanWatch } from "./shared/discovery.ts";
import { watchWorkspace } from "./server/scan.ts";
import { RepositoryScopes } from "./server/scope.ts";
import { registerChangeHandlers } from "./server/change-rpc.ts";
import { JobService, registerJobHandlers } from "./server/jobs.ts";
import { AuthBroker, registerAuthHandlers } from "./server/auth.ts";
import { registerWorkflowHandlers } from "./server/workflow-rpc.ts";
import { registerConflictHandlers } from "./server/conflict-rpc.ts";
import { registerHistoryHandlers } from "./server/history-rpc.ts";

export default function contribute(server: PluginServerContext) {
  const scopes = new RepositoryScopes();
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
  server.handle(scanWatch, async ({ workspaceId, exclusions }, { paseo, push, signal }) => {
    const directory = await workspaceDirectory(paseo, workspaceId);
    const lease = scopes.open(workspaceId, await realDirectory(directory));
    try {
      if (!signal.aborted) await watchWorkspace(directory, exclusions, async state => {
        if (state.phase === "watching") lease.update(state.repositories);
        await push(state);
      }, signal);
    } finally { lease.close(); }
  });
  return async () => { stopChanges(); stopWorkflows(); stopConflicts(); stopHistory(); scopes.close(); await stopAuth(); stopJobs(); };
}
