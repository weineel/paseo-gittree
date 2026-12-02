import assert from "node:assert/strict";
import test from "node:test";
import type { Change, Repository } from "../shared/discovery.ts";
import { buildChangeTree, changeLabel, changeNodeId, groupChanges, pathsForNode, type ChangeDirectoryNode, type ChangeTreeNode } from "../client/tree-model.ts";

function changed(path: string, indexStatus = ".", worktreeStatus = "M", kind: Change["kind"] = "ordinary", originalPath?: string): Change {
  return { path, indexStatus, worktreeStatus, kind, ...(originalPath === undefined ? {} : { originalPath }) };
}

function repository(id: string, changes: Change[]): Repository {
  return {
    id, path: `/sample/${id}`, gitDirectory: `/sample/${id}/.git`, commonDirectory: `/sample/${id}/.git`,
    source: "descendant", kind: "repository", statusError: null,
    status: { branch: "main", head: null, upstream: null, ahead: 0, behind: 0, operation: null, fingerprint: "fixture", changes },
  };
}

function directory(node: ChangeTreeNode | undefined): ChangeDirectoryNode {
  assert.ok(node?.kind === "directory");
  return node;
}

test("the default is a tree with directories before files and exact group counts", () => {
  const repo = repository("one", [changed("z.txt"), changed("src/b.ts"), changed("src/a.ts"), changed("README.md")]);
  const tree = buildChangeTree(repo, "worktree");
  assert.deepEqual(tree.map(({ kind, name, count }) => ({ kind, name, count })), [
    { kind: "directory", name: "src", count: 2 },
    { kind: "file", name: "README.md", count: 1 },
    { kind: "file", name: "z.txt", count: 1 },
  ]);
  assert.deepEqual(directory(tree[0]).children.map(({ name }) => name), ["a.ts", "b.ts"]);
  assert.deepEqual(pathsForNode(tree[0]), ["src/a.ts", "src/b.ts"]);
});

test("compact folders collapse only single-directory chains and preserve deep scope", () => {
  const repo = repository("one", [changed("src/components/forms/Input.tsx"), changed("src/components/forms/Select.tsx")]);
  const compact = directory(buildChangeTree(repo, "worktree")[0]);
  assert.equal(compact.name, "src/components/forms");
  assert.equal(compact.path, "src/components/forms");
  assert.equal(compact.id, changeNodeId(repo.id, "worktree", "directory", compact.path));
  assert.equal(compact.count, 2);
  assert.deepEqual(pathsForNode(compact), ["src/components/forms/Input.tsx", "src/components/forms/Select.tsx"]);
  const expanded = directory(buildChangeTree(repo, "worktree", { compactFolders: false })[0]);
  assert.equal(expanded.name, "src");
  assert.equal(directory(expanded.children[0]).name, "components");
  const withSibling = repository("one", [...repo.status!.changes, changed("src/root.ts")]);
  assert.equal(directory(buildChangeTree(withSibling, "worktree")[0]).name, "src");
});

test("MM changes appear in both groups while conflicts and untracked files stay separate", () => {
  const partial = changed("partial.txt", "M", "M");
  const conflict = changed("conflict.txt", "U", "U", "conflict");
  const untracked = changed("new.txt", "?", "?", "untracked");
  const staged = changed("staged.txt", "A", ".");
  const groups = groupChanges([partial, conflict, untracked, staged]);
  assert.deepEqual(groups, { index: [partial, staged], worktree: [partial, untracked], conflict: [conflict] });
  const repo = repository("one", [partial, conflict, untracked, staged]);
  const indexFile = buildChangeTree(repo, "index").find(({ path }) => path === partial.path)!;
  const worktreeFile = buildChangeTree(repo, "worktree").find(({ path }) => path === partial.path)!;
  assert.notEqual(indexFile.id, worktreeFile.id);
  assert.equal(buildChangeTree(repo, "conflict")[0].count, 1);
});

test("list mode stays flat and rename labels never replace action paths", () => {
  const rename = changed("new/place.ts", "R", "M", "rename", "old/name.ts");
  const deletion = changed("deleted/old.ts", ".", "D");
  const untracked = changed("new/new.ts", "?", "?", "untracked");
  const repo = repository("one", [rename, deletion, untracked]);
  const flat = buildChangeTree(repo, "worktree", { view: "list" });
  assert.ok(flat.every(({ kind }) => kind === "file"));
  assert.deepEqual(flat.map(({ name }) => name), ["deleted/old.ts", "new/new.ts", "new/place.ts"]);
  const renamed = flat.find(({ path }) => path === rename.path)!;
  assert.equal(changeLabel(rename, "place.ts"), "old/name.ts → new/place.ts");
  assert.equal(renamed.id, changeNodeId(repo.id, "worktree", "file", "new/place.ts"));
  assert.deepEqual(pathsForNode(renamed), ["new/place.ts"]);
  assert.deepEqual(pathsForNode(flat[0]), [deletion.path]);
});

test("special filenames, whitespace, Unicode and trailing slash leaves remain exact", () => {
  const paths = ["deep/name\nwith\ttabs ", "deep/ [x]*?$;.txt", "deep/中文😀\\literal.txt", "nested/", "deep/embedded/"];
  const repo = repository("one", paths.map((path) => changed(path, "?", "?", "untracked")));
  const tree = buildChangeTree(repo, "worktree");
  const actual = tree.flatMap(pathsForNode);
  assert.deepEqual([...actual].sort(), [...paths].sort());
  const nested = tree.find(({ path }) => path === "nested/")!;
  assert.equal(nested.kind, "file");
  assert.equal(nested.name, "nested/");
  const deep = directory(tree.find(({ path }) => path === "deep"));
  const newline = deep.children.find(({ path }) => path === paths[0])!;
  assert.equal(newline.name, "name\nwith\ttabs ");
  assert.deepEqual(JSON.parse(newline.id), ["one", "worktree", "file", paths[0]]);
});

test("search matches old and new paths, and directory actions include only shown leaves", () => {
  const repo = repository("one", [changed("src/one.ts"), changed("src/two.ts"), changed("src/new.ts", "R", "M", "rename", "legacy/OLD.ts")]);
  const matching = buildChangeTree(repo, "worktree", { search: "ONE" });
  assert.deepEqual(pathsForNode(matching[0]), ["src/one.ts"]);
  assert.equal(matching[0].count, 1);
  const oldPath = buildChangeTree(repo, "worktree", { search: "legacy/old" });
  assert.deepEqual(pathsForNode(oldPath[0]), ["src/new.ts"]);
  assert.deepEqual(buildChangeTree(repo, "worktree", { search: "missing" }), []);
  // Collapsing is presentation state: the full directory retains its precise leaves.
  assert.deepEqual(pathsForNode(buildChangeTree(repo, "worktree")[0]), ["src/new.ts", "src/one.ts", "src/two.ts"]);
});

test("directory scopes and IDs do not cross repositories, groups or prefix siblings", () => {
  const one = repository("one", [changed("src/one.ts", "M", "M"), changed("src-other/other.ts"), changed("nested", "M", ".")]);
  const two = repository("two", [changed("src/one.ts", "M", "M"), changed("src/nested-only.ts")]);
  const first = buildChangeTree(one, "worktree");
  const src = directory(first.find(({ path }) => path === "src"));
  const otherRepo = directory(buildChangeTree(two, "worktree")[0]);
  const staged = directory(buildChangeTree(one, "index").find(({ path }) => path === "src"));
  assert.deepEqual(pathsForNode(src), ["src/one.ts"]);
  assert.notEqual(src.id, otherRepo.id);
  assert.notEqual(src.id, staged.id);
  assert.deepEqual(pathsForNode(staged), ["src/one.ts"]);
  assert.ok(!pathsForNode(src).includes("src/nested-only.ts"));
  assert.ok(!pathsForNode(src).includes("src-other/other.ts"));
  assert.throws(() => pathsForNode({ ...src, children: [otherRepo] }), /cannot cross repository/);
  assert.throws(() => pathsForNode({ ...src, children: [staged] }), /change-group/);
});

test("JSON identity preserves separator-bearing paths without collisions", () => {
  const ids = [
    changeNodeId("repo:worktree", "index", "file", "a/b"),
    changeNodeId("repo", "worktree", "file", "index:a/b"),
    changeNodeId("repo", "index", "file", "a/b"),
    changeNodeId("repo", "index", "directory", "a/b"),
  ];
  assert.equal(new Set(ids).size, ids.length);
});

test("empty and unavailable status produce empty groups and trees", () => {
  const repo = repository("one", []);
  assert.deepEqual(groupChanges([]), { index: [], worktree: [], conflict: [] });
  assert.deepEqual(buildChangeTree(repo, "worktree"), []);
  repo.status = null;
  assert.deepEqual(buildChangeTree(repo, "index"), []);
});
