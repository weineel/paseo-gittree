import { isAbsolute, relative, sep } from "node:path";
import type { Repository } from "../shared/discovery.ts";

export function inside(root: string, path: string) {
  const suffix = relative(root, path);
  return suffix === "" || (!isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(`..${sep}`));
}

export function affectedWorktrees(repositories: Repository[], path: string) {
  const affected = new Map<string, boolean>();
  function mark(tree: Repository, refs = false) {
    if (affected.has(tree.id)) { if (refs) affected.set(tree.id, true); return; }
    affected.set(tree.id, refs);
    const parent = tree.superproject && repositories.find(other => other.path === tree.superproject);
    if (parent) mark(parent);
  }
  // Submodule and linked-worktree metadata can live inside another Git directory.
  // Resolve the innermost metadata root before deciding which files are shared.
  const metadata = repositories.flatMap(tree => [tree.gitDirectory, tree.commonDirectory])
    .filter(root => inside(root, path)).sort((a, b) => b.length - a.length)[0];
  if (metadata) {
    const name = relative(metadata, path).split(sep).join("/");
    const identity = !name;
    const shared = name.startsWith("refs/") || name.startsWith("logs/refs/") || ["refs", "packed-refs", "config", "shallow"].includes(name);
    if (!name.endsWith(".lock") && !name.startsWith("objects/")) {
      for (const tree of repositories) {
        if ((shared || identity) && tree.commonDirectory === metadata || tree.gitDirectory === metadata) {
          mark(tree, shared || name === "HEAD" || name === "config.worktree");
        }
      }
    }
    return { affected, metadata: true, identity };
  }
  const owner = repositories.filter(tree => inside(tree.path, path)).sort((a, b) => b.path.length - a.path.length)[0];
  if (owner) mark(owner);
  return { affected, metadata: false, identity: false };
}
