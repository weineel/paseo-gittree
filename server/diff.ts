import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { runGit, withRepositoryWrite, type ScopedGit } from "./git-process.ts";
import { assertSnapshot, removeWorktreeFile, snapshotFile, writeWorktreeFile, type FileSnapshot } from "./changes.ts";
import { readStatus } from "./status.ts";
import { IMAGE_MAX_BYTES, imageFormat, type ImageComparison } from "../shared/images.ts";
import { imagePreviews } from "./images.ts";

export type DiffGroup = "index" | "worktree";
export type DiffAction = "stage" | "unstage" | "discard";
export interface DiffLine {
  id: string;
  type: "context" | "add" | "delete";
  text: string;
  ending: "lf" | "crlf" | "none";
  oldLine: number | null;
  newLine: number | null;
}
export interface DiffHunk {
  id: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}
export interface DiffSnapshot {
  path: string;
  originalPath?: string;
  group: DiffGroup;
  fingerprint: string;
  kind: "text" | "image" | "binary" | "large" | "conflict" | "unsupported";
  image?: ImageComparison | null;
  reason: string | null;
  oldMode: string | null;
  newMode: string | null;
  oldExists: boolean;
  newExists: boolean;
  oldBytes: number;
  newBytes: number;
  /** Exact reviewed old-side text; display context never changes actionable hunk IDs. */
  baseText: string | null;
  hunks: DiffHunk[];
}
export interface DiffOptions { signal?: AbortSignal; maxBytes?: number }
export interface DiffSelection { hunkIds?: readonly string[]; lineIds?: readonly string[] }

export class DiffError extends Error {
  constructor(readonly code: "STALE_PREVIEW" | "INVALID_SELECTION" | "UNSUPPORTED_DIFF", message: string) {
    super(message);
    this.name = "DiffError";
  }
}

interface LoadedDiff {
  view: DiffSnapshot;
  file: FileSnapshot;
  base: string;
  /** An absent index means an untracked working file is still in its raw worktree encoding. */
  canonicalWorktree: boolean;
}

const DEFAULT_MAX_BYTES = 1024 * 1024;

function text(bytes: Buffer): string {
  if (bytes.includes(0)) throw new DiffError("UNSUPPORTED_DIFF", "Binary content does not have selectable text lines.");
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new DiffError("UNSUPPORTED_DIFF", "The file is not valid UTF-8; use file-level Git operations."); }
}

function raw(line: Pick<DiffLine, "text" | "ending">): string {
  return line.text + (line.ending === "lf" ? "\n" : line.ending === "crlf" ? "\r\n" : "");
}

function splitLines(value: string): Array<Pick<DiffLine, "text" | "ending">> {
  return (value.match(/[^\n]*\n|[^\n]+$/g) ?? []).map((line) => {
    if (!line.endsWith("\n")) return { text: line, ending: "none" };
    if (line.endsWith("\r\n")) return { text: line.slice(0, -2), ending: "crlf" };
    return { text: line.slice(0, -1), ending: "lf" };
  });
}

function fullHunk(value: string, type: "add" | "delete"): DiffHunk[] {
  const lines = splitLines(value);
  if (!lines.length) return [];
  return [{
    id: "h0", oldStart: type === "add" ? 0 : 1, oldLines: type === "add" ? 0 : lines.length,
    newStart: type === "delete" ? 0 : 1, newLines: type === "delete" ? 0 : lines.length,
    lines: lines.map((line, index) => ({
      ...line, id: `h0:l${index}`, type,
      oldLine: type === "delete" ? index + 1 : null,
      newLine: type === "add" ? index + 1 : null,
    })),
  }];
}

/** Parses only Git's hunk body; filenames and patch headers never become action paths. */
function parseHunks(patch: Buffer): DiffHunk[] {
  const result: DiffHunk[] = [];
  let hunk: DiffHunk | undefined;
  let oldLine = 0;
  let newLine = 0;
  for (const line of text(patch).split("\n")) {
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

/** Applies exactly the chosen additions/deletions to the reviewed base, preserving all others. */
function compose(base: string, hunks: readonly DiffHunk[], take: (line: DiffLine) => boolean): string {
  const original = splitLines(base);
  const output: Array<Pick<DiffLine, "text" | "ending">> = [];
  let cursor = 0;
  for (const hunk of hunks) {
    const start = Math.max(0, hunk.oldStart - 1);
    if (start < cursor || start > original.length) throw new DiffError("UNSUPPORTED_DIFF", "Text hunk ranges do not match the file.");
    output.push(...original.slice(cursor, start));
    cursor = start;
    for (const line of hunk.lines) {
      if (line.type !== "add") {
        if (!original[cursor] || raw(original[cursor]!) !== raw(line)) {
          throw new DiffError("UNSUPPORTED_DIFF", "The text diff does not match the reviewed base; refresh before changing it.");
        }
        cursor++;
      }
      if (line.type === "context" || line.type === "delete" && !take(line) || line.type === "add" && take(line)) output.push(line);
    }
  }
  output.push(...original.slice(cursor));
  if (output.slice(0, -1).some((line) => line.ending === "none")) {
    throw new DiffError("INVALID_SELECTION", "Select both sides of the final-line replacement so the result preserves line boundaries.");
  }
  return output.map(raw).join("");
}

async function worktreeBytes(file: FileSnapshot, path: string, maxBytes: number): Promise<{ bytes: Buffer | null; size: number }> {
  const entry = file.worktree.find((item) => item.path === path);
  if (!entry || entry.kind === "missing") return { bytes: Buffer.alloc(0), size: 0 };
  if (entry.kind !== "file") return { bytes: null, size: 0 };
  const handle = await open(join(file.repositoryPath, path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile()) throw new DiffError("STALE_PREVIEW", "The file changed type; refresh the diff.");
    if (metadata.size > maxBytes) return { bytes: null, size: metadata.size };
    const bytes = await handle.readFile();
    if (createHash("sha256").update(bytes).digest("hex") !== entry.hash) {
      throw new DiffError("STALE_PREVIEW", "The file changed while its diff was being read; refresh the diff.");
    }
    return { bytes, size: bytes.length };
  } finally { await handle.close(); }
}

async function loadDiff(repositoryPath: string, path: string, group: DiffGroup, options: DiffOptions, git: ScopedGit): Promise<LoadedDiff> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error("Diff maxBytes must be a positive integer.");
  const status = await readStatus(repositoryPath, { signal: options.signal });
  const change = status.changes.find((item) => item.path === path);
  const originalPath = change?.originalPath;
  const file = await snapshotFile(repositoryPath, path, { originalPath, signal: options.signal });
  const index = file.indexEntries.find((entry) => entry.path === path && entry.stage === 0);
  const head = file.headEntries.find((entry) => entry.path === (originalPath ?? path));
  const working = file.worktree.find((entry) => entry.path === path);
  const oldEntry = group === "index" ? head : index;
  const newEntry = group === "index" ? index : undefined;
  const view: DiffSnapshot = {
    path, ...(originalPath ? { originalPath } : {}), group, fingerprint: file.fingerprint,
    kind: "text", reason: null,
    oldMode: oldEntry?.mode ?? null,
    newMode: group === "index" ? newEntry?.mode ?? null : working?.kind === "missing" ? null : working?.kind === "file" ? working.mode & 0o111 ? "100755" : "100644" : index?.mode ?? null,
    oldExists: Boolean(oldEntry), newExists: group === "index" ? Boolean(newEntry) : Boolean(working && working.kind !== "missing"),
    oldBytes: 0, newBytes: 0, baseText: null, hunks: [],
  };
  const result: LoadedDiff = { view, file, base: "", canonicalWorktree: Boolean(index) };
  const sizes = new Map<string, number>();
  const blobSize = async (entry: { oid: string; mode?: string } | undefined) => {
    if (!entry || entry.mode === "160000") return 0;
    const cached = sizes.get(entry.oid);
    if (cached !== undefined) return cached;
    const size = Number((await git(["cat-file", "-s", entry.oid], { signal: options.signal })).stdout.toString().trim());
    if (!Number.isSafeInteger(size) || size < 0) throw new Error("Git returned an invalid blob size.");
    sizes.set(entry.oid, size);
    return size;
  };
  view.oldBytes = await blobSize(oldEntry);
  view.newBytes = group === "index" ? await blobSize(newEntry) : working && (working.kind === "file" || working.kind === "symlink") ? (await lstat(join(file.repositoryPath, path))).size : 0;
  const bindDiff = () => {
    // The reviewed representation is part of the token, too: external clean-filter programs
    // can change their behavior without changing their command's config string.
    view.fingerprint = createHash("sha256").update(JSON.stringify([
      file.fingerprint, group, path, view.kind, view.oldMode, view.newMode,
      view.oldExists, view.newExists, view.oldBytes, view.newBytes, view.hunks,
    ])).digest("hex");
  };
  const unavailable = async (kind: DiffSnapshot["kind"], reason: string | null) => {
    view.kind = kind;
    view.reason = reason;
    view.hunks = [];
    await assertSnapshot(file, { signal: options.signal });
    bindDiff();
    return result;
  };
  if (file.indexEntries.some((entry) => entry.path === path && entry.stage !== 0)) return unavailable("conflict", "Resolve this conflicted file before selecting text changes; file viewing and conflict operations remain available.");
  if ([oldEntry?.mode, newEntry?.mode, index?.mode].some((mode) => mode === "160000")) return unavailable("unsupported", "This is a submodule change; manage its files in the discovered submodule repository.");
  if ([oldEntry?.mode, newEntry?.mode, index?.mode].some((mode) => mode === "120000") || working?.kind === "symlink" || working?.kind === "directory") return unavailable("unsupported", "Symbolic links and directory entries support file-level Git operations, not selective text changes.");
  const blob = async (entry: { oid: string } | undefined, limit = maxBytes): Promise<Buffer | null> => {
    if (!entry) return Buffer.alloc(0);
    const size = await blobSize(entry);
    if (entry === oldEntry) view.oldBytes = size;
    else view.newBytes = size;
    if (size > limit) return null;
    return (await git(["cat-file", "blob", entry.oid], { signal: options.signal, maxOutputBytes: limit + 1 })).stdout;
  };
  const oldPath = group === "index" ? originalPath ?? path : path;
  if (imageFormat(path) || imageFormat(oldPath)) {
    const before = await blob(oldEntry, IMAGE_MAX_BYTES);
    const after = group === "index" ? await blob(newEntry, IMAGE_MAX_BYTES) : (await worktreeBytes(file, path, IMAGE_MAX_BYTES)).bytes;
    view.image = await imagePreviews.compare(file.repositoryPath,
      { path: oldPath, exists: view.oldExists, size: view.oldBytes, bytes: before },
      { path, exists: view.newExists, size: view.newBytes, bytes: after });
    if (imageFormat(path) !== "svg" && imageFormat(oldPath) !== "svg") {
      return unavailable("image", null);
    }
  }
  const attributes = (await git(["check-attr", "-z", "diff", "--", path], { signal: options.signal })).stdout.toString("utf8").split("\0");
  const driver = attributes[2];
  if (driver === "unset") return unavailable("binary", "Git attributes mark this file as binary; file-level Git operations remain available.");
  if (driver && driver !== "set" && driver !== "unspecified") {
    const binaryDriver = await git(["config", "--bool", "--get", `diff.${driver}.binary`], { signal: options.signal, allowedExitCodes: [0, 1] });
    if (binaryDriver.status === 0 && binaryDriver.stdout.toString().trim() === "true") return unavailable("binary", "The configured Git diff driver marks this file as binary; file-level Git operations remain available.");
  }
  const old = await blob(oldEntry);
  let target: Buffer | null;
  if (group === "index") target = await blob(newEntry);
  else {
    const rawWorktree = await worktreeBytes(file, path, maxBytes);
    target = rawWorktree.bytes;
    view.newBytes = rawWorktree.size;
  }
  if (!old || !target) return unavailable("large", `Text diff exceeds the ${maxBytes}-byte preview limit. File-level Git operations remain available.`);
  try {
    result.base = text(old);
    if (!view.oldExists) view.hunks = fullHunk(text(target), "add");
    else if (!view.newExists) view.hunks = fullHunk(result.base, "delete");
    else {
      // Git applies repository clean filters, EOL rules, attributes and its configured diff
      // algorithm. Reconstructing its target from the patch avoids re-running clean filters on
      // already canonical index content or writing blobs merely to read a diff.
      const args = ["-c", "diff.suppressBlankEmpty=false", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--unified=3", "--output-indicator-new=+", "--output-indicator-old=-", "--output-indicator-context= "];
      if (group === "index") args.push(oldEntry!.oid, newEntry!.oid);
      else args.push("--", path);
      const patch = await git(args, { signal: options.signal, maxOutputBytes: maxBytes * 4 + 65_536, allowedExitCodes: [0, 1] });
      if (/^(?:Binary files |GIT binary patch)/m.test(patch.stdout.toString("utf8"))) return unavailable("binary", "Git treats this file as binary; file-level Git operations remain available.");
      view.hunks = parseHunks(patch.stdout);
      const canonicalTarget = compose(result.base, view.hunks, () => true);
      view.newBytes = Buffer.byteLength(canonicalTarget);
      if (view.newBytes > maxBytes) return unavailable("large", `Text diff exceeds the ${maxBytes}-byte preview limit. File-level Git operations remain available.`);
      if (group === "index" && canonicalTarget !== text(target)) throw new DiffError("UNSUPPORTED_DIFF", "Git's text diff did not reproduce the index content.");
    }
  } catch (error) {
    if (error instanceof DiffError && error.code === "UNSUPPORTED_DIFF") return unavailable("binary", error.message);
    if (error && typeof error === "object" && "code" in error && error.code === "OUTPUT_LIMIT") return unavailable("large", `Text diff exceeds the ${maxBytes}-byte preview limit. File-level Git operations remain available.`);
    throw error;
  }
  view.baseText = result.base;
  await assertSnapshot(file, { signal: options.signal });
  bindDiff();
  return result;
}

export async function readDiff(repositoryPath: string, path: string, group: DiffGroup, options: DiffOptions = {}): Promise<DiffSnapshot> {
  return (await loadDiff(repositoryPath, path, group, options, (args, settings) => runGit(repositoryPath, args, settings))).view;
}

/** Bind a file operation to the displayed diff and the server-owned file plan together. */
export async function assertReviewedDiff(file: FileSnapshot, group: DiffGroup, fingerprint: string): Promise<void> {
  const loaded = await loadDiff(file.repositoryPath, file.path, group, {}, (args, settings) => runGit(file.repositoryPath, args, settings));
  if (loaded.view.fingerprint !== fingerprint || loaded.file.fingerprint !== file.fingerprint) {
    throw new DiffError("STALE_PREVIEW", "The file, index or displayed diff changed. Refresh the diff before applying a file operation.");
  }
}

export async function applyDiffSelection(
  repositoryPath: string, path: string, group: DiffGroup, fingerprint: string,
  selection: DiffSelection, action: DiffAction, options: DiffOptions = {},
): Promise<void> {
  if (action === "unstage" ? group !== "index" : group !== "worktree") throw new DiffError("INVALID_SELECTION", "This action does not apply to the selected diff group.");
  await withRepositoryWrite(repositoryPath, async (git) => {
    const loaded = await loadDiff(repositoryPath, path, group, options, git);
    const { view, file } = loaded;
    if (view.fingerprint !== fingerprint) throw new DiffError("STALE_PREVIEW", "The file, index, HEAD or Git attributes changed. Refresh the diff before applying the selection.");
    if (view.kind !== "text") throw new DiffError("UNSUPPORTED_DIFF", view.reason ?? "This file has no selectable text diff.");
    const hunkIds = new Set(selection.hunkIds ?? []);
    const lineIds = new Set(selection.lineIds ?? []);
    const knownHunks = new Set(view.hunks.map((hunk) => hunk.id));
    const changes = view.hunks.flatMap((hunk) => hunk.lines.filter((line) => line.type !== "context"));
    const knownLines = new Set(changes.map((line) => line.id));
    if ([...hunkIds].some((id) => !knownHunks.has(id)) || [...lineIds].some((id) => !knownLines.has(id))) throw new DiffError("INVALID_SELECTION", "The selected lines or blocks are unavailable. Refresh and select them again.");
    const selected = new Set(changes.filter((line) => lineIds.has(line.id) || hunkIds.has(line.id.split(":")[0]!)).map((line) => line.id));
    if (!selected.size) throw new DiffError("INVALID_SELECTION", "Select at least one changed line or block.");
    const value = compose(loaded.base, view.hunks, (line) => action === "stage" ? selected.has(line.id) : !selected.has(line.id));
    const all = selected.size === changes.length;
    const exists = action === "stage" ? view.newExists || !all : action === "unstage" ? view.oldExists || !all : view.oldExists || !all;
    await assertSnapshot(file, { signal: options.signal });
    if (action === "discard") {
      if (!exists) { await removeWorktreeFile(file, { signal: options.signal }); return; }
      let contents: Buffer = Buffer.from(value, "utf8");
      if (loaded.canonicalWorktree) {
        const oid = (await git(["hash-object", "-w", "--stdin"], { input: contents, signal: options.signal })).stdout.toString().trim();
        contents = (await git(["cat-file", "--filters", `--path=${path}`, oid], { signal: options.signal, maxOutputBytes: Math.max(DEFAULT_MAX_BYTES, contents.length * 4 + 65_536) })).stdout;
      }
      await writeWorktreeFile(file, contents, { signal: options.signal });
      return;
    }
    const index = file.indexEntries.find((entry) => entry.path === path && entry.stage === 0);
    if (!exists) {
      if (index) await git(["update-index", "-z", "--index-info"], { input: `0 ${"0".repeat(index.oid.length)}\t${path}\0`, signal: options.signal });
      return;
    }
    // Partial unstage writes only destination content. A staged rename keeps its source deletion
    // and destination entry; reversing a rename patch here would incorrectly rename the file.
    const mode = index?.mode ?? (action === "unstage" ? view.oldMode : view.newMode) ?? "100644";
    const args = ["hash-object", "-w"];
    if (action === "stage" && !loaded.canonicalWorktree) args.push(`--path=${path}`);
    args.push("--stdin");
    const oid = (await git(args, { input: Buffer.from(value), signal: options.signal })).stdout.toString().trim();
    if (!/^[a-f\d]{40}(?:[a-f\d]{24})?$/.test(oid)) throw new Error("Git returned an invalid blob object ID.");
    await assertSnapshot(file, { signal: options.signal });
    await git(["update-index", "-z", "--index-info"], { input: `${mode} ${oid}\t${path}\0`, signal: options.signal });
  }, { signal: options.signal });
}
