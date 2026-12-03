import assert from "node:assert/strict";
import test from "node:test";
import { createDiffNavigation } from "../client/diff-navigation.ts";

test("diff selections isolate the same workspace on different hosts and preserve file groups", () => {
  const navigation = createDiffNavigation();
  const first = { workspaceId: "workspace", repositoryId: "repo-a", path: "same.txt", group: "index" as const };
  const second = { ...first, repositoryId: "repo-b", group: "worktree" as const };
  navigation.select("host-a", first);
  navigation.select("host-b", second);
  navigation.select("host-a", { ...second, workspaceId: "another-workspace" });
  assert.deepEqual(navigation.get("host-a", "workspace"), first);
  assert.deepEqual(navigation.get("host-b", "workspace"), second);
  assert.equal(navigation.get("host-c", "workspace"), null);
});

test("an active diff operation rejects selection changes without dropping its current target", () => {
  const navigation = createDiffNavigation();
  const first = { workspaceId: "workspace", repositoryId: "repo", path: "first.txt", group: "worktree" as const };
  let changes = 0;
  const unsubscribe = navigation.subscribe(() => changes++);
  assert.equal(navigation.select("host", first), true);
  navigation.setBusy("host", "workspace", true);
  assert.equal(navigation.select("host", { ...first, path: "second.txt" }), false);
  assert.equal(navigation.get("host", "workspace")?.path, "first.txt");
  assert.equal(changes, 1);
  navigation.setBusy("host", "workspace", false);
  assert.equal(navigation.select("host", { ...first, path: "second.txt" }), true);
  assert.equal(changes, 2);
  unsubscribe();
  navigation.select("host", first);
  assert.equal(changes, 2);
});

test("diff reuses a live source scan and releasing one panel preserves another panel's lease", () => {
  const navigation = createDiffNavigation();
  const first = {}, second = {};
  const ready = { available: true, repositories: [{ id: "repo", path: "/workspace/repo" }] };
  navigation.publishSource("host", "workspace", first, ready);
  navigation.publishSource("host", "workspace", second, { available: false, repositories: [] });
  assert.equal(navigation.source("host", "workspace"), ready);
  navigation.removeSource("host", "workspace", second);
  assert.equal(navigation.source("host", "workspace"), ready);
  navigation.removeSource("host", "workspace", first);
  assert.equal(navigation.source("host", "workspace"), null);
  assert.equal(navigation.source("another-host", "workspace"), null);
});
