import { createHash } from "node:crypto";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import type { Dirent, Stats } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { GitError, redactGitDiagnostic, runGit } from "./git-process.ts";

export interface Repository {
  /** Stable for a canonical working-directory path, including across rescans. */
  id: string;
  path: string;
  gitDirectory: string;
  commonDirectory: string;
  superproject?: string;
  source: "workspace" | "descendant" | "parent";
  kind: "repository" | "worktree" | "submodule";
}

export interface DiscoveryIssue {
  path: string;
  kind: "unreadable" | "git" | "bare" | "excluded";
  message: string;
}

export interface DiscoveryResult {
  root: string;
  repositories: Repository[];
  issues: DiscoveryIssue[];
  /** False when access/Git errors left part of the requested scope unknown. */
  complete: boolean;
  cancelled: boolean;
  scannedDirectories: number;
}

export interface DiscoveryProgress extends DiscoveryResult {
  phase: "scanning" | "complete" | "cancelled";
  pendingDirectories: number;
}

export interface DiscoveryFileSystem {
  readDirectory(path: string): Promise<Dirent[]>;
  realpath(path: string): Promise<string>;
  stat(path: string): Promise<Stats>;
  lstat(path: string): Promise<Stats>;
}

export interface DiscoveryOptions {
  /** Literal absolute paths inside root, or literal paths relative to root. No glob expansion. */
  exclusions?: readonly string[];
  signal?: AbortSignal;
  onProgress?: (progress: DiscoveryProgress) => void | Promise<void>;
  /** Filesystem capability injection also makes permission failures testable under privileged CI. */
  filesystem?: Partial<DiscoveryFileSystem>;
  /** Untrusted location hints, checked with the same rules as normal traversal. */
  priorityPaths?: readonly string[];
  onlyTargets?: boolean;
  /** Discover only these descendants, retaining the original workspace scope. */
  subtrees?: readonly string[];
  onDirectory?: (path: string, mtimeMs: number) => void;
}

const filesystem: DiscoveryFileSystem = {
  readDirectory: (path) => readdir(path, { withFileTypes: true }),
  realpath,
  stat,
  lstat,
};

class ScanCancelled extends Error {}
class ProgressFailure extends Error {
  constructor(readonly failure: unknown) { super("Discovery progress delivery failed."); }
}

function within(root: string, path: string): boolean {
  const suffix = relative(root, path);
  return suffix === "" || (!isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(`..${sep}`));
}

/** Git paths are data: remove only Git's record terminator, never significant whitespace. */
function gitPath(value: Buffer): string {
  return value.toString("utf8").replace(/\n$/, "");
}

function message(error: unknown): string {
  if (error instanceof GitError) return error.message;
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  const detail = error instanceof Error ? error.message : String(error);
  return redactGitDiagnostic(code ? `${code}: ${detail}` : detail).slice(0, 16_384);
}

/**
 * Scans every real descendant directory. Git ignore rules and conventional directory names do
 * not limit discovery; only explicit literal exclusions, directory symlinks, and .git metadata do.
 * This function only reads repositories and never enumerates out-of-scope worktrees.
 */
export async function discoverRepositories(root: string, options: DiscoveryOptions = {}): Promise<DiscoveryResult> {
  if (!isAbsolute(root) || root.includes("\0")) throw new Error("Discovery requires an absolute workspace directory.");
  const fs = { ...filesystem, ...options.filesystem };
  const state: DiscoveryResult = {
    root,
    repositories: [],
    issues: [],
    complete: false,
    cancelled: false,
    scannedDirectories: 0,
  };
  const pending: string[] = [];
  let nextDirectory = 0;
  const seenDirectories = new Set<string>();
  const inspectedRepositories = new Set<string>();
  const issueKeys = new Set<string>();
  let exclusions: string[] = [];

  const check = () => {
    if (options.signal?.aborted) throw new ScanCancelled();
  };
  const addIssue = (issue: DiscoveryIssue) => {
    const key = JSON.stringify([issue.path, issue.kind]);
    if (!issueKeys.has(key)) {
      issueKeys.add(key);
      state.issues.push(issue);
    }
  };
  const snapshot = (): DiscoveryResult => ({
    ...state,
    repositories: state.repositories.map((repository) => ({ ...repository })),
    issues: state.issues.map((issue) => ({ ...issue })),
  });
  const progress = async (phase: DiscoveryProgress["phase"] = "scanning") => {
    try {
      await options.onProgress?.({ ...snapshot(), phase, pendingDirectories: pending.length - nextDirectory });
    } catch (error) { throw new ProgressFailure(error); }
  };
  const excluded = (path: string) => exclusions.some((exclusion) => within(exclusion, path));
  const git = async (path: string, args: readonly string[]) => {
    check();
    try { return await runGit(path, args, { signal: options.signal, timeoutMs: 10_000, maxOutputBytes: 1024 * 1024 }); }
    catch (error) {
      if (options.signal?.aborted || error instanceof GitError && error.code === "ABORTED") throw new ScanCancelled();
      throw error;
    }
  };

  const inspect = async (path: string, source: Repository["source"], marker: boolean) => {
    check();
    if (inspectedRepositories.has(path)) return;
    inspectedRepositories.add(path);
    try {
      const bare = gitPath((await git(path, ["rev-parse", "--is-bare-repository"])).stdout);
      if (bare === "true") {
        addIssue({ path, kind: "bare", message: "Bare repository has no working directory; it is not a changes repository. In-scope descendant directories are still scanned." });
        return;
      }
      // A HEAD/objects/refs directory may just be ordinary data inside another repository.
      if (!marker) return;
      const top = await fs.realpath(gitPath((await git(path, ["rev-parse", "--show-toplevel"])).stdout));
      check();
      if (top !== path) throw new Error("The Git marker resolves to another working directory; discovery did not follow it outside this candidate.");
      const gitDirectory = await fs.realpath(gitPath((await git(path, ["rev-parse", "--absolute-git-dir"])).stdout));
      const commonDirectory = await fs.realpath(gitPath((await git(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).stdout));
      const superproject = gitPath((await git(path, ["rev-parse", "--show-superproject-working-tree"])).stdout);
      check();
      state.repositories.push({
        id: createHash("sha256").update(path).digest("hex"),
        path,
        gitDirectory,
        commonDirectory,
        ...(superproject ? { superproject: await fs.realpath(superproject) } : {}),
        source,
        kind: gitDirectory !== commonDirectory ? "worktree" : superproject ? "submodule" : "repository",
      });
    } catch (error) {
      if (error instanceof ScanCancelled || error instanceof ProgressFailure) throw error;
      addIssue({ path, kind: "git", message: message(error) });
    }
    await progress();
  };

  try {
    check();
    const requestedExclusions = (options.exclusions ?? []).map((value) => {
      if (!value || value.includes("\0")) throw new Error("Excluded paths must be non-empty literal paths without NUL bytes.");
      return value;
    });
    try {
      state.root = await fs.realpath(root);
      if (!(await fs.stat(state.root)).isDirectory()) throw new Error("Workspace path is not a directory.");
    } catch (error) {
      check();
      addIssue({ path: root, kind: "unreadable", message: message(error) });
      await progress("complete");
      return snapshot();
    }
    exclusions = [...new Set(requestedExclusions.map((value) => {
      const path = resolve(root, value);
      if (within(root, path)) return resolve(state.root, relative(root, path));
      if (isAbsolute(value) && within(state.root, path)) return path;
      throw new Error("Excluded paths must remain inside the workspace scan root.");
    }))];
    if (!options.subtrees) pending.push(state.root);
    await progress();
    check();

    // Find an actual ancestor marker before asking Git. A non-repository is normal, not a Git
    // failure, and Git diagnostics may be localized. Never enumerate `git worktree list`: that
    // would import unrelated worktrees outside the requested filesystem scope.
    try {
      let ancestor = state.root;
      while (true) {
        check();
        let marker = false;
        try { await fs.lstat(join(ancestor, ".git")); marker = true; }
        catch (error) {
          if (!(error && typeof error === "object" && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR"))) throw error;
        }
        if (marker) {
          if (ancestor !== state.root) await inspect(ancestor, "parent", true);
          else if (!excluded(ancestor)) await inspect(ancestor, "workspace", true);
          const parent = state.repositories.find((repo) => repo.path === ancestor);
          if (parent && within(parent.gitDirectory, state.root)) {
            addIssue({ path: state.root, kind: "git", message: "The workspace is inside Git metadata. Its metadata directories were not traversed." });
            pending.length = 0;
          }
          break;
        }
        // A bare repository ends Git's ancestor lookup. Its own working trees can still be
        // discovered below root by the main traversal, but it is never a changes repository.
        let bareCandidate = true;
        for (const name of ["HEAD", "config", "objects", "refs"]) {
          try { await fs.stat(join(ancestor, name)); }
          catch (error) {
            if (error && typeof error === "object" && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) { bareCandidate = false; break; }
            throw error;
          }
        }
        if (bareCandidate && gitPath((await git(ancestor, ["rev-parse", "--is-bare-repository"])).stdout) === "true") break;
        const parent = dirname(ancestor);
        if (parent === ancestor) break;
        ancestor = parent;
      }
    } catch (error) {
      if (error instanceof ScanCancelled || error instanceof ProgressFailure) throw error;
      addIssue({ path: state.root, kind: error instanceof GitError ? "git" : "unreadable", message: message(error) });
    }

    const checkedDirectory = async (hint: string) => {
        check();
        const path = resolve(hint);
        if (!within(state.root, path) || excluded(path)) return null;
        let current = state.root;
        for (const segment of relative(state.root, path).split(sep).filter(Boolean)) {
          if (segment.toLowerCase() === ".git") throw new Error("Repository hint enters Git metadata.");
          current = join(current, segment);
          const info = await fs.lstat(current);
          if (info.isSymbolicLink() || !info.isDirectory() || await fs.realpath(current) !== current) throw new Error("Repository hint changed identity.");
        }
        if (state.repositories.some(repository => within(repository.gitDirectory, path) || within(repository.commonDirectory, path))) return null;
        return path;
    };
    for (const hint of options.priorityPaths ?? []) {
      try {
        const path = await checkedDirectory(hint);
        if (!path) continue;
        await fs.lstat(join(path, ".git"));
        await inspect(path, path === state.root ? "workspace" : "descendant", true);
      } catch (error) { if (error instanceof ScanCancelled || error instanceof ProgressFailure) throw error; }
    }
    for (const subtree of options.subtrees ?? []) {
      try {
        const path = await checkedDirectory(subtree);
        if (path) pending.push(path);
      } catch (error) {
        if (error instanceof ScanCancelled || error instanceof ProgressFailure) throw error;
        addIssue({ path: subtree, kind: "unreadable", message: message(error) });
      }
    }
    if (options.onlyTargets) pending.length = 0;
    // Queue index avoids recursive call-stack limits and repeated Array.shift on deep scans.
    while (nextDirectory < pending.length) {
      check();
      const path = pending[nextDirectory++]!;
      if (excluded(path)) {
        addIssue({ path, kind: "excluded", message: "Skipped by an explicit workspace exclusion." });
        await progress();
        continue;
      }
      if (seenDirectories.has(path)) continue;
      seenDirectories.add(path);
      let entries: Dirent[];
      try {
        const current = await fs.lstat(path);
        if (current.isSymbolicLink() || !current.isDirectory()) throw new Error("Directory changed identity during discovery; refresh to rescan it.");
        entries = await fs.readDirectory(path);
        check();
        state.scannedDirectories++;
        options.onDirectory?.(path, current.mtimeMs);
      } catch (error) {
        if (error instanceof ScanCancelled) throw error;
        addIssue({ path, kind: "unreadable", message: message(error) });
        await progress();
        continue;
      }
      // Stable local order makes progress and explicit exclusions predictable without collecting
      // the entire directory tree up front. Dirent symlinks are never queued.
      entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
      const names = new Set(entries.map((entry) => entry.name));
      let markerName = names.has(".git") ? ".git" : undefined;
      // On case-insensitive filesystems Git also recognizes .GIT. On a case-sensitive one that
      // spelling is an ordinary directory and must remain in scope.
      const alternateMarker = entries.find((entry) => entry.name.toLowerCase() === ".git");
      if (!markerName && alternateMarker) {
        try { await fs.lstat(join(path, ".git")); markerName = alternateMarker.name; }
        catch (error) {
          if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) {
            addIssue({ path: join(path, ".git"), kind: "unreadable", message: message(error) });
          }
        }
      }
      const marker = markerName !== undefined;
      const bareCandidate = names.has("HEAD") && names.has("config") && names.has("objects") && names.has("refs");
      if (marker || bareCandidate) await inspect(path, path === state.root ? "workspace" : "descendant", marker);
      for (const entry of entries) {
        check();
        if (entry.name === ".git" || entry.name === markerName || entry.isSymbolicLink() || !entry.isDirectory()) continue;
        const child = join(path, entry.name);
        // Parents and root were canonicalized. Real directories beneath them retain canonical
        // spelling, but a replaced path must never silently redirect scanning through a symlink.
        try {
          const canonical = await fs.realpath(child);
          if (canonical !== child) {
            addIssue({ path: child, kind: "unreadable", message: "Directory changed identity during discovery; refresh to rescan it without following a directory symlink." });
            continue;
          }
          pending.push(canonical);
        } catch (error) {
          addIssue({ path: child, kind: "unreadable", message: message(error) });
        }
      }
      await progress();
    }
    check();
    pending.length = 0;
    nextDirectory = 0;
    state.complete = !state.issues.some((issue) => issue.kind === "unreadable" || issue.kind === "git");
    await progress("complete");
    return snapshot();
  } catch (error) {
    if (error instanceof ProgressFailure) throw error.failure;
    if (!(error instanceof ScanCancelled)) throw error;
    state.cancelled = true;
    state.complete = false;
    try { await progress("cancelled"); }
    catch (error) { if (error instanceof ProgressFailure) throw error.failure; throw error; }
    return snapshot();
  }
}
