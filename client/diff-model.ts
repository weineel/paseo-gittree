import type { FileDiff } from "../shared/changes.ts";

export type DisplayDiff = Pick<FileDiff, "path" | "originalPath" | "baseText" | "hunks"> & { group: FileDiff["group"] | "history" };

type Hunk = FileDiff["hunks"][number];
export type DiffLine = Hunk["lines"][number];
export type DiffRow = { kind: "hunk"; id: string; hunk: Hunk } | { kind: "line"; id: string; line: DiffLine; hunkId?: string };

/** Display context is reconstructed independently from the server's actionable hunks. */
export function fullDiffRows(diff: DisplayDiff): DiffRow[] {
  const base = (diff.baseText?.match(/[^\n]*\n|[^\n]+$/g) ?? []).map(raw => ({
    text: raw.endsWith("\r\n") ? raw.slice(0, -2) : raw.endsWith("\n") ? raw.slice(0, -1) : raw,
    ending: raw.endsWith("\r\n") ? "crlf" as const : raw.endsWith("\n") ? "lf" as const : "none" as const,
  }));
  const rows: DiffRow[] = [];
  let oldCursor = 0, newCursor = 0;
  const context = (until: number) => {
    while (oldCursor < until) {
      const original = base[oldCursor];
      if (!original) break;
      const id = `context:${oldCursor}:${newCursor}`;
      rows.push({ kind: "line", id, line: { id, type: "context", ...original, oldLine: ++oldCursor, newLine: ++newCursor } });
    }
  };
  for (const hunk of diff.hunks) {
    context(Math.max(0, hunk.oldStart - 1));
    rows.push({ kind: "hunk", id: `header:${hunk.id}`, hunk });
    for (const line of hunk.lines) rows.push({ kind: "line", id: line.id, line, hunkId: hunk.id });
    oldCursor = Math.max(0, hunk.oldStart - 1) + hunk.oldLines;
    newCursor = Math.max(0, hunk.newStart - 1) + hunk.newLines;
  }
  context(base.length);
  return rows;
}
export function diffDocuments(rows: readonly DiffRow[]) {
  const lines = rows.flatMap(row => row.kind === "line" ? [row.line] : []);
  return {
    old: lines.filter(line => line.type !== "add").map(line => line.text).join("\n"),
    next: lines.filter(line => line.type !== "delete").map(line => line.text).join("\n"),
  };
}
export function changedRows(rows: readonly DiffRow[]) { return rows.filter(row => row.kind === "hunk" || row.hunkId !== undefined); }
