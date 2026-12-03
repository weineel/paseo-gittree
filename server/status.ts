import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { GitError, runGit } from "./git-process.ts";

export type Change = {
  path: string;
  originalPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  kind: "ordinary" | "rename" | "untracked" | "conflict";
  submodule?: string;
};

export type RepositoryStatus = {
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  changes: Change[];
  operation: "merge" | "rebase" | "cherry-pick" | "revert" | null;
  /**
   * A refresh hint, NOT an authorization token for a destructive operation.
   * Includes status bytes, HEAD, index metadata and changed-path metadata.
   * Metadata can miss same-size edits with restored timestamps, and the reads
   * are not atomic. Diff/write operations must validate their own byte content.
   */
  fingerprint: string;
  /** Refreshes reference/config controls without changing file-content hints. */
  referencesFingerprint?: string;
};

export type ParsedStatus = Omit<RepositoryStatus, "operation" | "fingerprint" | "referencesFingerprint">;

export class StatusParseError extends Error {
  readonly code = "INVALID_STATUS";

  constructor(message: string) {
    super(`Cannot read Git status: ${message}`);
    this.name = "StatusParseError";
  }
}

function decode(record: Buffer): string {
  try {
    // The public path contract is UTF-8 strings. Refuse unsupported byte names
    // rather than replacing bytes and allowing later actions on the wrong file.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(record);
  } catch {
    throw new StatusParseError("a path or record is not valid UTF-8.");
  }
}

function splitPrefix(record: string, count: number): { fields: string[]; path: string } {
  const fields: string[] = [];
  let start = 0;
  for (let index = 0; index < count; index++) {
    const separator = record.indexOf(" ", start);
    if (separator <= start) throw new StatusParseError("a change record is incomplete.");
    fields.push(record.slice(start, separator));
    start = separator + 1;
  }
  const path = record.slice(start);
  if (!path) throw new StatusParseError("a change record has no path.");
  return { fields, path };
}

/** Parse Git's NUL-delimited porcelain-v2 output, including rename source paths. */
export function parseStatus(buffer: Buffer, onEntry?: (path: string, index: string, base: string) => void): ParsedStatus {
  if (!buffer.length || buffer[buffer.length - 1] !== 0) {
    throw new StatusParseError("the response is empty or truncated.");
  }
  const result: ParsedStatus = {
    branch: null,
    head: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    changes: [],
  };
  let sawHead = false;
  let sawBranch = false;
  let offset = 0;
  const next = () => {
    const end = buffer.indexOf(0, offset);
    if (end < 0) throw new StatusParseError("a record is truncated.");
    const record = decode(buffer.subarray(offset, end));
    offset = end + 1;
    return record;
  };
  while (offset < buffer.length) {
    const record = next();
    if (record.startsWith("# ")) {
      const separator = record.indexOf(" ", 2);
      if (separator < 0) throw new StatusParseError("a branch header is incomplete.");
      const key = record.slice(2, separator);
      const value = record.slice(separator + 1);
      if (key === "branch.oid") {
        if (value !== "(initial)" && !/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(value)) {
          throw new StatusParseError("the HEAD object ID is invalid.");
        }
        result.head = value === "(initial)" ? null : value;
        sawHead = true;
      } else if (key === "branch.head") {
        if (!value) throw new StatusParseError("the branch header has no value.");
        result.branch = value === "(detached)" ? null : value;
        sawBranch = true;
      } else if (key === "branch.upstream") {
        if (!value) throw new StatusParseError("the upstream header has no value.");
        result.upstream = value;
      } else if (key === "branch.ab") {
        const counts = /^\+(\d+) -(\d+)$/.exec(value);
        if (!counts) throw new StatusParseError("upstream counts are invalid.");
        result.ahead = Number(counts[1]);
        result.behind = Number(counts[2]);
        if (!Number.isSafeInteger(result.ahead) || !Number.isSafeInteger(result.behind)) {
          throw new StatusParseError("upstream counts exceed the supported range.");
        }
      }
      // Git explicitly allows additional headers; they are not change records.
      continue;
    }
    if (record.startsWith("? ")) {
      const path = record.slice(2);
      if (!path) throw new StatusParseError("an untracked record has no path.");
      result.changes.push({ path, indexStatus: "?", worktreeStatus: "?", kind: "untracked" });
      continue;
    }
    if (record.startsWith("! ")) continue; // Ignored paths are not local changes.
    const type = record[0];
    if (type !== "1" && type !== "2" && type !== "u") {
      throw new StatusParseError("an unsupported change record was returned.");
    }
    const { fields, path } = splitPrefix(record, type === "1" ? 8 : type === "2" ? 9 : 10);
    const xy = fields[1];
    const submodule = fields[2];
    if (!/^[.MADRCUT]{2}$/.test(xy) || !/^(?:N\.\.\.|S[.C][.M][.U])$/.test(submodule)) {
      throw new StatusParseError("change flags are invalid.");
    }
    const change: Change = {
      path,
      indexStatus: xy[0],
      worktreeStatus: xy[1],
      kind: type === "1" ? "ordinary" : type === "2" ? "rename" : "conflict",
      ...(submodule.startsWith("S") ? { submodule } : {}),
    };
    if (type === "2") {
      if (offset >= buffer.length) throw new StatusParseError("a rename record has no source path.");
      change.originalPath = next();
      if (!change.originalPath) throw new StatusParseError("a rename source path is empty.");
    }
    const index = type === "u" ? fields.slice(3).join(" ") : [fields[4], fields[7]].join(" ");
    const base = type === "u" ? index : [fields[3], fields[6], change.originalPath ?? ""].join(" ");
    onEntry?.(path, index, base);
    result.changes.push(change);
  }
  if (!sawHead || !sawBranch) throw new StatusParseError("required branch headers are missing.");
  return result;
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new GitError({ code: "ABORTED", category: "cancelled", message: "Git status reading cancelled." });
}

async function metadata(path: string): Promise<string[]> {
  try {
    const value = await lstat(path, { bigint: true });
    return [value.dev, value.ino, value.mode, value.size, value.mtimeNs, value.ctimeNs].map(String);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return ["missing"];
    throw error;
  }
}

async function operationIn(gitDirectory: string): Promise<RepositoryStatus["operation"]> {
  const markers = ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"];
  const present = await Promise.all(markers.map(async (marker) => (await metadata(join(gitDirectory, marker)))[0] !== "missing"));
  if (present[0] || present[1]) return "rebase";
  if (present[2]) return "merge";
  if (present[3]) return "cherry-pick";
  if (present[4]) return "revert";
  return null;
}

function gitPath(value: Buffer): string {
  const path = decode(value).replace(/\r?\n$/, "");
  if (!isAbsolute(path)) throw new StatusParseError("Git returned a non-absolute repository path.");
  return path;
}

export type FileVersions = Map<string, { index: string; worktree: string }>;

export async function readStatus(repositoryPath: string, options: { signal?: AbortSignal; references?: boolean; fileVersions?: FileVersions } = {}): Promise<RepositoryStatus> {
  const { signal } = options;
  checkAbort(signal);
  const [raw, rootResult, indexResult, directoryResult, refs, configuration] = await Promise.all([
    runGit(repositoryPath, ["--no-optional-locks", "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--ignore-submodules=none"], { signal }),
    runGit(repositoryPath, ["rev-parse", "--path-format=absolute", "--show-toplevel"], { signal }),
    runGit(repositoryPath, ["rev-parse", "--path-format=absolute", "--git-path", "index"], { signal }),
    runGit(repositoryPath, ["rev-parse", "--path-format=absolute", "--git-dir"], { signal }),
    options.references === false ? null : runGit(repositoryPath, ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)"], { signal }),
    options.references === false ? null : runGit(repositoryPath, ["config", "--null", "--list", "--show-origin", "--show-scope"], { signal }),
  ]);
  const versions = options.fileVersions;
  const parsed = parseStatus(raw.stdout, versions && ((path, index, base) => {
    versions.set(path, { index: JSON.stringify([base, index]), worktree: index });
  }));
  const root = gitPath(rootResult.stdout);
  const index = gitPath(indexResult.stdout);
  const gitDirectory = gitPath(directoryResult.stdout);
  const [indexMetadata, operation] = await Promise.all([metadata(index), operationIn(gitDirectory)]);
  const fingerprint = createHash("sha256");
  fingerprint.update(raw.stdout);
  fingerprint.update(JSON.stringify([root, indexMetadata, operation]));
  // Bounded metadata work prevents a large untracked tree from starting an
  // unbounded number of filesystem requests. No file contents are read here.
  const paths = [...new Set(parsed.changes.flatMap((change) => change.originalPath ? [change.path, change.originalPath] : [change.path]))].sort();
  for (let offset = 0; offset < paths.length; offset += 32) {
    checkAbort(signal);
    const batch = paths.slice(offset, offset + 32);
    const records = await Promise.all(batch.map(async (path) => [path, await metadata(join(root, path))] as const));
    for (const [path, stamp] of records) {
      fingerprint.update(JSON.stringify([path, stamp]));
      if (versions) {
        const entry = versions.get(path) ?? { index: "", worktree: "" };
        entry.worktree = JSON.stringify([entry.worktree, stamp]);
        versions.set(path, entry);
      }
    }
  }
  checkAbort(signal);
  return { ...parsed, operation, fingerprint: fingerprint.digest("hex"), ...(refs && configuration ? { referencesFingerprint: createHash("sha256").update(refs.stdout).update("\0").update(configuration.stdout).digest("hex") } : {}) };
}
