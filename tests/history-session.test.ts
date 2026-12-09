import assert from "node:assert/strict";
import test from "node:test";
import { appendCommitReference, commitExplanation, commitReference, focusedHistorySession, requestCommitExplanation, type HistoryComposer, type HistoryComposers } from "../client/history-session-actions.ts";

const composer = (prompt = ""): HistoryComposer => ({ context: "agent", prompt, focus: async () => {}, setPrompt() {} });

test("only a composer with a verified identity in the current workspace is a focused session", () => {
  const local = composer("same draft"), outside = composer("same draft");
  let focused = outside;
  const composers: HistoryComposers = selector => ["focused" in selector ? focused : local];
  const sessions = [{ id: "here" }];

  assert.equal(focusedHistorySession(sessions, composers), undefined);
  focused = local;
  assert.equal(focusedHistorySession(sessions, composers), "here");
});

test("adding a commit reference appends after the latest focused draft", async () => {
  let draft = { text: "Old draft", attachments: ["existing attachment"] };
  const beforeFocus: HistoryComposer = { ...composer(draft.text), focus: async () => {
    draft = { ...draft, text: "Latest draft  \n" };
    active = { ...composer(draft.text), setPrompt: text => { draft = { ...draft, text }; } };
  }, setPrompt: () => { assert.fail("must not overwrite the old draft snapshot"); } };
  let active = beforeFocus;
  const composers: HistoryComposers = () => [active];

  assert.equal(await appendCommitReference(composers, "here", "Commit abc"), true);
  assert.deepEqual(draft, { text: "Latest draft  \n\nCommit abc", attachments: ["existing attachment"] });
});

test("an explanation waits behind a running turn and opens the chat after acceptance", async () => {
  let accept!: () => void;
  const receipt = new Promise<void>(resolve => { accept = resolve; });
  const effects: unknown[] = [];
  const submission = requestCommitExplanation("Explain commit abc", async (message, options) => {
    effects.push([message, options.activeTurnBehavior]);
    await receipt;
  }, () => effects.push("open chat"));

  assert.deepEqual(effects, [["Explain commit abc", "queue"]]);
  accept();
  await submission;
  assert.deepEqual(effects, [["Explain commit abc", "queue"], "open chat"]);
});

test("a commit reference is editable plain text and explanation uses the supplied historical baseline", () => {
  const oid = "a".repeat(64), parent = "b".repeat(64);
  const target = { repositoryPath: "/workspace/child repo", oid, subject: "Merge branch", parent };
  const labels = {
    repository: "Repository", commit: "Commit", subject: "Title", baseline: "Comparison base",
    explainPrompt: "Explain this commit.", readOnlyPrompt: "Inspect Git read-only.", emptyTree: "Empty tree",
    unknownParent: "Inspect the commit object for its first parent.",
  };

  assert.equal(commitReference(target, labels), `Repository "/workspace/child repo"\nCommit ${oid}\nTitle "Merge branch"`);
  assert.equal(commitExplanation(target, labels), `Explain this commit.\n\nRepository "/workspace/child repo"\nCommit ${oid}\nComparison base ${parent}\n\nInspect Git read-only.`);
  assert.match(commitExplanation({ ...target, parent: null }, labels), /Comparison base Empty tree/);
  assert.match(commitExplanation({ ...target, parent: undefined }, labels), /Comparison base Inspect the commit object for its first parent/);
});
