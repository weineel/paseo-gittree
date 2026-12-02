import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";

/** Resolve the actual daemon workspace, never a project root or a client-supplied cwd. */
export async function workspaceDirectory(paseo: PluginHandlerContext["paseo"], workspaceId: string): Promise<string> {
  const workspace = await paseo.workspaces.ref(workspaceId).refresh();
  if (!workspace) throw new Error("Workspace is unavailable. Wait for the connection and retry.");
  // The public client snapshot calls this `directory`; the daemon DTO calls it
  // `workspaceDirectory`. Both describe this workspace, not projectRootPath.
  const directory = workspace.workspaceDirectory;
  if (!directory || !isAbsolute(directory)) throw new Error("Workspace directory is unavailable; no fallback directory was used.");
  if (!(await stat(directory)).isDirectory()) throw new Error("Workspace directory is not a directory.");
  return directory;
}

export async function realDirectory(directory: string): Promise<string> {
  return realpath(directory);
}
