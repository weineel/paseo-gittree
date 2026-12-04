import { refreshTrace, tracingRefresh } from "./refresh-trace.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";

export type GitErrorCode =
  | "INVALID_CWD"
  | "INVALID_ARGUMENT"
  | "SPAWN_FAILED"
  | "GIT_EXIT"
  | "TIMEOUT"
  | "ABORTED"
  | "OUTPUT_LIMIT";

export type GitErrorCategory =
  | "cwd"
  | "argument"
  | "process"
  | "git"
  | "authentication"
  | "lock"
  | "timeout"
  | "cancelled"
  | "output-limit";

/** Intended for diagnostics, never for repository data that must remain byte-exact. */
export function redactGitDiagnostic(value: string): string {
  return value
    .replace(/([a-z][a-z\d+.-]*:\/\/)[^\s/@]+(?::[^\s/@]*)?@/gi, "$1[REDACTED]@")
    .replace(/(\b(?:proxy-)?authorization\s*[:=]\s*)[^\r\n]*/gi, "$1[REDACTED]")
    .replace(
      /(\b(?:access[_-]?token|refresh[_-]?token|token|password|passwd|secret|api[_-]?key|x-amz-signature|signature)\s*[=:]\s*)[^\s&;"'<>]+/gi,
      "$1[REDACTED]",
    );
}

export class GitError extends Error {
  readonly code: GitErrorCode;
  readonly category: GitErrorCategory;
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderr: string;
  readonly processCode: string | undefined;

  constructor(options: {
    code: GitErrorCode;
    category: GitErrorCategory;
    message: string;
    status?: number | null;
    signal?: NodeJS.Signals | null;
    stderr?: string;
    processCode?: string;
  }) {
    const stderr = redactGitDiagnostic(options.stderr ?? "").slice(0, 16_384);
    super(redactGitDiagnostic(options.message) + (stderr ? `\n${stderr}` : ""));
    this.name = "GitError";
    this.code = options.code;
    this.category = options.category;
    this.status = options.status ?? null;
    this.signal = options.signal ?? null;
    this.stderr = stderr;
    this.processCode = options.processCode;
  }
}

export function operationIssueCode(error: unknown): string | undefined {
  if (error instanceof GitError) {
    if (error.category === "authentication") return "AUTHENTICATION";
    if (error.category === "lock") return "LOCK";
    return error.code;
  }
  return error instanceof Error && "code" in error && typeof error.code === "string" && /^[A-Z_]+$/.test(error.code) ? error.code : undefined;
}

export interface GitResult {
  /** Byte-exact internal repository data. Do not log or display as a diagnostic. */
  stdout: Buffer;
  /** Sanitized diagnostic text, encoded as UTF-8. */
  stderr: Buffer;
  status: number;
}

export interface GitRunOptions {
  /** Resolve the actual Git index and serialize against all writers using it. */
  write?: boolean;
  input?: string | Buffer;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxOutputBytes?: number;
  /** Explicit nonzero success codes, e.g. diff --no-index returns 1 for changes. */
  allowedExitCodes?: readonly number[];
  editor?: "accept-git-message";
  blockSequenceEditor?: boolean;
}

export type ScopedGit = (args: readonly string[], options?: Omit<GitRunOptions, "write">) => Promise<GitResult>;

export interface GitProcessOptions {
  executable?: string;
  /** Inherits the daemon environment; useful for a controlled test environment. */
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxOutputBytes?: number;
  killGraceMs?: number;
  /** Only a private, verified current-client bridge may opt into interactive askpass. */
  interactiveAskpass?: boolean;
}

// All instances coordinate on the index, including aliases of the same worktree.
// Distinct worktrees have distinct indexes and may operate independently.
const indexTails = new Map<string, Promise<void>>();

function aborted(signal?: AbortSignal): GitError {
  if (signal?.reason && typeof signal.reason === "object" && signal.reason.name === "TimeoutError") return new GitError({ code: "TIMEOUT", category: "timeout", message: "Git operation or authentication session timed out." });
  return new GitError({ code: "ABORTED", category: "cancelled", message: "Git operation cancelled." });
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw aborted(signal);
}

function waitForTurn(previous: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return previous;
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(aborted(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    previous.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

async function withIndexLock<T>(index: string, signal: AbortSignal | undefined, work: () => Promise<T>) {
  const previous = indexTails.get(index) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => gate);
  indexTails.set(index, tail);
  void tail.then(() => {
    if (indexTails.get(index) === tail) indexTails.delete(index);
  });
  try {
    await waitForTurn(previous, signal);
    checkAbort(signal);
    return await work();
  } finally {
    // An aborted waiter keeps its predecessor in the chain until it completes.
    release();
  }
}

function positiveLimit(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new GitError({ code: "INVALID_ARGUMENT", category: "argument", message: `${name} must be a positive integer.` });
  }
  return value;
}

async function canonicalDirectory(cwd: string): Promise<string> {
  if (!isAbsolute(cwd)) {
    throw new GitError({ code: "INVALID_CWD", category: "cwd", message: "Git requires an absolute repository directory." });
  }
  try {
    const canonical = await realpath(cwd);
    if (!(await stat(canonical)).isDirectory()) throw new Error("Not a directory");
    return canonical;
  } catch {
    throw new GitError({ code: "INVALID_CWD", category: "cwd", message: "Git directory is unavailable or is not a directory." });
  }
}

function failureCategory(stderr: string): GitErrorCategory {
  if (/authentication failed|could not read (?:Username|Password)|terminal prompts disabled|permission denied \(publickey|could not read from remote repository|invalid (?:username|password)|could not resolve.*askpass|cannot run.*askpass|host key verification failed/i.test(stderr)) {
    return "authentication";
  }
  if (/index\.lock|another git process|unable to create.*\.lock|cannot lock ref/i.test(stderr)) return "lock";
  return "git";
}

export class GitProcess {
  private readonly executable: string;
  private readonly environment: NodeJS.ProcessEnv;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly killGraceMs: number;
  private readonly secrets: string[];
  private readonly dynamicSecrets = new Set<string>();
  private activeProcesses = 0;
  private purgeSecretsWhenIdle = false;

  constructor(options: GitProcessOptions = {}) {
    this.executable = options.executable ?? "git";
    this.timeoutMs = positiveLimit(options.timeoutMs ?? 30_000, "timeoutMs");
    this.maxOutputBytes = positiveLimit(options.maxOutputBytes ?? 8 * 1024 * 1024, "maxOutputBytes");
    this.killGraceMs = positiveLimit(options.killGraceMs ?? 250, "killGraceMs");
    this.environment = { ...process.env, ...options.env };
    if (options.interactiveAskpass && (!options.env?.GIT_ASKPASS || !isAbsolute(options.env.GIT_ASKPASS) || !options.env.SSH_ASKPASS || !isAbsolute(options.env.SSH_ASKPASS))) {
      throw new GitError({ code: "INVALID_ARGUMENT", category: "argument", message: "Interactive authentication requires explicit absolute Git and SSH askpass launchers." });
    }
    for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_INTERNAL_SUPER_PREFIX"]) {
      delete this.environment[key];
    }
    Object.assign(this.environment, {
      GIT_TERMINAL_PROMPT: "0",
      GIT_LITERAL_PATHSPECS: "1",
      GIT_PAGER: "cat",
      PAGER: "cat",
      // With no current-client prompt bridge, SSH must not launch a host GUI.
      GIT_ASKPASS: options.interactiveAskpass ? options.env!.GIT_ASKPASS : "",
      SSH_ASKPASS: options.interactiveAskpass ? options.env!.SSH_ASKPASS : "",
      SSH_ASKPASS_REQUIRE: options.interactiveAskpass ? "force" : "never",
      ...(options.interactiveAskpass ? { GIT_TRACE_REDACT: "1" } : {}),
    });
    this.secrets = Object.entries(this.environment)
      .filter(([key, value]) => /token|password|passwd|secret|authorization|api[_-]?key/i.test(key) && value && value.length >= 4)
      .map(([, value]) => value!);
  }

  addSecret(secret: string): () => void {
    if (secret) this.dynamicSecrets.add(secret);
    return () => { this.dynamicSecrets.delete(secret); };
  }

  /** Revoke a finished bridge; keep redaction until any already-started child exits. */
  disableAskpass(): void {
    this.environment.GIT_ASKPASS = "";
    this.environment.SSH_ASKPASS = "";
    this.environment.SSH_ASKPASS_REQUIRE = "never";
    delete this.environment.GITTREE_ASKPASS_SOCKET;
    delete this.environment.GITTREE_ASKPASS_CAP;
    delete this.environment.GITTREE_ASKPASS_TIMEOUT;
    this.purgeSecretsWhenIdle = true;
    if (!this.activeProcesses) this.dynamicSecrets.clear();
  }

  async run(cwd: string, args: readonly string[], options: GitRunOptions = {}): Promise<GitResult> {
    checkAbort(options.signal);
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string" || arg.includes("\0"))) {
      throw new GitError({ code: "INVALID_ARGUMENT", category: "argument", message: "Git arguments must be strings without NUL bytes." });
    }
    const directory = await canonicalDirectory(cwd);
    checkAbort(options.signal);
    if (!options.write) return this.execute(directory, args, options);
    return this.withWrite(directory, (git) => git(args, options), { signal: options.signal });
  }

  /** Serializes a complete plugin operation; external Git processes still own their locks. */
  async withWrite<T>(cwd: string, work: (git: ScopedGit) => Promise<T>, options: { signal?: AbortSignal } = {}): Promise<T> {
    checkAbort(options.signal);
    const directory = await canonicalDirectory(cwd);
    const indexResult = await this.execute(directory, ["rev-parse", "--path-format=absolute", "--git-path", "index"], { signal: options.signal });
    const indexPath = indexResult.stdout.toString("utf8").replace(/\r?\n$/, "");
    if (!isAbsolute(indexPath)) {
      throw new GitError({ code: "INVALID_CWD", category: "cwd", message: "Git returned an invalid index path." });
    }
    let index: string;
    try {
      index = join(await realpath(dirname(indexPath)), basename(indexPath));
    } catch {
      throw new GitError({ code: "INVALID_CWD", category: "cwd", message: "Git index directory is unavailable." });
    }
    return withIndexLock(index, options.signal, async () => {
      const git: ScopedGit = async (args, inner = {}) => {
        if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string" || arg.includes("\0"))) {
          return Promise.reject(new GitError({ code: "INVALID_ARGUMENT", category: "argument", message: "Git arguments must be strings without NUL bytes." }));
        }
        const signal = options.signal && inner.signal ? AbortSignal.any([options.signal, inner.signal]) : options.signal ?? inner.signal;
        return this.execute(directory, args, { ...inner, signal });
      };
      return work(git);
    });
  }

  private diagnostic(value: string): string {
    let result = redactGitDiagnostic(value);
    for (const secret of this.secrets) result = result.split(secret).join("[REDACTED]");
    for (const secret of this.dynamicSecrets) result = result.split(secret).join("[REDACTED]");
    return result;
  }

  private execute(cwd: string, args: readonly string[], options: GitRunOptions): Promise<GitResult> {
    checkAbort(options.signal);
    const timeoutMs = positiveLimit(options.timeoutMs ?? this.timeoutMs, "timeoutMs");
    const maxOutputBytes = positiveLimit(options.maxOutputBytes ?? this.maxOutputBytes, "maxOutputBytes");
    const allowedExitCodes = options.allowedExitCodes ?? [0];
    if (!allowedExitCodes.length || allowedExitCodes.some((code) => !Number.isInteger(code) || code < 0 || code > 255)) {
      throw new GitError({ code: "INVALID_ARGUMENT", category: "argument", message: "allowedExitCodes must contain valid process exit codes." });
    }
    return new Promise((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = spawn(this.executable, [...args], {
          cwd,
          env: { ...this.environment, ...(options.editor === "accept-git-message" ? { GIT_EDITOR: "true" } : {}), ...(options.blockSequenceEditor ? { GIT_SEQUENCE_EDITOR: "false" } : {}) },
          shell: false,
          windowsHide: true,
          detached: process.platform !== "win32",
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch {
        reject(new GitError({ code: "SPAWN_FAILED", category: "process", message: "Could not start Git." }));
        return;
      }
      this.activeProcesses++;
      if (tracingRefresh) {
        const start = performance.now();
        const command = args.find(arg => /^[a-z]+(?:-[a-z]+)*$/.test(arg)) ?? "";
        const name = /^(?:status|rev-parse|diff|for-each-ref|config|add|reset|restore|log|ls-files|ls-tree|show|commit|fetch|push|pull)$/.test(command) ? command : "other";
        child.once("close", code => refreshTrace("git", { name, ms: performance.now() - start, code: code ?? -1 }));
      }
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let totalBytes = 0;
      let termination: "TIMEOUT" | "ABORTED" | "OUTPUT_LIMIT" | undefined;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      let closed: { status: number | null; signal: NodeJS.Signals | null } | undefined;
      let spawnFailure: NodeJS.ErrnoException | undefined;
      let settled = false;

      const killOwnedGroup = (signal: NodeJS.Signals) => {
        if (process.platform !== "win32" && child.pid) {
          try { process.kill(-child.pid, signal); return; } catch { /* group already gone */ }
        }
        try { child.kill(signal); } catch { /* child already gone */ }
      };
      const finish = () => {
        if (settled || !closed || killTimer) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        const safeStderr = this.diagnostic(Buffer.concat(stderr).toString("utf8"));
        this.activeProcesses--;
        if (!this.activeProcesses && this.purgeSecretsWhenIdle) this.dynamicSecrets.clear();
        if (termination) {
          const category = termination === "TIMEOUT" ? "timeout" : termination === "ABORTED" ? "cancelled" : "output-limit";
          reject(new GitError({
            code: termination,
            category,
            status: closed.status,
            signal: closed.signal,
            message: termination === "TIMEOUT"
              ? "Git timed out. Check the repository, hooks, network, or daemon-host authentication, then retry."
              : termination === "ABORTED" ? "Git operation cancelled." : "Git output exceeded the configured limit; the result is incomplete.",
            stderr: safeStderr,
          }));
        } else if (spawnFailure) {
          reject(new GitError({ code: "SPAWN_FAILED", category: "process", message: "Could not start Git.", processCode: spawnFailure.code }));
        } else if (closed.status === null || !allowedExitCodes.includes(closed.status)) {
          const category = failureCategory(safeStderr);
          reject(new GitError({
            code: "GIT_EXIT",
            category,
            status: closed.status,
            signal: closed.signal,
            stderr: safeStderr,
            message: category === "authentication"
              ? "Git authentication failed or requires interaction. Configure Git/SSH or a credential helper on the daemon host, then retry."
              : category === "lock" ? "Git is locked by another operation. Wait for it to finish; the lock was not removed." : "Git command failed.",
          }));
        } else {
          resolve({ stdout: Buffer.concat(stdout), stderr: Buffer.from(safeStderr), status: closed.status });
        }
      };
      const terminate = (reason: typeof termination) => {
        if (termination || settled || closed) return;
        termination = reason;
        killOwnedGroup("SIGTERM");
        killTimer = setTimeout(() => {
          killOwnedGroup("SIGKILL");
          killTimer = undefined;
          finish();
        }, this.killGraceMs);
      };
      const onAbort = () => terminate(options.signal?.reason && typeof options.signal.reason === "object" && options.signal.reason.name === "TimeoutError" ? "TIMEOUT" : "ABORTED");
      const capture = (target: Buffer[], chunk: Buffer) => {
        const remaining = Math.max(0, maxOutputBytes - totalBytes);
        if (remaining) target.push(chunk.subarray(0, remaining));
        totalBytes += chunk.length;
        if (totalBytes > maxOutputBytes) terminate("OUTPUT_LIMIT");
      };
      child.stdout?.on("data", (chunk: Buffer) => capture(stdout, chunk));
      child.stderr?.on("data", (chunk: Buffer) => capture(stderr, chunk));
      child.once("error", (error: NodeJS.ErrnoException) => { spawnFailure = error; });
      child.once("close", (status, signal) => { closed = { status, signal }; finish(); });
      child.stdin?.on("error", () => { /* spawn/close reports EPIPE and early exit */ });
      const timer = setTimeout(() => terminate("TIMEOUT"), timeoutMs);
      options.signal?.addEventListener("abort", onAbort, { once: true });
      if (options.signal?.aborted) onAbort();
      if (options.input !== undefined) child.stdin?.end(options.input);
      else child.stdin?.end();
    });
  }
}

const defaultGitProcess = new GitProcess();

export function runGit(cwd: string, args: readonly string[], options?: GitRunOptions): Promise<GitResult> {
  return defaultGitProcess.run(cwd, args, options);
}

export function withRepositoryWrite<T>(cwd: string, work: (git: ScopedGit) => Promise<T>, options?: { signal?: AbortSignal }): Promise<T> {
  return defaultGitProcess.withWrite(cwd, work, options);
}
