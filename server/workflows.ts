import type { OperationIssue } from "../shared/operation-issue.ts";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readFile, readlink, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { actionSchema, type WorkflowAction, type WorkflowCatalog, type WorkflowPreview, type WorkflowResult, type WorkflowStep } from "../shared/workflow-data.ts";
import { assertSnapshot, previewChanges, type ChangePreview } from "./changes.ts";
import { GitError, GitProcess, operationIssueCode, redactGitDiagnostic, type ScopedGit } from "./git-process.ts";
import { readStatus, type RepositoryStatus } from "./status.ts";

export interface WorkflowOptions { signal?: AbortSignal; gitProcess?: GitProcess }
export interface RunWorkflowOptions extends WorkflowOptions {
  confirmed?: boolean;
  onStep?: (progress: { phase: string; steps: WorkflowStep[] }) => void | Promise<void>;
}
/** Server-owned prepared object. RPC consumers receive only previewSchema.parse(prepared). */
export interface PreparedWorkflow extends WorkflowPreview {
  repositoryPath: string;
  commonDirectory: string;
  configHash: string;
  refsHash: string;
  indexRecords: string[];
  workingFiles: Array<[string, string]>;
  stagePlan?: ChangePreview;
}

export class WorkflowError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "WorkflowError"; }
}

const processGit = new GitProcess();
const commonTails = new Map<string, Promise<void>>();
const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const decode = (value: Buffer) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(value);
const line = (value: Buffer) => decode(value).replace(/\n$/, "");

function cancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new WorkflowError("ABORTED", "Git workflow cancelled.");
}

async function commonLock<T>(key: string, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  const previous = commonTails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => gate);
  commonTails.set(key, tail);
  try {
    if (signal) {
      cancelled(signal);
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(new WorkflowError("ABORTED", "Git workflow cancelled while queued."));
        signal.addEventListener("abort", abort, { once: true });
        previous.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
      });
    } else await previous;
    cancelled(signal);
    return await work();
  } finally {
    release();
    void tail.then(() => { if (commonTails.get(key) === tail) commonTails.delete(key); });
  }
}

async function context(repositoryPath: string, options: WorkflowOptions) {
  if (!isAbsolute(repositoryPath)) throw new WorkflowError("INVALID_SCOPE", "Select a discovered absolute repository path.");
  const runner = options.gitProcess ?? processGit;
  const root = await realpath(repositoryPath);
  const git: ScopedGit = (args, settings) => runner.run(root, args, { ...settings, signal: settings?.signal ?? options.signal });
  const top = await realpath(line((await git(["rev-parse", "--show-toplevel"])).stdout));
  if (root !== top) throw new WorkflowError("INVALID_SCOPE", "The selected path is not this repository's working-directory root.");
  const commonDirectory = await realpath(line((await git(["rev-parse", "--path-format=absolute", "--git-common-dir"])).stdout));
  const gitDirectory = await realpath(line((await git(["rev-parse", "--absolute-git-dir"])).stdout));
  return { root, runner, git, commonDirectory, gitDirectory, signal: options.signal };
}

async function config(git: ScopedGit, key: string): Promise<string | null> {
  const result = await git(["config", "--null", "--get", key], { allowedExitCodes: [0, 1] });
  return result.status === 1 ? null : decode(result.stdout).replace(/\0$/, "");
}

function boolean(value: string | null): boolean {
  return value !== null && /^(?:|true|yes|on|1)$/i.test(value);
}

function mergeAutostashOption(value: string | null): boolean | undefined {
  const options = [...(value ?? "").matchAll(/(?:^|\s|["'])--(no-)?autostash(?=$|\s|["'])/g)];
  return options.length ? !options.at(-1)![1] : undefined;
}

async function pullPolicy(git: ScopedGit, branch: string | null): Promise<WorkflowCatalog["pull"]> {
  const branchMode = branch ? await config(git, `branch.${branch}.rebase`) : null;
  const raw = (branchMode ?? await config(git, "pull.rebase"))?.toLowerCase();
  const mode = raw === "interactive" || raw === "i" ? "interactive" : raw === "merges" || raw === "m" ? "rebase-merges" : boolean(raw ?? null) ? "rebase" : raw === "false" || raw === "no" || raw === "off" || raw === "0" ? "merge" : "unspecified";
  const ffValue = await config(git, "pull.ff") ?? (mode === "merge" || mode === "unspecified" ? await config(git, "merge.ff") : null);
  const ff = ffValue === "only" ? "only" : ffValue === null ? null : boolean(ffValue) ? "true" : "false";
  const mergeOptions = branch ? await config(git, `branch.${branch}.mergeOptions`) : null;
  const automatic = await config(git, mode === "rebase" || mode === "rebase-merges" || mode === "interactive" ? "rebase.autoStash" : "merge.autoStash");
  return { mode, ff, autostash: mode === "rebase" || mode === "rebase-merges" || mode === "interactive" ? boolean(automatic) : mergeAutostashOption(mergeOptions) ?? boolean(automatic) };
}

function publicUrl(value: string): string {
  try {
    const url = new URL(value);
    url.username = ""; url.password = ""; url.search = ""; url.hash = "";
    return url.toString();
  } catch { return redactGitDiagnostic(value).replace(/^[^/@:\s]+@/, "[user]@").replace(/[?#].*$/, ""); }
}

async function catalogIn(root: string, git: ScopedGit, signal?: AbortSignal): Promise<WorkflowCatalog> {
  const readStash = async () => {
    const exists = await git(["show-ref", "--verify", "--quiet", "refs/stash"], { allowedExitCodes: [0, 1] });
    return exists.status === 0 ? git(["reflog", "show", "--format=%gd%x00%H%x00%gs", "-z", "refs/stash"]) : { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  };
  const [status, refs, remoteNames, stash] = await Promise.all([
    readStatus(root, { signal }),
    git(["for-each-ref", "--format=%(refname)%00%(objectname)%00%(HEAD)%00%(upstream)%00%(symref)", "refs/heads", "refs/remotes"]),
    git(["remote"]),
    readStash(),
  ]);
  const branches: WorkflowCatalog["branches"] = [];
  for (const record of decode(refs.stdout).split("\n").filter(Boolean)) {
    const [ref, oid, current, upstream, symbolic] = record.split("\0");
    if (symbolic) continue;
    if (!ref || !oid || !/^[a-f\d]{40}(?:[a-f\d]{24})?$/.test(oid)) throw new Error("Git returned an invalid branch record.");
    const remote = ref.startsWith("refs/remotes/");
    branches.push({ name: ref.replace(/^refs\/(?:heads|remotes)\//, ""), ref, oid, current: current === "*", remote, upstream: upstream || null });
  }
  const remotes: WorkflowCatalog["remotes"] = [];
  for (const name of line(remoteNames.stdout).split("\n").filter(Boolean)) {
    const [fetchUrls, pushUrls] = await Promise.all([
      git(["remote", "get-url", "--all", "--", name]), git(["remote", "get-url", "--push", "--all", "--", name]),
    ]);
    remotes.push({ name, fetchUrls: line(fetchUrls.stdout).split("\n").map(publicUrl), pushUrls: line(pushUrls.stdout).split("\n").map(publicUrl) });
  }
  const stashes: WorkflowCatalog["stashes"] = [];
  if (stash.status === 0) {
    const fields = decode(stash.stdout).split("\0");
    if (fields.at(-1) === "") fields.pop();
    for (let offset = 0; offset < fields.length; offset += 3) {
      const [selector, oid, subject] = fields.slice(offset, offset + 3);
      if (!selector || !/^stash@\{\d+\}$/.test(selector) || !oid || subject === undefined) throw new Error("Git returned an invalid stash record.");
      stashes.push({ selector, oid, subject });
    }
  }
  return {
    head: status.head, branch: status.branch, upstream: status.upstream, branches, remotes, stashes,
    stashToken: sha(stash.status === 0 ? stash.stdout : "no-stash"), pull: await pullPolicy(git, status.branch),
    operation: status.operation, conflicts: status.changes.filter((change) => change.kind === "conflict").map((change) => change.path), status,
  };
}

export async function readWorkflowCatalog(repositoryPath: string, options: WorkflowOptions = {}): Promise<WorkflowCatalog> {
  const ctx = await context(repositoryPath, options);
  return catalogIn(ctx.root, ctx.git, options.signal);
}

/** Hashes actual bytes without descending into a nested repository or following a path symlink. */
async function workingHash(root: string, path: string, signal?: AbortSignal): Promise<string> {
  const pieces = path.replace(/\/$/, "").split("/");
  if (!pieces.length || pieces.some((piece) => !piece || piece === "." || piece === ".." || piece.toLowerCase() === ".git")) throw new WorkflowError("INVALID_SCOPE", "A changed path lies outside the repository file scope.");
  let absolute = root;
  for (let index = 0; index < pieces.length; index++) {
    cancelled(signal);
    absolute = join(absolute, pieces[index]);
    let entry;
    try { entry = await lstat(absolute, { bigint: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing"; throw error; }
    const leaf = index === pieces.length - 1;
    if (!leaf && (!entry.isDirectory() || entry.isSymbolicLink())) throw new WorkflowError("INVALID_SCOPE", "A changed path crosses a symlink or non-directory parent.");
    if (!leaf) {
      try { await lstat(join(absolute, ".git")); throw new WorkflowError("INVALID_SCOPE", "A changed path belongs to a nested repository."); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      continue;
    }
    if (entry.isSymbolicLink()) return sha(Buffer.concat([Buffer.from(String(entry.mode)), await readlink(absolute, { encoding: "buffer" })]));
    if (entry.isDirectory()) return sha(JSON.stringify(["directory", String(entry.mode), String(entry.dev), String(entry.ino)]));
    if (!entry.isFile()) throw new WorkflowError("INVALID_SCOPE", "A changed entry is not a supported regular file.");
    const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const before = await handle.stat({ bigint: true });
      const hash = createHash("sha256");
      hash.update(String(before.mode));
      for await (const chunk of handle.createReadStream({ autoClose: false, signal })) hash.update(chunk);
      const after = await handle.stat({ bigint: true });
      if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mode !== after.mode || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) throw new WorkflowError("STALE_PREVIEW", "A file changed while the workflow preview was read.");
      return hash.digest("hex");
    } finally { await handle.close(); }
  }
  return "missing";
}

async function repositoryFingerprint(ctx: Awaited<ReturnType<typeof context>>, catalog: WorkflowCatalog, action: WorkflowAction, stagePlan?: ChangePreview) {
  const [index, refs, configuration] = await Promise.all([
    ctx.git(["ls-files", "--stage", "-z"]), ctx.git(["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)"]),
    ctx.git(["config", "--null", "--list", "--show-origin", "--show-scope"]),
  ]);
  const files: Array<[string, string]> = [];
  const paths = [...new Set(catalog.status.changes.flatMap((change) => change.originalPath ? [change.path, change.originalPath] : [change.path]))].sort();
  for (const path of paths) files.push([path, await workingHash(ctx.root, path, ctx.signal)]);
  const markers: Array<[string, string]> = [];
  for (const marker of ["MERGE_HEAD", "MERGE_MSG", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge/head-name", "rebase-merge/onto", "rebase-merge/msgnum", "rebase-merge/git-rebase-todo", "rebase-apply/head-name", "rebase-apply/onto", "rebase-apply/next"]) {
    try { markers.push([marker, sha(await readFile(join(ctx.gitDirectory, marker)))]); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") markers.push([marker, "missing"]); else throw error; }
  }
  const configHash = sha(configuration.stdout);
  const refsHash = sha(refs.stdout);
  const indexRecords = decode(index.stdout).split("\0").filter(Boolean);
  return { configHash, refsHash, indexRecords, workingFiles: files, fingerprint: sha(JSON.stringify([
    ctx.root, ctx.commonDirectory, action, catalog.head, catalog.branch, catalog.operation,
    sha(index.stdout), sha(refs.stdout), configHash, catalog.stashToken, files, markers,
    stagePlan?.targets.map((target) => [target.path, target.originalPath, target.snapshot.fingerprint]), stagePlan?.issues,
  ])) };
}

async function branchName(git: ScopedGit, value: string) {
  const valid = await git(["check-ref-format", "--branch", value], { allowedExitCodes: [0, 1, 128] });
  if (valid.status !== 0 || line(valid.stdout) !== value || value.startsWith("-") || value === "HEAD") throw new WorkflowError("INVALID_BRANCH", "Git rejected the literal branch name.");
}

async function commitOid(git: ScopedGit, oid: string) {
  const resolved = await git(["rev-parse", "--verify", "--quiet", `${oid}^{commit}`], { allowedExitCodes: [0, 1, 128] });
  if (resolved.status !== 0 || line(resolved.stdout) !== oid) throw new WorkflowError("INVALID_COMMIT", "Select an existing commit object in this repository.");
}

async function pushSafety(git: ScopedGit, catalog: WorkflowCatalog): Promise<void> {
  if (!catalog.branch || !catalog.upstream) throw new WorkflowError("NO_UPSTREAM", "This branch has no upstream. Publish it to an explicit remote branch first.");
  const remote = await config(git, `branch.${catalog.branch}.pushRemote`) ?? await config(git, "remote.pushDefault") ?? await config(git, `branch.${catalog.branch}.remote`) ?? "origin";
  if (remote !== "." && !catalog.remotes.some((entry) => entry.name === remote)) throw new WorkflowError("INVALID_REMOTE", "The configured push remote is not an available named remote.");
  if (boolean(await config(git, `remote.${remote}.mirror`))) throw new WorkflowError("UNSUPPORTED_PUSH", "Mirror push is outside this plugin's non-force Push scope.");
  const refspecs = await git(["config", "--null", "--get-all", `remote.${remote}.push`], { allowedExitCodes: [0, 1] });
  for (const spec of decode(refspecs.stdout).split("\0").filter(Boolean)) {
    if (spec.startsWith("+") || spec.startsWith(":") && spec !== ":") throw new WorkflowError("UNSUPPORTED_PUSH", "The configured push would force or delete a ref. Use a non-force repository configuration.");
  }
}

export async function previewWorkflow(repositoryPath: string, input: WorkflowAction, options: WorkflowOptions = {}): Promise<PreparedWorkflow> {
  const action = actionSchema.parse(input);
  const ctx = await context(repositoryPath, options);
  const catalog = await catalogIn(ctx.root, ctx.git, options.signal);
  const confirmations: WorkflowPreview["confirmations"] = [];
  const warnings: string[] = [];
  const blockers: string[] = [];
  const warningIssues: Array<OperationIssue | null> = [];
  const blockerIssues: Array<OperationIssue | null> = [];
  const warning = (text: string, issue: OperationIssue) => { warnings.push(text); warningIssues.push(issue); };
  const blocker = (text: string, issue?: OperationIssue) => { blockers.push(text); blockerIssues.push(issue ?? null); };
  let stagePlan: ChangePreview | undefined;
  let stageAll = false;
  const staged = catalog.status.changes.some((change) => change.indexStatus !== "." && change.indexStatus !== "?");
  const trackedDirty = catalog.status.changes.some((change) => change.kind !== "untracked");
  const block = async (work: () => Promise<void>) => { try { await work(); } catch (error) { blocker(redactGitDiagnostic(error instanceof Error ? error.message : String(error)), error instanceof WorkflowError ? { code: error.code } : undefined); } };
  if (catalog.operation && action.kind !== "continue" && action.kind !== "abort" && action.kind !== "fetch") blocker(`A ${catalog.operation} operation is already in progress. Resolve it and use Continue or Abort.`, { code: "WORKFLOW_IN_PROGRESS" });
  if (action.kind === "commit" || action.kind === "amend") {
    if ((action.kind === "commit" || !action.reuseMessage) && !action.message.trim()) blocker("Enter a commit message.", { code: "COMMIT_MESSAGE_REQUIRED" });
    if (catalog.conflicts.length) blocker("Resolve and mark every conflict before committing.", { code: "COMMIT_CONFLICTS" });
    if (action.kind === "amend") {
      confirmations.push("amend");
      if (!catalog.head) blocker("An unborn repository has no commit to amend.", { code: "AMEND_NO_HEAD" });
      warning("Amend rewrites the current HEAD commit; an ordinary rejected Push will not be changed into a force push.", { code: "AMEND_REWRITES_HEAD" });
    }
    if (!staged && catalog.status.changes.length) {
      stageAll = true;
      confirmations.push("stage-all");
      stagePlan = await previewChanges(ctx.root, "worktree", ["."], { signal: options.signal });
      for (const issue of stagePlan.issues) blocker(`${issue.path}: ${issue.error}`, { code: "FILE_BLOCKER", values: { path: issue.path } });
      if (!stagePlan.targets.length) blocker("There are no safely stageable changes in this repository.", { code: "NO_STAGEABLE_CHANGES" });
    } else if (!staged && action.kind === "commit") blocker("There are no staged changes to commit.", { code: "NO_STAGED_CHANGES" });
  }
  if (action.kind.startsWith("branch.")) await block(async () => {
    if (action.kind === "branch.create") {
      if (action.expectedHead !== undefined && action.expectedHead !== catalog.head) throw new WorkflowError("STALE_HEAD", "HEAD changed since this branch form was loaded. Refresh the branch list before creating from the current HEAD.");
      await branchName(ctx.git, action.name); await commitOid(ctx.git, action.startOid);
      if (catalog.branches.some((branch) => !branch.remote && branch.name === action.name)) throw new WorkflowError("BRANCH_EXISTS", "A local branch already has this name.");
    } else if (action.kind === "branch.switch" || action.kind === "branch.rename" || action.kind === "branch.delete") {
      await branchName(ctx.git, action.branch);
      const branch = catalog.branches.find((entry) => !entry.remote && entry.name === action.branch);
      if (!branch || branch.oid !== action.expectedOid) throw new WorkflowError("STALE_REF", "The selected local branch changed. Refresh the branch list.");
      if (action.kind === "branch.rename") await branchName(ctx.git, action.name);
      if (action.kind === "branch.delete" && branch.current) throw new WorkflowError("CURRENT_BRANCH", "Switch away from this branch before deleting it.");
    }
  });
  if (action.kind === "tag.create") await block(async () => {
    const ref = `refs/tags/${action.name}`;
    if (action.name.startsWith("-") || (await ctx.git(["check-ref-format", ref], { allowedExitCodes: [0, 1] })).status !== 0) {
      throw new WorkflowError("INVALID_TAG", "Git rejected the literal tag name.");
    }
    await commitOid(ctx.git, action.startOid);
    const existing = await ctx.git(["show-ref", "--verify", "--quiet", ref], { allowedExitCodes: [0, 1] });
    if (existing.status === 0) throw new WorkflowError("TAG_EXISTS", "A local tag already has this name.");
  });
  if (action.kind === "stash.restore" || action.kind === "stash.drop") {
    if (catalog.stashToken !== action.listToken || !catalog.stashes.some((entry) => entry.selector === action.selector && entry.oid === action.oid)) blocker("The selected stash entry changed. Refresh the stash list.", { code: "STALE_STASH" });
  }
  if (action.kind === "stash.save") {
    if (!catalog.head) blocker("Create the first commit before saving a Git stash.", { code: "STASH_NEEDS_HEAD" });
    if (catalog.conflicts.length) blocker("Resolve existing unmerged entries before saving a stash.", { code: "STASH_CONFLICTS" });
    if (action.includeUntracked) {
      const scope = await previewChanges(ctx.root, "worktree", ["."], { signal: options.signal });
      for (const issue of scope.issues) blocker(`${issue.path}: ${issue.error}`, { code: "FILE_BLOCKER", values: { path: issue.path } });
    }
  }
  if (action.kind === "merge" || action.kind === "rebase" || action.kind === "cherry-pick") await block(async () => {
    await commitOid(ctx.git, action.kind === "rebase" ? action.upstreamOid : action.commitOid);
    if (!catalog.head) throw new WorkflowError("UNBORN_HEAD", "Create the first commit before starting this operation.");
    if (action.kind === "cherry-pick") {
      const parents = line((await ctx.git(["show", "-s", "--format=%P", action.commitOid])).stdout).split(" ").filter(Boolean);
      if (parents.length > 1 && (!action.mainline || action.mainline > parents.length)) throw new WorkflowError("MAINLINE_REQUIRED", "Select a valid parent number for this merge commit.");
      if (parents.length <= 1 && action.mainline !== undefined) throw new WorkflowError("INVALID_MAINLINE", "This commit is not a merge commit.");
    }
    if (action.kind === "merge" || action.kind === "rebase") {
      const configured = boolean(await config(ctx.git, action.kind === "merge" ? "merge.autoStash" : "rebase.autoStash"));
      const mergeOption = action.kind === "merge" && catalog.branch ? mergeAutostashOption(await config(ctx.git, `branch.${catalog.branch}.mergeOptions`)) : undefined;
      if (trackedDirty && (mergeOption ?? configured)) throw new WorkflowError("AUTOSTASH_DISABLED", "This repository configures automatic stash on a dirty worktree. Commit or manually stash first; the plugin will not stash automatically.");
    }
  });
  if (action.kind === "commit" && action.publish && !action.after) blocker("Publishing after commit requires an explicit Push or Sync action.", { code: "PUBLISH_NEEDS_ACTION" });
  if (action.kind === "commit" && action.after) {
    if (!catalog.branch) blocker("Select a local branch before committing and publishing changes.", { code: "PUBLISH_NEEDS_BRANCH" });
    if (action.publish) await block(async () => {
      if (catalog.upstream) throw new WorkflowError("UPSTREAM_CHANGED", "An upstream is already configured. Review the current destination before committing.");
      if (!catalog.remotes.some(remote => remote.name === action.publish!.remote)) throw new WorkflowError("INVALID_REMOTE", "Select an available named remote before committing.");
      await branchName(ctx.git, action.publish!.remoteBranch);
      if (boolean(await config(ctx.git, `remote.${action.publish!.remote}.mirror`))) throw new WorkflowError("UNSUPPORTED_PUSH", "Mirror publication is outside the non-force Push scope.");
      confirmations.push("publish");
    });
    else {
      if (!catalog.upstream) blocker("Choose the intended remote publication settings before committing.", { code: "PUBLISH_NEEDS_DESTINATION" });
      await block(() => pushSafety(ctx.git, catalog));
      if (action.after === "sync" && catalog.pull.mode === "interactive") blocker("Interactive Pull rebase is outside this plugin's scope.", { code: "INTERACTIVE_SYNC" });
    }
  }
  if (action.kind === "pull" || action.kind === "sync") {
    if (!catalog.branch || !catalog.upstream) blocker("Pull needs an upstream branch. Publish or configure the intended upstream first.", { code: "PULL_NEEDS_UPSTREAM" });
    if (catalog.pull.mode === "interactive") blocker("The repository configures interactive Pull rebase, which is outside this plugin's scope. Use a non-interactive repository policy or the daemon terminal.", { code: "INTERACTIVE_PULL" });
    if (trackedDirty && catalog.pull.autostash) blocker("Pull would automatically stash local changes. Commit or manually stash first; the plugin will not stash automatically.", { code: "PULL_AUTOSTASH" });
    warning(`Pull uses the repository Git policy: ${catalog.pull.mode}${catalog.pull.ff ? `, ff=${catalog.pull.ff}` : ""}.`, { code: "PULL_POLICY", values: { policy: catalog.pull.ff ? `${catalog.pull.mode}, ff=${catalog.pull.ff}` : catalog.pull.mode } });
  }
  if (action.kind === "push" || action.kind === "sync") await block(() => pushSafety(ctx.git, catalog));
  if (action.kind === "publish") await block(async () => {
    if (!catalog.remotes.some((remote) => remote.name === action.remote)) throw new WorkflowError("INVALID_REMOTE", "Select an available named remote.");
    await branchName(ctx.git, action.localBranch); await branchName(ctx.git, action.remoteBranch);
    if (!catalog.branches.some((branch) => !branch.remote && branch.name === action.localBranch)) throw new WorkflowError("INVALID_BRANCH", "The local publication branch is unavailable.");
    if (boolean(await config(ctx.git, `remote.${action.remote}.mirror`))) throw new WorkflowError("UNSUPPORTED_PUSH", "Mirror publication is outside the non-force Push scope.");
  });
  if (action.kind === "fetch" && action.remote && !catalog.remotes.some((remote) => remote.name === action.remote)) blocker("Select an available named remote.", { code: "FETCH_NEEDS_REMOTE" });
  if (action.kind === "continue" || action.kind === "abort") {
    if (catalog.operation !== action.operation) blocker("The requested recovery action does not match the repository's current operation.", { code: "RECOVERY_MISMATCH" });
    if (action.kind === "continue" && catalog.conflicts.length) blocker("Resolve and mark every conflict before continuing.", { code: "RECOVERY_CONFLICTS" });
    // Git's merge rebase backend creates rebase-merge/interactive even for an ordinary rebase.
    // It is not proof of an explicitly requested -i session. Recovery dispatches only the actual
    // current operation; the guarded sequence editor refuses any new todo-editor interaction.
    if (action.kind === "continue") warning("Continue uses Git's prepared commit message, hooks, identity and signing configuration.", { code: "CONTINUE_POLICY" });
    else warning("Abort asks Git to restore the operation's previous state; uncommitted changes may prevent complete restoration.", { code: "ABORT_POLICY" });
  }
  const token = await repositoryFingerprint({ ...ctx, signal: options.signal }, catalog, action, stagePlan);
  return {
    repositoryPath: ctx.root, commonDirectory: ctx.commonDirectory, action, head: catalog.head, branch: catalog.branch,
    stageAll, paths: stagePlan ? stagePlan.targets.flatMap((target) => target.originalPath ? [target.originalPath, target.path] : [target.path]) : action.kind === "stash.save" ? catalog.status.changes.filter((change) => action.includeUntracked || change.kind !== "untracked").map((change) => change.path) : action.kind === "commit" || action.kind === "amend" ? catalog.status.changes.filter((change) => change.indexStatus !== "." && change.indexStatus !== "?").flatMap((change) => change.originalPath ? [change.originalPath, change.path] : [change.path]) : [], confirmations, warnings, blockers, warningIssues, blockerIssues,
    fingerprint: token.fingerprint, configHash: token.configHash, refsHash: token.refsHash,
    indexRecords: token.indexRecords, workingFiles: token.workingFiles, ...(stagePlan ? { stagePlan } : {}),
  };
}

function stepsFor(preview: PreparedWorkflow): WorkflowStep[] {
  const steps: WorkflowStep[] = [];
  if (preview.stageAll) for (const target of preview.stagePlan?.targets ?? []) steps.push({ name: `stage:${target.path}`, state: "pending" });
  const action = preview.action;
  const names = action.kind === "commit" && action.after ? ["commit", ...(action.publish ? ["publish"] : action.after === "sync" ? ["pull", "push"] : ["push"])] : action.kind === "sync" ? ["pull", "push"] : [action.kind];
  for (const name of names) steps.push({ name, state: "pending" });
  return steps;
}

async function assertCommitScope(root: string, preview: PreparedWorkflow, git: ScopedGit, signal?: AbortSignal) {
  const [index, refs, configuration, head] = await Promise.all([
    git(["ls-files", "--stage", "-z"]), git(["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)"]),
    git(["config", "--null", "--list", "--show-origin", "--show-scope"]),
    git(["rev-parse", "--verify", "--quiet", "HEAD"], { allowedExitCodes: [0, 1] }),
  ]);
  if (sha(refs.stdout) !== preview.refsHash || sha(configuration.stdout) !== preview.configHash || (head.status === 0 ? line(head.stdout) : null) !== preview.head) throw new WorkflowError("STALE_PREVIEW", "Refs, HEAD or configuration changed while preparing the commit; the commit was skipped.");
  for (const [path, expected] of preview.workingFiles) if (await workingHash(root, path, signal) !== expected) throw new WorkflowError("STALE_PREVIEW", "Working files changed while preparing the commit; the staged result was preserved and commit skipped.");
  const actual = decode(index.stdout).split("\0").filter(Boolean);
  if (!preview.stageAll) {
    if (JSON.stringify(actual) !== JSON.stringify(preview.indexRecords)) throw new WorkflowError("STALE_PREVIEW", "The staged index changed before commit. Review it again.");
    return;
  }
  const allowed = new Set(preview.stagePlan!.targets.flatMap((target) => target.originalPath ? [target.path, target.originalPath] : [target.path]));
  const outside = (records: string[]) => records.filter((record) => !allowed.has(record.slice(record.indexOf("\t") + 1)));
  if (JSON.stringify(outside(actual)) !== JSON.stringify(outside(preview.indexRecords))) throw new WorkflowError("STALE_PREVIEW", "Another operation staged files outside the confirmed scope. They were preserved; commit was skipped.");
  const comparison = await git(["diff", "--quiet", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", "--", ...allowed], { allowedExitCodes: [0, 1] });
  if (comparison.status !== 0) throw new WorkflowError("STALE_PREVIEW", "A confirmed file no longer matches the prepared index. Refresh before committing.");
}

/** Always reports completed steps and refreshed actual state, including on Git failure/cancel. */
export async function runWorkflow(repositoryPath: string, prepared: PreparedWorkflow, options: RunWorkflowOptions = {}): Promise<WorkflowResult> {
  const steps = stepsFor(prepared);
  const result: WorkflowResult = { state: "failed", action: prepared.action.kind, steps, status: null };
  let root = repositoryPath;
  const notify = async (phase: string) => {
    try { await options.onStep?.({ phase, steps: steps.map((step) => ({ ...step })) }); }
    catch { /* Observation failure cannot undo or turn a completed Git command into a retry. */ }
  };
  const executeStep = async (name: string, work: () => Promise<void>) => {
    const step = steps.find((entry) => entry.name === name)!;
    step.state = "running"; await notify(name);
    try { await work(); step.state = "succeeded"; }
    catch (error) {
      step.state = "failed";
      step.message = redactGitDiagnostic(error instanceof Error ? error.message : String(error));
      step.issueCode = operationIssueCode(error);
      throw error;
    }
    finally { await notify(name); }
  };
  try {
    const ctx = await context(repositoryPath, options);
    root = ctx.root;
    if (prepared.repositoryPath !== root || prepared.commonDirectory !== ctx.commonDirectory) throw new WorkflowError("INVALID_SCOPE", "The prepared action belongs to another repository.");
    await commonLock(ctx.commonDirectory, options.signal, () => ctx.runner.withWrite(root, async (git) => {
      const current = await previewWorkflow(root, prepared.action, options);
      if (current.fingerprint !== prepared.fingerprint) throw new WorkflowError("STALE_PREVIEW", "The repository content, HEAD, refs or configuration changed. Refresh and review the workflow again.");
      if (current.blockers.length) throw new WorkflowError("WORKFLOW_BLOCKED", current.blockers.join("\n"));
      if (current.confirmations.length && !options.confirmed) throw new WorkflowError("CONFIRMATION_REQUIRED", "Review and confirm the exact stage-all or amend scope before continuing.");
      const action = current.action;
      const settings = { signal: options.signal, timeoutMs: 300_000 };
      if (current.stageAll) {
        for (const target of current.stagePlan!.targets) await executeStep(`stage:${target.path}`, async () => {
          await assertSnapshot(target.snapshot, { signal: options.signal });
          await git(["add", "--", target.path, ...(target.originalPath ? [target.originalPath] : [])], settings);
        });
      }
      const run = async (name: string, args: string[], input?: string) => executeStep(name, async () => {
        const preparedMessage = ["merge", "rebase", "cherry-pick", "pull", "continue"].includes(name);
        await git(args, { ...settings, ...(preparedMessage ? { editor: "accept-git-message" as const, blockSequenceEditor: true } : {}), ...(input !== undefined ? { input } : {}) });
      });
      switch (action.kind) {
        case "commit": {
          await assertCommitScope(root, current, git, options.signal);
          await run("commit", ["commit", "--file=-"], action.message);
          result.committedOid = line((await git(["rev-parse", "--verify", "HEAD"])).stdout);
          if (action.after) {
            const after = await catalogIn(root, git, options.signal);
            const configuration = await git(["config", "--null", "--list", "--show-origin", "--show-scope"]);
            if (after.branch !== current.branch || after.operation || after.conflicts.length || sha(configuration.stdout) !== current.configHash) throw new WorkflowError("COMMIT_COMPLETED", "The commit succeeded, but the branch or Git configuration changed. Remote steps were skipped; review the repository before retrying them.");
            if (action.publish) await run("publish", ["push", "--no-force", "--set-upstream", "--", action.publish.remote, `refs/heads/${after.branch}:refs/heads/${action.publish.remoteBranch}`]);
            else {
              if (action.after === "sync") {
                if (after.pull.autostash && after.status.changes.some(change => change.kind !== "untracked")) throw new WorkflowError("AUTOSTASH_DISABLED", "The commit succeeded, but Pull would automatically stash remaining changes. Remote steps were skipped.");
                await run("pull", ["pull", "--no-edit"]);
              }
              const ready = await catalogIn(root, git, options.signal);
              const configAfter = await git(["config", "--null", "--list", "--show-origin", "--show-scope"]);
              if (ready.branch !== current.branch || ready.operation || ready.conflicts.length || sha(configAfter.stdout) !== current.configHash) throw new WorkflowError("SYNC_INTERRUPTED", "The remote step changed the branch or Git configuration. Push was skipped; review the current destination.");
              await pushSafety(git, ready);
              await run("push", ["push", "--no-force"]);
            }
          }
          break;
        }
        case "amend":
          await assertCommitScope(root, current, git, options.signal);
          if (action.reuseMessage) await run("amend", ["commit", "--amend", "-C", "HEAD"]);
          else await run("amend", ["commit", "--amend", "--file=-"], action.message);
          break;
        case "branch.switch": await run(action.kind, ["switch", "--", action.branch]); break;
        case "branch.create": await run(action.kind, action.checkout ? ["switch", "--create", action.name, action.startOid] : ["branch", "--", action.name, action.startOid]); break;
        case "branch.rename": await run(action.kind, ["branch", "--move", action.branch, action.name]); break;
        case "branch.delete": await run(action.kind, ["branch", "--delete", "--", action.branch]); break;
        case "tag.create": await run(action.kind, ["tag", "--no-sign", "--", action.name, action.startOid]); break;
        // Git stash's own internal pathspecs must retain their normal semantics. No client
        // pathspec is accepted by these commands; selector/OID were validated above.
        case "stash.save": await executeStep(action.kind, async () => {
          const before = await git(["rev-parse", "--verify", "--quiet", "refs/stash"], { allowedExitCodes: [0, 1] });
          await git(["--no-literal-pathspecs", "stash", "push", ...(action.includeUntracked ? ["--include-untracked"] : []), "--message", action.message], settings);
          const after = await git(["rev-parse", "--verify", "--quiet", "refs/stash"], { allowedExitCodes: [0, 1] });
          if (before.status === after.status && before.stdout.equals(after.stdout)) {
            const step = steps.find(entry => entry.name === action.kind)!;
            step.message = "No applicable changes; no new stash entry was created.";
            step.issueCode = "STASH_NO_CHANGES";
          }
        }); break;
        case "stash.restore": await run(action.kind, ["--no-literal-pathspecs", "stash", "apply", ...(action.restoreIndex ? ["--index"] : []), action.oid]); break;
        case "stash.drop": await run(action.kind, ["--no-literal-pathspecs", "stash", "drop", action.selector]); break;
        case "merge": await run(action.kind, ["merge", "--no-edit", action.commitOid]); break;
        case "rebase": await run(action.kind, ["rebase", action.upstreamOid]); break;
        case "cherry-pick": await run(action.kind, ["cherry-pick", ...(action.mainline ? ["--mainline", String(action.mainline)] : []), action.commitOid]); break;
        case "fetch": await run(action.kind, ["fetch", ...(action.remote ? ["--", action.remote] : [])]); break;
        case "pull": await run(action.kind, ["pull", "--no-edit"]); break;
        case "push": await run(action.kind, ["push", "--no-force"]); break;
        case "publish": await run(action.kind, ["push", "--no-force", "--set-upstream", "--", action.remote, `refs/heads/${action.localBranch}:refs/heads/${action.remoteBranch}`]); break;
        case "sync": {
          await run("pull", ["pull", "--no-edit"]);
          const after = await catalogIn(root, git, options.signal);
          if (after.branch !== current.branch || after.operation || after.conflicts.length) throw new WorkflowError("SYNC_INTERRUPTED", "Pull did not leave the expected branch ready to push. Push was skipped.");
          const configuration = await git(["config", "--null", "--list", "--show-origin", "--show-scope"]);
          if (sha(configuration.stdout) !== current.configHash) throw new WorkflowError("SYNC_INTERRUPTED", "Git configuration changed during Pull. Push was skipped; review the new destination.");
          await pushSafety(git, after);
          await run("push", ["push", "--no-force"]);
          break;
        }
        case "continue": await run(action.kind, [action.operation, "--continue"]); break;
        case "abort": await run(action.kind, [action.operation, "--abort"]); break;
      }
      result.state = "succeeded";
    }, { signal: options.signal }));
  } catch (error) {
    result.error = redactGitDiagnostic(error instanceof Error ? error.message : String(error));
    result.code = error instanceof GitError || error instanceof WorkflowError ? error.code : error && typeof error === "object" && "code" in error ? String(error.code) : "WORKFLOW_FAILED";
    const issueCode = operationIssueCode(error);
    if (issueCode && issueCode !== result.code) result.issueCode = issueCode;
    if (options.signal?.aborted || result.code === "ABORTED" || result.code === "ABORT_ERR") {
      result.state = "cancelled";
      result.issueCode = "ABORTED";
    }
    for (const step of steps) if (step.state === "pending") step.state = "skipped";
  }
  try {
    result.status = await readStatus(root, { signal: AbortSignal.timeout(10_000) });
    if (result.state === "failed" && (result.status.operation || result.status.changes.some((change) => change.kind === "conflict"))) result.state = "needs-resolution";
  } catch (error) { result.statusError = redactGitDiagnostic(error instanceof Error ? error.message : String(error)); }
  try { await notify("refresh"); } catch { /* Progress transport cannot erase completed Git results. */ }
  return result;
}
