import type { FileDiff } from "../shared/changes.ts";
import type { DiffRow } from "./diff-model.ts";

type Hunk = FileDiff["hunks"][number];
export interface HunkPosition { hunk: Hunk; row: number; offset: number }
export interface DiffLayout { rows: readonly DiffRow[]; offsets: number[]; heights: number[]; hunks: HunkPosition[]; height: number }
export interface ReadingPosition { kind: DiffRow["kind"]; oldLine: number | null; newLine: number | null; text: string; within: number }
export interface AppliedHunk { snapshot: FileDiff; hunkId: string }

export function diffLayout(rows: readonly DiffRow[], headerHeight: number, lineHeight: number): DiffLayout {
  let height = 0;
  const offsets: number[] = [], heights: number[] = [], hunks: HunkPosition[] = [];
  rows.forEach((row, index) => {
    offsets.push(height);
    const size = row.kind === "hunk" ? headerHeight : lineHeight;
    heights.push(size);
    if (row.kind === "hunk") hunks.push({ hunk: row.hunk, row: index, offset: height });
    height += size;
  });
  return { rows, offsets, heights, hunks, height };
}

/** Context between blocks belongs to the preceding block; the file prefix belongs to the first. */
export function currentHunk(hunks: readonly HunkPosition[], offset: number): number {
  if (!hunks.length) return -1;
  let low = 0, high = hunks.length;
  while (low < high) { const middle = (low + high) >>> 1; if (hunks[middle].offset <= offset + 1) low = middle + 1; else high = middle; }
  return Math.max(0, low - 1);
}

const signature = (hunk: Hunk) => JSON.stringify(hunk.lines.filter(line => line.type !== "context").map(line => [line.type, line.text, line.ending]));
const distance = (hunk: Hunk, oldLine: number, newLine: number) => Math.abs(hunk.oldStart - oldLine) + Math.abs(hunk.newStart - newLine);
function matchingHunk(hunks: readonly HunkPosition[], target: Hunk) {
  return hunks.filter(item => signature(item.hunk) === signature(target)).sort((a, b) => distance(a.hunk, target.oldStart, target.newStart) - distance(b.hunk, target.oldStart, target.newStart))[0];
}

/** Sequential hunk IDs never act as cross-snapshot identities. */
export function afterHunkOperation(hunks: readonly HunkPosition[], operation: AppliedHunk): HunkPosition | undefined {
  const previous = operation.snapshot.hunks, index = previous.findIndex(hunk => hunk.id === operation.hunkId);
  if (index < 0 || !hunks.length) return undefined;
  for (let next = index + 1; next < previous.length; next++) { const match = matchingHunk(hunks, previous[next]); if (match) return match; }
  for (let prior = index - 1; prior >= 0; prior--) { const match = matchingHunk(hunks, previous[prior]); if (match) return match; }
  return hunks.find(item => item.hunk.oldStart >= previous[index].oldStart) ?? hunks.at(-1);
}

export function readingPosition(layout: DiffLayout, offset: number): ReadingPosition | null {
  if (!layout.rows.length) return null;
  let low = 0, high = layout.rows.length;
  while (low < high) { const middle = (low + high) >>> 1; if (layout.offsets[middle] <= offset) low = middle + 1; else high = middle; }
  const index = Math.max(0, low - 1), row = layout.rows[index];
  const within = Math.max(0, Math.min(offset - layout.offsets[index], layout.heights[index] - 1));
  return row.kind === "hunk"
    ? { kind: "hunk", oldLine: row.hunk.oldStart, newLine: row.hunk.newStart, text: signature(row.hunk), within }
    : { kind: "line", oldLine: row.line.oldLine, newLine: row.line.newLine, text: row.line.text, within };
}

export function restoreReadingPosition(layout: DiffLayout, position: ReadingPosition | null): number {
  if (!position || !layout.rows.length) return 0;
  if (position.kind === "hunk") {
    const match = layout.hunks.filter(item => signature(item.hunk) === position.text).sort((a, b) => distance(a.hunk, position.oldLine ?? 0, position.newLine ?? 0) - distance(b.hunk, position.oldLine ?? 0, position.newLine ?? 0))[0];
    if (match) return match.offset + Math.min(position.within, layout.heights[match.row] - 1);
  }
  const side = position.newLine === null ? "oldLine" : "newLine", line = position[side] ?? 1;
  let nearest = -1, exact = -1, nearestDistance = Infinity, exactDistance = Infinity;
  layout.rows.forEach((row, index) => {
    if (row.kind !== "line" || row.line[side] === null) return;
    const delta = Math.abs(row.line[side]! - line);
    if (delta < nearestDistance) { nearest = index; nearestDistance = delta; }
    if (position.kind === "line" && row.line.text === position.text && delta < exactDistance) { exact = index; exactDistance = delta; }
  });
  const row = exact >= 0 ? exact : nearest;
  return row < 0 ? 0 : layout.offsets[row] + Math.min(position.within, layout.heights[row] - 1);
}
