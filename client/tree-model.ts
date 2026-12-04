import type { Change, Repository } from "../shared/discovery.ts";

export type ChangeGroup = "index" | "worktree" | "conflict";
export type ChangeView = "tree" | "list";

interface NodeScope {
  id: string;
  repositoryId: string;
  group: ChangeGroup;
  /** Exact Git-relative path; never display text or an absolute filesystem path. */
  path: string;
  name: string;
  count: number;
}

export interface ChangeFileNode extends NodeScope {
  kind: "file";
  change: Change;
  status: string;
}

export interface ChangeDirectoryNode extends NodeScope {
  kind: "directory";
  children: ChangeTreeNode[];
}

export type ChangeTreeNode = ChangeFileNode | ChangeDirectoryNode;

export type ChangeRowKey = [repositoryId: string, "repository"]
  | [repositoryId: string, group: ChangeGroup, "group"]
  | [repositoryId: string, group: ChangeGroup, kind: "directory" | "file", path: string];

/** Reconcile against unfiltered rows. A compact folder chain represents only its last directory. */
export function containsChangeRow(row: ChangeRowKey, repository: Repository, compactFolders: boolean): boolean {
  const [, group, kind, path] = row;
  if (group === "repository") return true;
  if (kind === "directory") {
    const hasDirectory = (nodes: ChangeTreeNode[]): boolean => nodes.some(node =>
      node.kind === "directory" && (node.path === path || (path.startsWith(node.path + "/") && hasDirectory(node.children))));
    return hasDirectory(buildChangeTree(repository, group, { compactFolders }));
  }
  const entries = groupChanges(repository.status?.changes ?? [])[group];
  return kind === "group" ? entries.length > 0 : entries.some(change => change.path === path);
}

export interface ChangeTreeOptions {
  view?: ChangeView;
  compactFolders?: boolean;
  search?: string;
}

/** A partially staged file is deliberately present in both independent groups. */
export function groupChanges(changes: readonly Change[]): Record<ChangeGroup, Change[]> {
  const result: Record<ChangeGroup, Change[]> = { index: [], worktree: [], conflict: [] };
  for (const change of changes) {
    if (change.kind === "conflict") {
      result.conflict.push(change);
      continue;
    }
    if (change.kind !== "untracked" && ![".", "?", " "].includes(change.indexStatus)) result.index.push(change);
    if (change.kind === "untracked" || ![".", " "].includes(change.worktreeStatus)) result.worktree.push(change);
  }
  return result;
}

/** JSON tuples avoid delimiter collisions in repository IDs and special filenames. */
export function changeNodeId(repositoryId: string, group: ChangeGroup, kind: ChangeTreeNode["kind"], path: string): string {
  return JSON.stringify([repositoryId, group, kind, path]);
}

function fileNode(repositoryId: string, group: ChangeGroup, change: Change, name: string): ChangeFileNode {
  return {
    id: changeNodeId(repositoryId, group, "file", change.path),
    repositoryId, group, path: change.path, name, count: 1, kind: "file", change,
    status: group === "conflict" ? `${change.indexStatus}${change.worktreeStatus}` : group === "index" ? change.indexStatus : change.worktreeStatus,
  };
}

function compareNodes(left: ChangeTreeNode, right: ChangeTreeNode): number {
  if (left.kind !== right.kind) return left.kind === "directory" ? -1 : 1;
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}

function finishDirectory(directory: ChangeDirectoryNode, compactFolders: boolean): ChangeDirectoryNode {
  directory.children = directory.children.map((child) => child.kind === "directory" ? finishDirectory(child, compactFolders) : child).sort(compareNodes);
  directory.count = directory.children.reduce((count, child) => count + child.count, 0);
  if (compactFolders && directory.children.length === 1 && directory.children[0].kind === "directory") {
    const child = directory.children[0];
    return { ...child, name: `${directory.name}/${child.name}` };
  }
  return directory;
}

/**
 * Builds one repository and one group's visible changes. Searching limits both
 * the displayed leaves and directory actions; collapsed leaves stay in scope.
 * No filesystem traversal or path normalization is performed here.
 */
export function buildChangeTree(repository: Repository, group: ChangeGroup, options: ChangeTreeOptions = {}): ChangeTreeNode[] {
  const query = (options.search ?? "").toLowerCase();
  const changes = groupChanges(repository.status?.changes ?? [])[group]
    .filter((change) => !query || change.path.toLowerCase().includes(query) || change.originalPath?.toLowerCase().includes(query));
  if (options.view === "list") return changes.map((change) => fileNode(repository.id, group, change, change.path)).sort(compareNodes);

  const roots: ChangeTreeNode[] = [];
  const directories = new Map<string, ChangeDirectoryNode>();
  for (const change of changes) {
    const segments = change.path.split("/");
    // Git can report an untracked embedded repository as "nested/". Keep it
    // as a leaf with its original path, not a directory to expand or scan.
    if (segments.length > 1 && segments.at(-1) === "") {
      segments.pop();
      segments[segments.length - 1] += "/";
    }
    let children = roots;
    for (let index = 0; index < segments.length - 1; index++) {
      const path = segments.slice(0, index + 1).join("/");
      let directory = directories.get(path);
      if (!directory) {
        directory = { id: changeNodeId(repository.id, group, "directory", path), repositoryId: repository.id, group, path, name: segments[index], count: 0, kind: "directory", children: [] };
        directories.set(path, directory);
        children.push(directory);
      }
      children = directory.children;
    }
    children.push(fileNode(repository.id, group, change, segments.at(-1) ?? change.path));
  }
  return roots.map((node) => node.kind === "directory" ? finishDirectory(node, options.compactFolders ?? true) : node).sort(compareNodes);
}

export function changeLabel(change: Change, name: string = change.path): string {
  return change.originalPath !== undefined ? `${change.originalPath} → ${change.path}` : name;
}

/** Exact visible leaf paths only; never replace these with a directory pathspec. */
export function pathsForNode(node: ChangeTreeNode): string[] {
  const paths: string[] = [];
  const visit = (child: ChangeTreeNode) => {
    if (child.repositoryId !== node.repositoryId || child.group !== node.group) {
      throw new Error("A directory action cannot cross repository or change-group boundaries.");
    }
    if (child.kind === "file") paths.push(child.path);
    else child.children.forEach(visit);
  };
  visit(node);
  return [...new Set(paths)];
}
