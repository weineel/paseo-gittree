import assert from "node:assert/strict";
import test from "node:test";
import { diffSchema, type FileDiff } from "../shared/changes.ts";
import { changedRows, fullDiffRows } from "../client/diff-model.ts";
import { afterHunkOperation, currentHunk, diffLayout, readingPosition, restoreReadingPosition } from "../client/diff-position.ts";

const base = Array.from({ length: 2_000 }, (_, index) => `original-${index + 1}`);
function snapshot(lines: string[], edits: [number, string][]): FileDiff {
  return diffSchema.parse({ path: "file.ts", group: "worktree", fingerprint: JSON.stringify(edits), kind: "text", reason: null,
    oldMode: "100644", newMode: "100644", oldExists: true, newExists: true, oldBytes: 20_000, newBytes: 20_000, baseText: lines.join("\n") + "\n",
    hunks: edits.map(([line, value], index) => ({ id: `h${index}`, oldStart: line, newStart: line, oldLines: 1, newLines: 1, lines: [
      { id: `h${index}:0`, type: "delete", text: lines[line - 1], ending: "lf", oldLine: line, newLine: null },
      { id: `h${index}:1`, type: "add", text: value, ending: "lf", oldLine: null, newLine: line },
    ] })),
  });
}
const layout = (diff: FileDiff) => diffLayout(fullDiffRows(diff), 38, 22);

test("navigation identifies first, between-block and final reading positions in a long full file", () => {
  const view = layout(snapshot(base, [[700, "first"], [1_800, "second"]]));
  assert.ok(view.hunks[0].offset > 15_000);
  assert.equal(currentHunk(view.hunks, 0), 0);
  assert.equal(currentHunk(view.hunks, view.hunks[1].offset - 22), 0);
  assert.equal(currentHunk(view.hunks, view.hunks[1].offset), 1);
  assert.equal(currentHunk(view.hunks, view.height), 1);
  assert.equal(currentHunk([], 0), -1);
});

test("mode changes preserve the reading block by content and line position", () => {
  const full = layout(snapshot(base, [[700, "first"], [1_800, "second"]]));
  const compact = diffLayout(changedRows(full.rows), 38, 22);
  const position = readingPosition(full, full.hunks[1].offset + 7);
  assert.equal(restoreReadingPosition(compact, position), compact.hunks[1].offset + 7);
  assert.equal(restoreReadingPosition(full, readingPosition(compact, compact.hunks[1].offset)), full.hunks[1].offset);
});

test("refresh restores source content after inserted lines and hunk renumbering", () => {
  const before = layout(snapshot(base, [[700, "first"], [1_800, "second"]]));
  const shifted = [...Array.from({ length: 10 }, (_, index) => `prefix-${index}`), ...base];
  const after = layout(snapshot(shifted, [[20, "new-block"], [710, "first"], [1_810, "second"]]));
  assert.equal(restoreReadingPosition(after, readingPosition(before, before.hunks[0].offset)), after.hunks[1].offset);
  const row = before.rows.findIndex(value => value.kind === "line" && value.line.text === "original-900");
  const restored = restoreReadingPosition(after, readingPosition(before, before.offsets[row] + 5));
  assert.equal(readingPosition(after, restored)?.text, "original-900");
  assert.equal(readingPosition(after, restored)?.within, 5);
});

test("removing a block selects its surviving successor, then predecessor, despite reused IDs", () => {
  const before = snapshot(base, [[180, "first"], [900, "middle"], [1_800, "last"]]);
  const afterMiddle = layout(snapshot(base, [[180, "first"], [1_800, "last"]]));
  assert.equal(afterHunkOperation(afterMiddle.hunks, { snapshot: before, hunkId: "h1" })?.hunk.newStart, 1_800);
  const afterLast = layout(snapshot(base, [[180, "first"], [900, "middle"]]));
  assert.equal(afterHunkOperation(afterLast.hunks, { snapshot: before, hunkId: "h2" })?.hunk.newStart, 900);
  assert.equal(afterHunkOperation([], { snapshot: before, hunkId: "h0" }), undefined);
  const clean = layout(snapshot(base, []));
  const position = readingPosition(layout(before), layout(before).hunks[1].offset);
  assert.equal(readingPosition(clean, restoreReadingPosition(clean, position))?.newLine, 900);
});
