import type { FileDiff } from "./changes.ts";

type DiffHunk = FileDiff["hunks"][number];

/** Git output consumed by parseHunks must retain every context prefix. */
export const patchArgs: readonly string[] = ["-c", "diff.suppressBlankEmpty=false", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--unified=3", "--output-indicator-new=+", "--output-indicator-old=-", "--output-indicator-context= "];

export class DiffError extends Error {
  constructor(readonly code: "STALE_PREVIEW" | "INVALID_SELECTION" | "UNSUPPORTED_DIFF", message: string) {
    super(message);
    this.name = "DiffError";
  }
}

/** Parses only Git's hunk body; filenames and patch headers never become action paths. */
export function parseHunks(patch: string): DiffHunk[] {
  const result: DiffHunk[] = [];
  let hunk: DiffHunk | undefined;
  let oldLine = 0;
  let newLine = 0;
  for (const line of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      hunk = {
        id: `h${result.length}`, oldStart: Number(header[1]), oldLines: Number(header[2] ?? 1),
        newStart: Number(header[3]), newLines: Number(header[4] ?? 1), lines: [],
      };
      oldLine = hunk.oldStart;
      newLine = hunk.newStart;
      result.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith("\\ ")) {
      const previous = hunk.lines.at(-1);
      if (!previous) throw new DiffError("UNSUPPORTED_DIFF", "Git returned an invalid final-line marker.");
      if (previous.ending === "crlf") previous.text += "\r";
      previous.ending = "none";
      continue;
    }
    const prefix = line[0];
    if (prefix !== " " && prefix !== "+" && prefix !== "-") continue;
    const content = line.slice(1);
    const type = prefix === " " ? "context" : prefix === "+" ? "add" : "delete";
    hunk.lines.push({
      id: `${hunk.id}:l${hunk.lines.length}`, type,
      text: content.endsWith("\r") ? content.slice(0, -1) : content,
      ending: content.endsWith("\r") ? "crlf" : "lf",
      oldLine: type === "add" ? null : oldLine++,
      newLine: type === "delete" ? null : newLine++,
    });
  }
  for (const item of result) {
    if (item.lines.filter((line) => line.type !== "add").length !== item.oldLines ||
      item.lines.filter((line) => line.type !== "delete").length !== item.newLines) {
      throw new DiffError("UNSUPPORTED_DIFF", "Git returned an incomplete text hunk; refresh before changing it.");
    }
  }
  return result;
}
