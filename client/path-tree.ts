export type PathNode<T> = { kind: "file"; path: string; name: string; entry: T }
  | { kind: "directory"; path: string; name: string; children: PathNode<T>[] };

export function buildPathTree<T extends { path: string }>(entries: readonly T[], list: boolean, compact: boolean): PathNode<T>[] {
  const roots: PathNode<T>[] = [];
  const directories = new Map<string, Extract<PathNode<T>, { kind: "directory" }>>();
  for (const entry of entries) {
    const parts = list ? [entry.path] : entry.path.split("/");
    // A trailing slash is a Git leaf (for example, an untracked embedded repository).
    if (parts.length > 1 && parts.at(-1) === "") { parts.pop(); parts[parts.length - 1] += "/"; }
    let children = roots;
    let prefix = "";
    for (const name of parts.slice(0, -1)) {
      prefix = prefix ? prefix + "/" + name : name;
      let directory = directories.get(prefix);
      if (!directory) {
        directory = { kind: "directory", path: prefix, name, children: [] };
        directories.set(prefix, directory);
        children.push(directory);
      }
      children = directory.children;
    }
    children.push({ kind: "file", path: entry.path, name: parts.at(-1)!, entry });
  }
  function finish(nodes: PathNode<T>[]): PathNode<T>[] {
    return nodes.map(node => {
      if (node.kind === "file") return node;
      node.children = finish(node.children);
      const only = node.children[0];
      if (compact && node.children.length === 1 && only?.kind === "directory") return { ...only, name: node.name + "/" + only.name };
      return node;
    }).sort((a, b) => a.kind !== b.kind ? a.kind === "directory" ? -1 : 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  }
  return finish(roots);
}
