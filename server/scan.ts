import { WorkspaceRepositories } from "./workspace-repositories.ts";
import type { ScanState } from "../shared/discovery.ts";

/** Compatibility entry uses the same daemon Module, with its own local lifetime. */
export async function watchWorkspace(root: string, exclusions: string[], push: (state: ScanState) => Promise<void>, signal: AbortSignal) {
  const workspace = new WorkspaceRepositories();
  try { await workspace.observe({ workspaceId: root, root, exclusions, revision: 0 }, push, signal); }
  finally { await workspace.close(); }
}
