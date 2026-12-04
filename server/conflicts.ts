import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { ConflictView } from "../shared/conflicts.ts";
import { assertSnapshot, ChangeError, snapshotFile, writeWorktreeFile, type FileSnapshot } from "./changes.ts";
import { withRepositoryWrite, operationIssueCode, redactGitDiagnostic } from "./git-process.ts";
import { readStatus, type RepositoryStatus } from "./status.ts";

const MAX_BYTES = 1024 * 1024;
type Options = { signal?: AbortSignal };
export interface ConflictResult {
  action: "saved" | "resolved";
  results?: Array<{ path: string; ok: boolean; error?: string; code?: string }>;
  status: RepositoryStatus | null; statusError?: string;
}
export interface ResolutionPlan {
  repositoryPath: string;
  targets: Array<{ view: ConflictView; snapshot: FileSnapshot }>;
  issues: Array<{ path: string; error: string; code?: string }>;
}

const diagnostic = (error: unknown) => redactGitDiagnostic(error instanceof Error ? error.message : String(error));
const stale = () => new ChangeError("STALE_PREVIEW", "Conflict content or index changed. Reload the file before saving or marking it resolved.");

async function conflictSnapshot(repositoryPath: string, path: string, options: Options) {
  const status = await readStatus(repositoryPath, options);
  if (!status.changes.some(change => change.path === path && change.kind === "conflict")) throw new ChangeError("STALE_PREVIEW", "This file is no longer conflicted. Refresh the repository.");
  const snapshot = await snapshotFile(repositoryPath, path, options);
  if (!snapshot.indexEntries.some(entry => entry.path === path && entry.stage > 0)) throw stale();
  return snapshot;
}

async function viewOf(snapshot: FileSnapshot, options: Options): Promise<ConflictView> {
  const working = snapshot.worktree.find(entry => entry.path === snapshot.path);
  const view: ConflictView = {
    path: snapshot.path, fingerprint: snapshot.fingerprint, exists: Boolean(working && working.kind !== "missing"),
    kind: "text", content: null, bytes: 0, reason: null, lineEnding: "lf", markers: false,
    stages: snapshot.indexEntries.filter(entry => entry.path === snapshot.path).map(({ stage, mode, oid }) => ({ stage, mode, oid })),
  };
  if (!working || working.kind === "missing") { view.kind = "missing"; view.reason = "The working file is deleted. Create content to keep it, or explicitly mark its deletion resolved."; view.issue = { code: "CONFLICT_DELETED" }; }
  else if (working.kind === "directory" || view.stages.some(entry => entry.mode === "160000")) { view.kind = "submodule"; view.reason = "Resolve this submodule's checkout in its own repository, then mark the parent pointer resolved."; view.issue = { code: "CONFLICT_SUBMODULE" }; }
  else if (working.kind === "symlink") { view.kind = "symlink"; view.reason = "This is a symbolic-link entry. Edit or replace the link on the daemon host, then reload; the editor never follows its target."; view.issue = { code: "CONFLICT_SYMLINK" }; }
  else if (working.kind !== "file") { view.kind = "unsupported"; view.reason = "This entry cannot be edited as a regular text file."; view.issue = { code: "CONFLICT_UNSUPPORTED" }; }
  else {
    const file = await open(join(snapshot.repositoryPath, snapshot.path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const info = await file.stat();
      view.bytes = info.size;
      if (info.size > MAX_BYTES) { view.kind = "large"; view.reason = `Conflict editing is limited to ${MAX_BYTES} bytes. Edit this file on the daemon host, reload, then mark resolved.`; view.issue = { code: "CONFLICT_BYTE_LIMIT", values: { bytes: MAX_BYTES } }; }
      else {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of file.createReadStream({ autoClose: false, signal: options.signal })) {
          size += chunk.length;
          if (size > MAX_BYTES) throw stale();
          chunks.push(Buffer.from(chunk));
        }
        const bytes = Buffer.concat(chunks);
        try {
          if (bytes.includes(0)) throw new Error("Binary data");
          view.content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
          view.markers = /^(?:<{7}|={7}|>{7})(?: |$)/m.test(view.content);
          const endings = view.content.match(/\r?\n/g) ?? [];
          view.lineEnding = endings.some(ending => ending === "\r\n") ? endings.every(ending => ending === "\r\n") ? "crlf" : "mixed" : "lf";
        } catch { view.kind = "binary"; view.reason = "This is binary or non-UTF-8 content. Resolve it with the appropriate tool, reload, then mark resolved."; view.issue = { code: "CONFLICT_BINARY" }; }
      }
    } finally { await file.close(); }
  }
  await assertSnapshot(snapshot, options);
  return view;
}

export async function readConflict(repositoryPath: string, path: string, options: Options = {}): Promise<ConflictView> {
  return viewOf(await conflictSnapshot(repositoryPath, path, options), options);
}

async function actualStatus(repositoryPath: string, options: Options) {
  try { return { status: await readStatus(repositoryPath, options.signal?.aborted ? { signal: AbortSignal.timeout(5_000) } : options) }; }
  catch (error) { return { status: null, statusError: diagnostic(error) }; }
}

export async function saveConflict(repositoryPath: string, path: string, fingerprint: string, content: string, options: Options = {}): Promise<ConflictResult> {
  const bytes = Buffer.from(content, "utf8");
  if (bytes.length > MAX_BYTES || bytes.includes(0)) throw new Error("The editor accepts UTF-8 text up to 1 MiB, without NUL bytes.");
  return withRepositoryWrite(repositoryPath, async () => {
    const snapshot = await conflictSnapshot(repositoryPath, path, options);
    if (snapshot.fingerprint !== fingerprint) throw stale();
    const current = await viewOf(snapshot, options);
    if (current.kind !== "text" && current.kind !== "missing") throw new Error(current.reason ?? "This conflict cannot be edited as text.");
    await writeWorktreeFile(snapshot, bytes, options);
    return { action: "saved", ...await actualStatus(repositoryPath, options) };
  }, options);
}

export async function previewResolution(repositoryPath: string, paths: string[], options: Options & { directoryScope?: string; expectedView?: { path: string; fingerprint: string } } = {}): Promise<ResolutionPlan> {
  if (options.expectedView && (paths.length !== 1 || paths[0] !== options.expectedView.path)) throw new Error("The conflict review does not match the displayed file.");
  const root = await realpath(repositoryPath);
  const plan: ResolutionPlan = { repositoryPath: root, targets: [], issues: [] };
  for (const path of [...new Set(paths)]) {
    try {
      if (options.directoryScope && options.directoryScope !== "." && path !== options.directoryScope && !path.startsWith(`${options.directoryScope}/`)) throw new ChangeError("INVALID_SCOPE", "This file is outside the selected directory.");
      const snapshot = await conflictSnapshot(root, path, options);
      if (options.expectedView && snapshot.fingerprint !== options.expectedView.fingerprint) throw stale();
      const view = await viewOf(snapshot, options);
      plan.targets.push({ snapshot, view: { ...view, content: null } });
    } catch (error) {
      if (options.signal?.aborted || options.expectedView) throw error;
      plan.issues.push({ path, error: diagnostic(error), ...(error instanceof ChangeError ? { code: error.code } : {}) });
    }
  }
  return plan;
}

export async function applyResolution(repositoryPath: string, plan: ResolutionPlan, options: Options = {}): Promise<ConflictResult> {
  repositoryPath = await realpath(repositoryPath);
  if (repositoryPath !== plan.repositoryPath || plan.targets.some(target => target.snapshot.repositoryPath !== repositoryPath)) throw new Error("The conflict review belongs to another repository.");
  return withRepositoryWrite(repositoryPath, async git => {
    const results: NonNullable<ConflictResult["results"]> = plan.issues.map(issue => ({ ...issue, ok: false }));
    for (let index = 0; index < plan.targets.length; index++) {
      const target = plan.targets[index]!;
      if (options.signal?.aborted) { results.push(...plan.targets.slice(index).map(item => ({ path: item.snapshot.path, ok: false, error: "Cancelled; this conflict was not processed.", code: "ABORTED" }))); break; }
      try {
        await assertSnapshot(target.snapshot, options);
        if (!(await readStatus(repositoryPath, options)).changes.some(change => change.kind === "conflict" && change.path === target.snapshot.path)) throw stale();
        await git(["add", "-A", "--", target.snapshot.path]);
        results.push({ path: target.snapshot.path, ok: true });
      } catch (error) { results.push({ path: target.snapshot.path, ok: false, error: diagnostic(error), code: operationIssueCode(error) }); }
    }
    return { action: "resolved", results, ...await actualStatus(repositoryPath, options) };
  }, options);
}

export async function deleteConflict(repositoryPath: string, path: string, fingerprint: string, options: Options = {}): Promise<ConflictResult> {
  return withRepositoryWrite(repositoryPath, async git => {
    const snapshot = await conflictSnapshot(repositoryPath, path, options);
    if (snapshot.fingerprint !== fingerprint) throw stale();
    if (snapshot.indexEntries.some(entry => entry.mode === "160000") || snapshot.worktree.some(entry => entry.kind === "directory")) throw new Error("This action does not delete a submodule or directory. Resolve its pointer explicitly.");
    await assertSnapshot(snapshot, options);
    await git(["rm", "--force", "--", path]);
    return { action: "resolved", results: [{ path, ok: true }], ...await actualStatus(repositoryPath, options) };
  }, options);
}
