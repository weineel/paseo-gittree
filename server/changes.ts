import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readlink, realpath, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, posix } from "node:path";
import { GitError, redactGitDiagnostic, runGit, withRepositoryWrite } from "./git-process.ts";
import { readStatus, type Change, type RepositoryStatus } from "./status.ts";

export class ChangeError extends Error {
  constructor(readonly code: "INVALID_SCOPE" | "STALE_PREVIEW" | "UNSUPPORTED_CHANGE" | "INVALID_ACTION", message: string) {
    super(message);
    this.name = "ChangeError";
  }
}

export interface IndexEntry { path: string; mode: string; oid: string; stage: number }
export interface HeadEntry { path: string; mode: string; oid: string }
export interface WorktreeEntry { path: string; kind: "file" | "symlink" | "directory" | "missing"; mode: number; hash: string }
export interface FileSnapshot {
  repositoryPath: string;
  path: string;
  originalPath?: string;
  head: string | null;
  indexEntries: IndexEntry[];
  headEntries: HeadEntry[];
  worktree: WorktreeEntry[];
  /** SHA-256 over the exact relevant index entries, HEAD, content hashes and attributes/config. */
  fingerprint: string;
}

export interface ChangeTarget extends Change {
  snapshot: FileSnapshot;
  deleteUntracked: boolean;
}
export interface ChangeIssue { path: string; error: string; code: string }
export interface ChangePreview {
  repositoryPath: string;
  group: "index" | "worktree";
  paths: string[];
  targets: ChangeTarget[];
  issues: ChangeIssue[];
  warnings: Array<{ path: string; kind: "untracked-deletion"; message: string }>;
  token: string;
}
export interface ChangesResult {
  results: Array<{ path: string; ok: boolean; error?: string; code?: string }>;
  status: RepositoryStatus | null;
  statusError?: string;
}

type Options = { signal?: AbortSignal };
interface RepositoryContext { root: string; head: string | null; configHash: string; signal?: AbortSignal }
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const decode = (value: Buffer) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(value);
const stripTerminator = (value: Buffer) => decode(value).replace(/\n$/, "");

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new GitError({ code: "ABORTED", category: "cancelled", message: "Git change operation cancelled." });
}

function filePath(path: string, allowRoot = false): string {
  if (allowRoot && path === ".") return path;
  const windowsUnsafe = process.platform === "win32" && (/[\\:]/.test(path) || path.split("/").some((part) => /[ .]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part)));
  if (!path || path.includes("\0") || isAbsolute(path) || /^[a-z]:[\\/]/i.test(path) || windowsUnsafe || path.split("/").some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git")) {
    throw new ChangeError("INVALID_SCOPE", "Select a literal path inside this repository, outside Git metadata.");
  }
  return path;
}

async function exists(path: string) {
  try { return await lstat(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

async function context(repositoryPath: string, options: Options): Promise<RepositoryContext> {
  checkAbort(options.signal);
  if (!isAbsolute(repositoryPath)) throw new ChangeError("INVALID_SCOPE", "An absolute discovered repository path is required; no fallback directory was used.");
  const root = await realpath(repositoryPath);
  const top = stripTerminator((await runGit(root, ["rev-parse", "--show-toplevel"], options)).stdout);
  if (await realpath(top) !== root) throw new ChangeError("INVALID_SCOPE", "The operation requires the discovered repository's own working-directory root.");
  const [headResult, config] = await Promise.all([
    runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], { ...options, allowedExitCodes: [0, 1] }),
    runGit(root, ["config", "--null", "--list", "--show-origin", "--show-scope"], options),
  ]);
  return { root, head: headResult.status === 0 ? stripTerminator(headResult.stdout) : null, configHash: sha(config.stdout), signal: options.signal };
}

/** Refuses ancestor symlinks and nested repositories; a leaf symlink is data, never traversed. */
async function safePath(root: string, path: string, allowGitlink = false) {
  filePath(path);
  const pieces = path.split("/");
  let current = root;
  for (let index = 0; index < pieces.length; index++) {
    current = join(current, pieces[index]);
    const entry = await exists(current);
    if (!entry) return current === join(root, path) ? current : join(root, path);
    const leaf = index === pieces.length - 1;
    if (!leaf && (entry.isSymbolicLink() || !entry.isDirectory())) {
      throw new ChangeError("INVALID_SCOPE", "The selected path traverses a symlink or a non-directory parent.");
    }
    if (entry.isDirectory()) {
      if (await exists(join(current, "HEAD")) && (await exists(join(current, "objects")))?.isDirectory() && (await exists(join(current, "refs")))?.isDirectory()) {
        const bare = await runGit(current, ["rev-parse", "--is-bare-repository"], { allowedExitCodes: [0, 128] });
        if (bare.status !== 0 || stripTerminator(bare.stdout) === "true") throw new ChangeError("INVALID_SCOPE", "The selected path belongs to a nested bare repository or its identity cannot be verified; its metadata cannot be changed through the parent.");
      }
      if (await exists(join(current, ".git"))) {
        if (!leaf || !allowGitlink) throw new ChangeError("INVALID_SCOPE", "The selected path belongs to a nested repository. Select that repository instead.");
      } else if (leaf && !allowGitlink) {
        throw new ChangeError("INVALID_SCOPE", "A directory must be expanded into explicit repository files before changing it.");
      }
    }
  }
  return current;
}

function parseIndex(value: Buffer): IndexEntry[] {
  return decode(value).split("\0").filter(Boolean).map((record) => {
    const tab = record.indexOf("\t");
    const prefix = record.slice(0, tab).split(" ");
    if (tab < 0 || prefix.length !== 3 || !/^\d{6}$/.test(prefix[0]) || !/^[a-f\d]{40}(?:[a-f\d]{24})?$/.test(prefix[1]) || !/^[0-3]$/.test(prefix[2])) throw new Error("Git returned an invalid index record.");
    return { mode: prefix[0], oid: prefix[1], stage: Number(prefix[2]), path: record.slice(tab + 1) };
  });
}

function parseTree(value: Buffer): HeadEntry[] {
  return decode(value).split("\0").filter(Boolean).map((record) => {
    const tab = record.indexOf("\t");
    const [mode, , oid] = record.slice(0, tab).split(" ");
    if (tab < 0 || !/^\d{6}$/.test(mode) || !/^[a-f\d]{40}(?:[a-f\d]{24})?$/.test(oid)) throw new Error("Git returned an invalid tree record.");
    return { mode, oid, path: record.slice(tab + 1) };
  });
}

async function workingEntry(ctx: RepositoryContext, path: string, gitlink: boolean): Promise<WorktreeEntry> {
  const absolute = await safePath(ctx.root, path, gitlink);
  const info = await exists(absolute);
  if (!info) return { path, kind: "missing", mode: 0, hash: sha("missing") };
  if (info.isSymbolicLink()) {
    const target = await readlink(absolute, { encoding: "buffer" });
    await safePath(ctx.root, path, gitlink);
    return { path, kind: "symlink", mode: info.mode, hash: sha(target) };
  }
  if (info.isDirectory() && gitlink) {
    const childRoot = await runGit(absolute, ["rev-parse", "--show-toplevel"], { signal: ctx.signal, allowedExitCodes: [0, 128] });
    let head = "uninitialized";
    if (childRoot.status === 0 && await realpath(stripTerminator(childRoot.stdout)) === absolute) {
      const childHead = await runGit(absolute, ["rev-parse", "--verify", "--quiet", "HEAD"], { signal: ctx.signal, allowedExitCodes: [0, 1] });
      head = childHead.status === 0 ? stripTerminator(childHead.stdout) : "unborn";
    }
    return { path, kind: "directory", mode: info.mode, hash: sha(head) };
  }
  if (!info.isFile()) throw new ChangeError("UNSUPPORTED_CHANGE", "Only regular files, symlink entries and tracked submodule pointers are supported.");
  const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await handle.stat({ bigint: true });
    const hash = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false, signal: ctx.signal })) hash.update(chunk);
    const after = await handle.stat({ bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs || before.mode !== after.mode) {
      throw new ChangeError("STALE_PREVIEW", "The file changed while it was being read. Refresh and review it again.");
    }
    await safePath(ctx.root, path, gitlink);
    const current = await lstat(absolute, { bigint: true });
    if (current.dev !== after.dev || current.ino !== after.ino || current.mtimeNs !== after.mtimeNs || current.ctimeNs !== after.ctimeNs) throw new ChangeError("STALE_PREVIEW", "The file was replaced while it was being read. Refresh and review it again.");
    return { path, kind: "file", mode: Number(after.mode), hash: hash.digest("hex") };
  } finally { await handle.close(); }
}

async function snapshotIn(ctx: RepositoryContext, path: string, originalPath?: string): Promise<FileSnapshot> {
  filePath(path);
  if (originalPath !== undefined) filePath(originalPath);
  const paths = [...new Set(originalPath ? [path, originalPath] : [path])].sort();
  const [index, tree, attributes] = await Promise.all([
    runGit(ctx.root, ["ls-files", "--stage", "--full-name", "-z", "--", ...paths], { signal: ctx.signal }),
    ctx.head ? runGit(ctx.root, ["ls-tree", "--full-tree", "-z", ctx.head, "--", ...paths], { signal: ctx.signal }) : null,
    runGit(ctx.root, ["check-attr", "--all", "-z", "--", ...paths], { signal: ctx.signal }),
  ]);
  const indexEntries = parseIndex(index.stdout);
  const headEntries = tree ? parseTree(tree.stdout) : [];
  const worktree = await Promise.all(paths.map((entryPath) => {
    const indexed = indexEntries.filter((entry) => entry.path === entryPath);
    const gitlink = indexed.length ? indexed.some((entry) => entry.mode === "160000") : headEntries.some((entry) => entry.path === entryPath && entry.mode === "160000");
    return workingEntry(ctx, entryPath, gitlink);
  }));
  checkAbort(ctx.signal);
  const snapshot = { repositoryPath: ctx.root, path, ...(originalPath ? { originalPath } : {}), head: ctx.head, indexEntries, headEntries, worktree };
  return { ...snapshot, fingerprint: sha(JSON.stringify([snapshot, ctx.configHash, sha(attributes.stdout)])) };
}

/** Byte-content hashes are server data. Keep snapshots in memory, never trust a client-supplied one. */
export async function snapshotFile(repositoryPath: string, path: string, options: Options & { originalPath?: string } = {}): Promise<FileSnapshot> {
  return snapshotIn(await context(repositoryPath, options), path, options.originalPath);
}

export async function assertSnapshot(snapshot: FileSnapshot, options: Options = {}): Promise<void> {
  const current = await snapshotFile(snapshot.repositoryPath, snapshot.path, { ...options, originalPath: snapshot.originalPath });
  if (current.fingerprint !== snapshot.fingerprint) throw new ChangeError("STALE_PREVIEW", "The file, index, HEAD, or Git attributes/configuration changed. Refresh and review it again.");
}

function issue(path: string, error: unknown): ChangeIssue {
  return { path, error: redactGitDiagnostic(error instanceof Error ? error.message : String(error)), code: error instanceof ChangeError || error instanceof GitError ? error.code : "FILESYSTEM_ERROR" };
}

export async function previewChanges(repositoryPath: string, group: "index" | "worktree", paths: string[], options: Options & { directoryScope?: string } = {}): Promise<ChangePreview> {
  if (group !== "index" && group !== "worktree") throw new ChangeError("INVALID_ACTION", "Select the index or working-tree group.");
  const ctx = await context(repositoryPath, options);
  const directoryScope = options.directoryScope === undefined ? undefined : filePath(options.directoryScope, true);
  // Git represents an untracked embedded repository as `nested/`. Accept that
  // literal directory selector while still rejecting traversal or empty parts.
  const selectors = [...new Set(paths.map((path) => filePath(path.endsWith("/") && path !== "/" ? path.slice(0, -1) : path, true)))];
  const status = await readStatus(ctx.root, options);
  const scopes = await Promise.all(selectors.map(async (path) => ({ path, directory: path === "." || (await exists(join(ctx.root, path)))?.isDirectory() === true || status.changes.some((change) => change.path.startsWith(`${path}/`) || change.originalPath?.startsWith(`${path}/`)) })));
  const contains = (scope: typeof scopes[number], path: string) => scope.path === "." || path === scope.path || scope.directory && path.startsWith(`${scope.path}/`);
  const preview: ChangePreview = { repositoryPath: ctx.root, group, paths: selectors, targets: [], issues: [], warnings: [], token: randomUUID() };
  for (const change of status.changes) {
    if (!scopes.some((scope) => contains(scope, change.path) || change.originalPath && contains(scope, change.originalPath))) continue;
    if (change.kind === "conflict") {
      preview.issues.push({ path: change.path, code: "UNSUPPORTED_CHANGE", error: "Resolve conflicts through the explicit conflict workflow before ordinary change operations." });
      continue;
    }
    const selected = group === "index" ? change.indexStatus !== "." && change.indexStatus !== "?" : change.kind === "untracked" || change.worktreeStatus !== ".";
    if (!selected) continue;
    if (directoryScope && directoryScope !== "." && [change.path, ...(change.originalPath ? [change.originalPath] : [])].some(path => path !== directoryScope && !path.startsWith(`${directoryScope}/`))) {
      preview.issues.push({ path: change.path, code: "INVALID_SCOPE", error: "This rename crosses the selected directory boundary. Select the file or both paths explicitly." });
      continue;
    }
    if (change.originalPath && !scopes.some((scope) => !scope.directory && (scope.path === change.path || scope.path === change.originalPath)) && ![change.path, change.originalPath].every((path) => scopes.some((scope) => contains(scope, path)))) {
      preview.issues.push({ path: change.path, code: "INVALID_SCOPE", error: "This rename crosses the selected directory boundary. Select the file or both paths explicitly." });
      continue;
    }
    try {
      const snapshot = await snapshotIn(ctx, change.path, change.originalPath);
      preview.targets.push({ ...change, snapshot, deleteUntracked: group === "worktree" && change.kind === "untracked" });
      if (group === "worktree" && change.kind === "untracked") preview.warnings.push({ path: change.path, kind: "untracked-deletion", message: "Discarding this untracked file deletes its directory entry; Git cannot restore it." });
    } catch (error) {
      checkAbort(options.signal);
      preview.issues.push(issue(change.path, error));
    }
  }
  return preview;
}

/** Requires an enclosing withRepositoryWrite scope; never follows a leaf symlink. */
export async function writeWorktreeFile(snapshot: FileSnapshot, contents: Buffer, options: Options = {}): Promise<void> {
  await assertSnapshot(snapshot, options);
  const entry = snapshot.worktree.find((item) => item.path === snapshot.path)!;
  if (entry.kind !== "file" && entry.kind !== "missing") throw new ChangeError("UNSUPPORTED_CHANGE", "Partial text replacement requires a regular file or a missing file.");
  const absolute = await safePath(snapshot.repositoryPath, snapshot.path);
  const parent = dirname(absolute);
  let current = snapshot.repositoryPath;
  for (const segment of posix.dirname(snapshot.path).split("/")) {
    if (segment === ".") continue;
    current = join(current, segment);
    try { await mkdir(current); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink() || await exists(join(current, ".git"))) throw new ChangeError("INVALID_SCOPE", "A parent directory changed identity. Refresh before writing.");
  }
  const temporary = join(parent, `.gittree-${randomUUID()}`);
  const candidates = snapshot.indexEntries.filter(item => item.path === snapshot.path);
  const indexMode = (candidates.find(item => item.stage === 0) ?? candidates.find(item => item.stage === 2) ?? candidates.find(item => item.stage === 3))?.mode;
  const mode = entry.kind === "file" ? entry.mode & 0o777 : indexMode === "100755" ? 0o755 : 0o644;
  let ownsTemporary = false;
  try {
    const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), mode);
    ownsTemporary = true;
    try { await handle.writeFile(contents, { signal: options.signal }); await handle.chmod(mode); }
    finally { await handle.close(); }
    await assertSnapshot(snapshot, options);
    await safePath(snapshot.repositoryPath, snapshot.path);
    await rename(temporary, absolute);
    ownsTemporary = false;
  } finally { if (ownsTemporary) await unlink(temporary).catch(() => {}); }
}

/** Requires an enclosing write scope; removes only the validated untracked entry itself. */
export async function removeWorktreeFile(snapshot: FileSnapshot, options: Options = {}): Promise<void> {
  await assertSnapshot(snapshot, options);
  if (snapshot.indexEntries.some((entry) => entry.path === snapshot.path)) throw new ChangeError("UNSUPPORTED_CHANGE", "Tracked entries cannot be removed by the untracked-file operation.");
  const entry = snapshot.worktree.find((item) => item.path === snapshot.path)!;
  if (entry.kind !== "file" && entry.kind !== "symlink") throw new ChangeError("UNSUPPORTED_CHANGE", "Only an explicit untracked file or symlink entry can be deleted.");
  await unlink(await safePath(snapshot.repositoryPath, snapshot.path));
}

export async function applyChanges(repositoryPath: string, preview: ChangePreview, action: "stage" | "unstage" | "discard", options: Options = {}): Promise<ChangesResult> {
  const root = (await context(repositoryPath, options)).root;
  if (root !== preview.repositoryPath || preview.targets.some((target) => target.snapshot.repositoryPath !== root || target.path !== target.snapshot.path || target.originalPath !== target.snapshot.originalPath)) throw new ChangeError("INVALID_SCOPE", "The preview belongs to a different repository or target.");
  if (!(action === "unstage" && preview.group === "index" || (action === "stage" || action === "discard") && preview.group === "worktree")) throw new ChangeError("INVALID_ACTION", "The action does not match the previewed change group.");
  return withRepositoryWrite(root, async (git) => {
    const results: ChangesResult["results"] = preview.issues.map((entry) => ({ ...entry, ok: false }));
    for (let index = 0; index < preview.targets.length; index++) {
      if (options.signal?.aborted) {
        results.push(...preview.targets.slice(index).map(target => ({ path: target.path, ok: false, code: "ABORTED", error: "Operation cancelled; this file was not processed." })));
        break;
      }
      const target = preview.targets[index]!;
      try {
        await assertSnapshot(target.snapshot, options);
        const pair = [...new Set(target.originalPath ? [target.path, target.originalPath] : [target.path])];
        if (action === "stage") {
          const stagePaths = pair.filter((path) => path === target.path || target.snapshot.indexEntries.some((entry) => entry.path === path));
          await git(["add", "-A", "--", ...stagePaths]);
        } else if (action === "unstage") {
          await git(target.snapshot.head ? ["restore", "--staged", "--source=HEAD", "--", ...pair] : ["rm", "--cached", "--force", "--ignore-unmatch", "--", ...pair]);
        } else if (target.deleteUntracked) {
          await removeWorktreeFile(target.snapshot, options);
        } else {
          if (target.snapshot.indexEntries.some((entry) => entry.mode === "160000")) throw new ChangeError("UNSUPPORTED_CHANGE", "Discard the submodule's files in that repository; this action does not rewrite its checkout.");
          await git(["restore", "--worktree", "--", target.path]);
        }
        results.push({ path: target.path, ok: true });
      } catch (error) {
        results.push({ ...issue(target.path, error), ok: false });
      }
    }
    try { return { results, status: await readStatus(root, options.signal?.aborted ? { signal: AbortSignal.timeout(5_000) } : options) }; }
    catch (error) { return { results, status: null, statusError: issue("", error).error }; }
  }, options);
}
