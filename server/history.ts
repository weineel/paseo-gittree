import { isAscii, isUtf8 } from "node:buffer";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { HistoryDetail, HistoryFile, HistoryFileEntry, HistoryFilter, HistoryIdentity, HistoryPage, HistoryRef, HistoryRow } from "../shared/history.ts";
import { patchArgs } from "../shared/diff-hunks.ts";
import { historyFilterSchema } from "../shared/history.ts";
import { GitError, GitProcess, type GitResult } from "./git-process.ts";
import { imageFormat, IMAGE_MAX_BYTES } from "../shared/images.ts";
import { imagePreviews } from "./images.ts";

const MiB = 1024 * 1024;
const token = () => randomBytes(32).toString("base64url");
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const recordText = (value: Buffer) => value.toString("utf8").replace(/\n$/, "");
const asciiLabels = new Set(["us-ascii", "ascii", "ansi_x3.4-1968", "ansi_x3.4-1986", "iso-ir-6", "iso_646.irv:1991", "iso646-us", "us", "ibm367", "cp367", "csascii"]);
const latin1Labels = new Set(["iso-8859-1", "iso8859-1", "iso88591", "iso_8859-1", "iso_8859-1:1987", "iso-ir-100", "latin1", "latin-1", "l1", "ibm819", "cp819", "csisolatin1"]);
type Format = "sha1" | "sha256";
type Traversal = { oid: string; parents: string[] };
type ReadOptions = { signal?: AbortSignal; scopeKey?: string };
type State = {
  path: string; identity: string; gitDirectory: string; commonDirectory: string; format: Format;
  refs: HistoryRef[]; head: string | null; refsHash: string; guard: string; shallow: Set<string>; warnings: string[];
};
type Commit = {
  treeOid: string | null; objectParents: string[]; subject: string; body: { text: string; warning: boolean } | null;
  author: HistoryIdentity | null; committer: HistoryIdentity | null; encoding: string | null; encodingWarning: boolean;
  metadataState: HistoryRow["metadataState"];
};
type FileRecord = { entry: HistoryFileEntry; oid: string; parent: string | null; oldPath: Buffer; newPath: Buffer };
type FileSet = { files: HistoryFileEntry[]; state: HistoryDetail["filesState"]; warnings: string[]; cursors: Map<number, string> };
type Session = {
  id: string; path: string; scopeKey: string; state: State; roots: string[]; filter: HistoryFilter; pageSize: number;
  prefix: Traversal[]; rows: Map<string, HistoryRow>; pages: Map<number, HistoryPage>; fileSets: Map<string, FileSet>; files: Map<string, FileRecord>;
  tail: Promise<unknown>; controller: AbortController; touched: number; bytes: number; active: number;
};

export class HistoryError extends Error {
  constructor(readonly code: "INVALID_SCOPE" | "CURSOR_EXPIRED" | "CURSOR_STALE" | "OBJECT_UNAVAILABLE" | "INVALID_OBJECT" | "HISTORY_LIMIT" | "CLOSED", message: string) {
    super(message); this.name = "HistoryError";
  }
}
function fail(code: HistoryError["code"], message: string): never { throw new HistoryError(code, message); }
function validOid(value: string, format: Format): boolean { return new RegExp(`^[0-9a-f]{${format === "sha256" ? 64 : 40}}$`).test(value); }
function oid(value: string, format: Format): string { if (!validOid(value, format)) fail("INVALID_OBJECT", "Git returned an invalid object identity."); return value; }
function decode(bytes: Buffer, encoding = "utf-8") {
  // TextDecoder treats ASCII and Latin-1 as Windows-1252. Git uses their declared encoding.
  const label = encoding.trim().toLowerCase();
  if (asciiLabels.has(label)) return { text: bytes.toString("utf8"), warning: !isAscii(bytes) };
  if (latin1Labels.has(label)) return { text: bytes.toString("latin1"), warning: false };
  try { return { text: new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes), warning: false }; }
  catch { return { text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes), warning: true }; }
}
// A text clipboard can still represent directories preceding an undecodable component.
function exactPathPrefixLength(bytes: Buffer) {
  let start = 0;
  while (start < bytes.length) {
    const slash = bytes.indexOf(0x2f, start);
    const end = slash < 0 ? bytes.length : slash;
    if (!isUtf8(bytes.subarray(start, end))) return bytes.subarray(0, start).toString("utf8").length;
    start = end + 1;
  }
  return bytes.toString("utf8").length;
}
function identity(value: string | undefined): HistoryIdentity | null {
  if (!value) return null;
  const match = /^(.*) <([^<>]*)> (-?\d+) ([+-]\d{4})$/.exec(value);
  if (!match || !Number.isSafeInteger(Number(match[3]))) return null;
  return { name: match[1]!, email: match[2]!, timestamp: Number(match[3]), timezone: match[4]! };
}
function unavailable(state: Commit["metadataState"]): Commit {
  return { treeOid: null, objectParents: [], subject: "", body: null, author: null, committer: null, encoding: null, encodingWarning: false, metadataState: state };
}

/** Frame by declared byte length. A message can contain every possible delimiter byte. */
export function parseHistoryBatch(buffer: Buffer, expected: readonly string[]) {
  let offset = 0;
  const result = new Map<string, { type: string; contents: Buffer }>();
  for (const requested of expected) {
    const end = buffer.indexOf(10, offset);
    if (end < offset || end - offset > 512) fail("INVALID_OBJECT", "Git object frame header is incomplete.");
    const match = /^([0-9a-f]+) (blob|commit|tree|tag) (\d+)$/.exec(buffer.subarray(offset, end).toString("ascii"));
    if (!match || match[1] !== requested || !Number.isSafeInteger(Number(match[3]))) fail("INVALID_OBJECT", "Git object frame does not match its request.");
    const start = end + 1, next = start + Number(match[3]);
    if (next >= buffer.length || buffer[next] !== 10) fail("INVALID_OBJECT", "Git object frame contents are incomplete.");
    result.set(requested, { type: match[2]!, contents: Buffer.from(buffer.subarray(start, next)) });
    offset = next + 1;
  }
  if (offset !== buffer.length) fail("INVALID_OBJECT", "Git returned unexpected object frame data.");
  return result;
}

function parseCommit(contents: Buffer, format: Format): Commit {
  const end = contents.indexOf(Buffer.from("\n\n"));
  if (end < 0) return unavailable("invalid");
  const fields = new Map<string, Buffer[]>();
  for (const line of contents.subarray(0, end).toString("latin1").split("\n")) {
    if (line.startsWith(" ")) continue; // signature/mergetag continuation, never a new field
    const space = line.indexOf(" ");
    if (space < 1 || line.includes("\0")) return unavailable("invalid");
    const key = line.slice(0, space);
    fields.set(key, [...fields.get(key) ?? [], Buffer.from(line.slice(space + 1), "latin1")]);
  }
  const field = (key: string) => fields.get(key)?.[0];
  const tree = field("tree")?.toString("ascii") ?? "";
  const parents = (fields.get("parent") ?? []).map(value => value.toString("ascii"));
  if (!validOid(tree, format) || parents.some(parent => !validOid(parent, format))) return unavailable("invalid");
  const encoding = field("encoding")?.toString("latin1") ?? null;
  const body = decode(contents.subarray(end + 2), encoding ?? "utf-8");
  const author = decode(field("author") ?? Buffer.alloc(0), encoding ?? "utf-8");
  const committer = decode(field("committer") ?? Buffer.alloc(0), encoding ?? "utf-8");
  const authorIdentity = identity(author.text), committerIdentity = identity(committer.text);
  return {
    treeOid: tree, objectParents: parents, subject: [...body.text.split(/\r?\n/, 1)[0]!].slice(0, 256).join(""), body,
    author: authorIdentity, committer: committerIdentity, encoding, encodingWarning: body.warning || author.warning || committer.warning,
    metadataState: authorIdentity && committerIdentity ? "ready" : "invalid",
  };
}

export interface HistoryServiceOptions {
  /** Injection is for controlled tests. The default always disables lazy fetching. */
  gitProcess?: Pick<GitProcess, "run">;
  now?: () => number; timeoutMs?: number; ttlMs?: number; maxSessions?: number; maxSessionBytes?: number; maxCacheBytes?: number;
}

export class HistoryService {
  private readonly git: Pick<GitProcess, "run">;
  private readonly now: () => number;
  private readonly limits: { timeout: number; ttl: number; sessions: number; sessionBytes: number; cacheBytes: number };
  private readonly sessions = new Map<string, Session>();
  private readonly cursors = new Map<string, { sessionId: string; page: number }>();
  private readonly shutdown = new AbortController();
  private activeRequests = 0;
  constructor(options: HistoryServiceOptions = {}) {
    this.git = options.gitProcess ?? new GitProcess({ env: { GIT_NO_LAZY_FETCH: "1" }, timeoutMs: 20_000 });
    this.now = options.now ?? Date.now;
    this.limits = { timeout: options.timeoutMs ?? 20_000, ttl: options.ttlMs ?? 600_000, sessions: options.maxSessions ?? 20, sessionBytes: options.maxSessionBytes ?? 16 * MiB, cacheBytes: options.maxCacheBytes ?? 128 * MiB };
    for (const value of Object.values(this.limits)) if (!Number.isSafeInteger(value) || value <= 0) throw new Error("History limits must be positive integers.");
  }

  private async operation<T>(options: ReadOptions, work: (signal: AbortSignal) => Promise<T>, session?: Session): Promise<T> {
    if (this.shutdown.signal.aborted) fail("CLOSED", "History service is closed.");
    if (this.activeRequests >= this.limits.sessions) fail("HISTORY_LIMIT", "Too many history reads are active. Wait and retry.");
    this.activeRequests++;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new DOMException("History request timed out.", "TimeoutError")), this.limits.timeout);
    timer.unref();
    const signal = AbortSignal.any([this.shutdown.signal, deadline.signal, ...options.signal ? [options.signal] : [], ...session ? [session.controller.signal] : []]);
    if (session) session.active++;
    try { signal.throwIfAborted(); return await work(signal); }
    finally { deadline.abort(); clearTimeout(timer); this.activeRequests--; if (session) session.active--; }
  }
  private run(path: string, args: readonly string[], signal: AbortSignal, extra: { input?: Buffer | string; allowedExitCodes?: readonly number[]; maxOutputBytes?: number } = {}): Promise<GitResult> {
    return this.git.run(path, ["--no-optional-locks", ...args], { ...extra, signal, timeoutMs: this.limits.timeout, maxOutputBytes: extra.maxOutputBytes ?? 8 * MiB });
  }
  private forget(session: Session) {
    session.controller.abort(); this.sessions.delete(session.id);
    for (const [key, value] of this.cursors) if (value.sessionId === session.id) this.cursors.delete(key);
  }
  private prune(except?: Session) {
    for (const session of this.sessions.values()) if (session !== except && !session.active && session.touched + this.limits.ttl <= this.now()) this.forget(session);
  }
  private reserve(session: Session, bytes: number, adding = false) {
    this.prune(session);
    if (session.bytes + bytes > this.limits.sessionBytes) fail("HISTORY_LIMIT", "History snapshot reached its memory limit. Refresh or select fewer branches.");
    const total = () => [...this.sessions.values()].reduce((sum, value) => sum + value.bytes, 0) + bytes + (adding ? session.bytes : 0);
    while ((adding && this.sessions.size >= this.limits.sessions) || total() > this.limits.cacheBytes) {
      const candidate = [...this.sessions.values()].filter(value => value !== session && !value.active).sort((a, b) => a.touched - b.touched)[0];
      if (!candidate) fail("HISTORY_LIMIT", "History cache is busy. Close another history view and retry.");
      this.forget(candidate);
    }
    session.bytes += bytes;
  }
  private async session(path: string, id: string, scopeKey = ""): Promise<Session> {
    this.prune();
    const session = this.sessions.get(id);
    if (!session) fail("CURSOR_EXPIRED", "History snapshot expired. Refresh history.");
    if (session.scopeKey !== scopeKey || !isAbsolute(path) || await realpath(path) !== session.path) fail("INVALID_SCOPE", "History snapshot belongs to another workspace or repository.");
    session.touched = this.now(); return session;
  }
  private async locked<T>(session: Session, work: () => Promise<T>): Promise<T> {
    const result = session.tail.then(work, work);
    session.tail = result.catch(() => undefined);
    return result;
  }

  private async state(path: string, signal: AbortSignal): Promise<State> {
    if (!isAbsolute(path)) fail("INVALID_SCOPE", "History requires an absolute repository directory.");
    const canonical = await realpath(path);
    const [top, git, common, formatResult, refResult, headResult, symbolic] = await Promise.all([
      this.run(canonical, ["rev-parse", "--show-toplevel"], signal),
      this.run(canonical, ["rev-parse", "--absolute-git-dir"], signal),
      this.run(canonical, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal),
      this.run(canonical, ["rev-parse", "--show-object-format"], signal),
      this.run(canonical, ["for-each-ref", "--sort=refname", "--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(symref)%00", "refs/heads/", "refs/remotes/", "refs/tags/", "refs/replace/"], signal),
      this.run(canonical, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], signal, { allowedExitCodes: [0, 1] }),
      this.run(canonical, ["symbolic-ref", "--quiet", "HEAD"], signal, { allowedExitCodes: [0, 1] }),
    ]);
    if (await realpath(recordText(top.stdout)) !== canonical) fail("INVALID_SCOPE", "History target is not the discovered repository root.");
    const gitDirectory = await realpath(recordText(git.stdout)), commonDirectory = await realpath(recordText(common.stdout));
    const format = recordText(formatResult.stdout);
    if (format !== "sha1" && format !== "sha256") fail("INVALID_OBJECT", "This repository object format is unsupported.");
    const refs: HistoryRef[] = [], replacements: string[] = [], warnings: string[] = refResult.stderr.length ? [refResult.stderr.toString("utf8")] : [];
    const decodedRefs = decode(refResult.stdout);
    if (decodedRefs.warning) fail("INVALID_OBJECT", "Non-UTF8 reference names cannot be selected safely in this history view.");
    const refLines = decodedRefs.text.split("\n").filter(Boolean);
    if (refLines.length > 10_000) fail("HISTORY_LIMIT", "Repository has too many references for this history view.");
    for (const line of refLines) {
      const fields = line.split("\0");
      if (fields.length !== 7 || fields[6] !== "") fail("INVALID_OBJECT", "Git reference framing is invalid.");
      const [name, value, type, peeled, peeledType, symref] = fields as [string, string, string, string, string, string, string];
      oid(value, format);
      if (name.startsWith("refs/replace/")) { replacements.push(name, value); continue; }
      let commit: string | null = type === "commit" ? value : peeledType === "commit" ? oid(peeled, format) : null;
      if (type === "tag" && peeledType === "tag") {
        const resolved = await this.run(canonical, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`], signal, { allowedExitCodes: [0, 1] });
        if (resolved.status === 0) commit = oid(recordText(resolved.stdout), format);
      }
      if (!commit) { warnings.push("A reference that does not point to a commit was excluded."); continue; }
      refs.push({ name, oid: commit, kind: name.startsWith("refs/heads/") ? "local" : name.startsWith("refs/remotes/") ? "remote" : "tag", ...symref ? { symbolic: symref } : {} });
    }
    const head = headResult.status === 0 ? oid(recordText(headResult.stdout), format) : null;
    if (head) refs.push({ name: "HEAD", oid: head, kind: "head", ...symbolic.status === 0 ? { symbolic: recordText(symbolic.stdout) } : {} });
    else {
      if (symbolic.status !== 0) fail("OBJECT_UNAVAILABLE", "HEAD cannot be read. This is not a clean empty repository.");
      const existing = await this.run(canonical, ["show-ref", "--verify", "--quiet", recordText(symbolic.stdout)], signal, { allowedExitCodes: [0, 1] });
      if (existing.status === 0) fail("OBJECT_UNAVAILABLE", "HEAD does not point to a readable commit. This is not an empty repository.");
    }
    const optional = async (file: string) => {
      try {
        if ((await stat(file)).size > MiB) fail("HISTORY_LIMIT", "Repository history boundary metadata exceeds its read limit.");
        const bytes = await readFile(file, { signal });
        if (bytes.length > MiB) fail("HISTORY_LIMIT", "Repository history boundary metadata exceeds its read limit.");
        return bytes;
      }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return Buffer.alloc(0); throw error; }
    };
    const [shallowBytes, graftBytes, alternates, topStat, gitStat, commonStat] = await Promise.all([
      optional(join(commonDirectory, "shallow")), optional(join(commonDirectory, "info", "grafts")), optional(join(commonDirectory, "objects", "info", "alternates")),
      stat(canonical), stat(gitDirectory), stat(commonDirectory),
    ]);
    const shallow = new Set(shallowBytes.toString("ascii").split("\n").filter(Boolean).map(value => oid(value, format)));
    if (replacements.length || graftBytes.length) warnings.push("This repository uses replacement objects or grafted history.");
    return {
      path: canonical, gitDirectory, commonDirectory, format, refs, head, shallow, warnings: [...new Set(warnings)],
      identity: digest(JSON.stringify([canonical, gitDirectory, commonDirectory, ...[topStat, gitStat, commonStat].map(value => [value.dev, value.ino])])),
      refsHash: digest(JSON.stringify([refs, refResult.stdout.toString("base64")])), guard: digest(JSON.stringify([format, replacements, shallowBytes.toString("base64"), graftBytes.toString("base64"), alternates.toString("base64")])),
    };
  }
  private checkState(session: Session, state: State) {
    if (session.state.identity !== state.identity || session.state.guard !== state.guard) fail("CURSOR_STALE", "Repository identity or history boundaries changed. Refresh history.");
  }
  private roots(state: State, filter: HistoryFilter): string[] {
    if (filter.mode === "current") return state.head ? [state.head] : [];
    if (filter.mode === "all") return [...new Set(state.refs.map(ref => ref.oid))];
    if (!filter.refs?.length) fail("INVALID_SCOPE", "Select at least one existing branch or tag.");
    return [...new Set(filter.refs.map(name => {
      const ref = state.refs.find(value => value.name === name);
      if (!ref) fail("INVALID_SCOPE", "A selected history reference no longer exists. Refresh history.");
      return ref.oid;
    }))];
  }
  private async traversal(session: Session, count: number, signal: AbortSignal): Promise<Traversal[]> {
    if (!session.roots.length) return [];
    const { author, message, sha } = session.filter;
    const args = ["rev-list", "--topo-order", "--parents", "--fixed-strings", "--regexp-ignore-case"];
    if (author) args.push(`--author=${author}`);
    if (message) args.push(`--grep=${message}`);
    const prefix = sha?.toLowerCase();
    const batch = prefix ? Math.max(count, 8192) : count;
    const rows: Traversal[] = [];
    const input = session.roots.join("\n") + "\n";
    for (let skip = 0; rows.length < count; skip += batch) {
      const result = await this.run(session.path, [...args, `--skip=${skip}`, `--max-count=${batch}`, "--stdin"], signal, { input });
      const lines = result.stdout.toString("ascii").trimEnd().split("\n").filter(Boolean);
      for (const line of lines) {
        if (prefix && !line.startsWith(prefix)) continue;
        const [value, ...parents] = line.split(" ");
        rows.push({ oid: oid(value!, session.state.format), parents: parents.map(parent => oid(parent, session.state.format)) });
        if (rows.length === count) break;
      }
      if (lines.length < batch) break;
    }
    if (new Set(rows.map(row => row.oid)).size !== rows.length) fail("INVALID_OBJECT", "Git traversal returned duplicate commits.");
    return rows;
  }
  private async objectInfo(path: string, values: string[], signal: AbortSignal) {
    if (!values.length) return new Map<string, { type: string; size: number }>();
    const result = await this.run(path, ["cat-file", "--batch-check"], signal, { input: values.join("\n") + "\n" });
    const lines = result.stdout.toString("ascii").split("\n");
    if (lines.pop() !== "" || lines.length !== values.length) fail("INVALID_OBJECT", "Git object size frames are incomplete.");
    const records = new Map<string, { type: string; size: number }>();
    for (let index = 0; index < values.length; index++) {
      const fields = lines[index]!.split(" ");
      if (fields[0] !== values[index]) fail("INVALID_OBJECT", "Git object size identity does not match.");
      if (fields.length === 2 && fields[1] === "missing") continue;
      const size = Number(fields[2]);
      if (fields.length !== 3 || !/^(commit|blob|tree|tag)$/.test(fields[1]!) || !Number.isSafeInteger(size) || size < 0) fail("INVALID_OBJECT", "Git object size frame is invalid.");
      records.set(values[index]!, { type: fields[1]!, size });
    }
    return records;
  }
  private async contents(path: string, values: string[], signal: AbortSignal) {
    if (!values.length) return new Map<string, { type: string; contents: Buffer }>();
    const result = await this.run(path, ["cat-file", "--batch"], signal, { input: values.join("\n") + "\n", maxOutputBytes: 4 * MiB + values.length * 512 });
    return parseHistoryBatch(result.stdout, values);
  }
  private async commits(session: Session, values: string[], signal: AbortSignal) {
    const infos = await this.objectInfo(session.path, values, signal);
    const result = new Map<string, Commit>();
    let chunk: string[] = [], bytes = 0;
    const flush = async () => {
      const objects = await this.contents(session.path, chunk, signal);
      for (const value of chunk) {
        const object = objects.get(value)!;
        if (object.type !== "commit") fail("INVALID_OBJECT", "History contains a non-commit object.");
        result.set(value, parseCommit(object.contents, session.state.format));
      }
      chunk = []; bytes = 0;
    };
    for (const value of values) {
      const info = infos.get(value);
      if (!info) { result.set(value, unavailable("unavailable")); continue; }
      if (info.type !== "commit") fail("INVALID_OBJECT", "History contains a non-commit object.");
      if (info.size > MiB) { result.set(value, unavailable("tooLarge")); continue; }
      if (bytes + info.size > 4 * MiB) await flush();
      chunk.push(value); bytes += info.size;
    }
    if (chunk.length) await flush(); return result;
  }
  private async page(session: Session, index: number, signal: AbortSignal): Promise<HistoryPage> {
    const before = await this.state(session.path, signal); this.checkState(session, before);
    const cached = session.pages.get(index);
    if (cached) {
      const available = await this.objectInfo(session.path, cached.rows.map(row => row.oid), signal);
      if (cached.rows.some(row => available.get(row.oid)?.type !== "commit")) fail("OBJECT_UNAVAILABLE", "A retained history object is no longer available. Refresh history.");
      const after = await this.state(session.path, signal); this.checkState(session, after);
      return { ...structuredClone(cached), historyChanged: before.refsHash !== session.state.refsHash || after.refsHash !== session.state.refsHash };
    }
    const offset = index * session.pageSize;
    if (offset !== session.prefix.length) fail("INVALID_SCOPE", "History pages must be loaded in order.");
    const traversal = await this.traversal(session, offset + session.pageSize + 1, signal);
    for (let i = 0; i < offset; i++) if (JSON.stringify(traversal[i]) !== JSON.stringify(session.prefix[i])) fail("CURSOR_STALE", "History traversal order changed. Refresh history.");
    const added = traversal.slice(offset, offset + session.pageSize);
    const commits = await this.commits(session, added.map(row => row.oid), signal);
    const after = await this.state(session.path, signal); this.checkState(session, after);
    if (before.guard !== after.guard) fail("CURSOR_STALE", "History boundaries changed while loading. Refresh history.");
    const rows: HistoryRow[] = added.map(row => {
      const commit = commits.get(row.oid)!;
      return { ...row, boundary: session.state.shallow.has(row.oid), subject: commit.subject,
        ...(commit.treeOid !== null && { comparisonParent: commit.objectParents[0] ?? null }),
        author: commit.author, committer: commit.committer, metadataState: commit.metadataState, encoding: commit.encoding, encodingWarning: commit.encodingWarning, refs: session.state.refs.filter(ref => ref.oid === row.oid) };
    });
    const hasMore = traversal.length > offset + session.pageSize, cursor = hasMore ? token() : null;
    const page: HistoryPage = { snapshotId: session.id, repositoryPath: session.path, objectFormat: session.state.format, head: session.state.head, filter: session.filter, refs: session.state.refs, rows, page: index, cursor, hasMore, historyChanged: before.refsHash !== session.state.refsHash || after.refsHash !== session.state.refsHash, shallow: session.state.shallow.size > 0, warnings: session.state.warnings };
    const bytes = Buffer.byteLength(JSON.stringify(page));
    if (bytes > 8 * MiB) fail("HISTORY_LIMIT", "History page exceeds the response limit. Select fewer references.");
    this.reserve(session, bytes + Buffer.byteLength(JSON.stringify(added)));
    session.prefix.push(...added); for (const row of rows) session.rows.set(row.oid, row);
    session.pages.set(index, page); if (cursor) this.cursors.set(cursor, { sessionId: session.id, page: index + 1 });
    return structuredClone(page);
  }

  async open(path: string, options: ReadOptions & { filter?: HistoryFilter; pageSize?: number } = {}): Promise<HistoryPage> {
    const filter = historyFilterSchema.parse(options.filter ?? { mode: "all" });
    const pageSize = options.pageSize ?? 50;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) fail("INVALID_SCOPE", "History page size must be between 1 and 100.");
    return this.operation(options, async signal => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const state = await this.state(path, signal);
        const session: Session = { id: randomUUID(), path: state.path, scopeKey: options.scopeKey ?? "", state, roots: this.roots(state, filter), filter, pageSize, prefix: [], rows: new Map(), pages: new Map(), fileSets: new Map(), files: new Map(), tail: Promise.resolve(), controller: new AbortController(), touched: this.now(), bytes: 0, active: 1 };
        this.reserve(session, 0, true); this.sessions.set(session.id, session);
        try {
          const page = await this.page(session, 0, signal);
          if (page.historyChanged) { this.forget(session); continue; }
          session.active = 0; return page;
        } catch (error) { this.forget(session); if (error instanceof HistoryError && error.code === "CURSOR_STALE" && attempt < 2) continue; throw error; }
      }
      fail("CURSOR_STALE", "Repository references keep changing. Wait and refresh history.");
    });
  }
  async next(path: string, cursor: string, options: ReadOptions = {}): Promise<HistoryPage> {
    this.prune(); const target = this.cursors.get(cursor);
    if (!target) fail("CURSOR_EXPIRED", "History cursor expired. Refresh history.");
    const session = await this.session(path, target.sessionId, options.scopeKey);
    return this.operation(options, signal => this.locked(session, () => this.page(session, target.page, signal)), session);
  }

  /** Inspect an existing snapshot without traversing, reading objects or allocating another session. */
  async check(path: string, snapshotId: string, options: ReadOptions = {}): Promise<{ historyChanged: boolean }> {
    const session = await this.session(path, snapshotId, options.scopeKey);
    return this.operation(options, signal => this.locked(session, async () => {
      const state = await this.state(session.path, signal); this.checkState(session, state);
      return { historyChanged: state.refsHash !== session.state.refsHash };
    }), session);
  }

  async message(path: string, snapshotId: string, value: string, options: ReadOptions = {}): Promise<{ message: string }> {
    const session = await this.session(path, snapshotId, options.scopeKey);
    return this.operation(options, signal => this.locked(session, async () => {
      this.checkState(session, await this.state(session.path, signal));
      if (!session.rows.has(value)) fail("INVALID_SCOPE", "This commit was not returned by the selected history snapshot.");
      const commit = (await this.commits(session, [value], signal)).get(value)!;
      this.checkState(session, await this.state(session.path, signal));
      if (commit.metadataState === "tooLarge") fail("HISTORY_LIMIT", "The commit object is too large to read its message.");
      if (commit.body === null) {
        if (commit.metadataState === "invalid") fail("INVALID_OBJECT", "The commit object has no readable message.");
        fail("OBJECT_UNAVAILABLE", "Commit message is unavailable.");
      }
      if (commit.body.warning) fail("INVALID_OBJECT", "The commit message cannot be decoded exactly as text.");
      const encoding = commit.encoding?.trim().toLowerCase() ?? "utf-8";
      // Other TextDecoder labels can resolve to a different codec, even with fatal enabled.
      if (encoding !== "utf-8" && encoding !== "utf8" && !asciiLabels.has(encoding) && !latin1Labels.has(encoding)) {
        fail("INVALID_OBJECT", "The commit message encoding is not supported for exact copying.");
      }
      return { message: commit.body.text };
    }), session);
  }

  private async fileSet(session: Session, value: string, parent: string | null, signal: AbortSignal): Promise<FileSet> {
    const key = `${value}:${parent ?? "root"}`, cached = session.fileSets.get(key);
    if (cached) return cached;
    let set: FileSet;
    try {
      const result = await this.run(session.path, ["diff-tree", "--no-commit-id", "--raw", "-z", "--no-abbrev", "-r", "--no-ext-diff", "--no-textconv", "-M50%", "-l1000", ...parent ? [parent, value] : ["--root", value], "--"], signal);
      const files: HistoryFileEntry[] = [], records: FileRecord[] = [];
      let offset = 0;
      const take = () => {
        const end = result.stdout.indexOf(0, offset);
        if (end < offset) fail("INVALID_OBJECT", "Historical file list has an incomplete path frame.");
        const bytes = result.stdout.subarray(offset, end); offset = end + 1; return bytes;
      };
      while (offset < result.stdout.length) {
        const header = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])(\d+)?$/.exec(take().toString("ascii"));
        if (!header) fail("INVALID_OBJECT", "Historical file metadata is invalid.");
        const oldOid = oid(header[3]!, session.state.format), newOid = oid(header[4]!, session.state.format);
        const oldPath = Buffer.from(take()), newPath = header[5] === "R" || header[5] === "C" ? Buffer.from(take()) : oldPath;
        const original = decode(oldPath), path = decode(newPath);
        const entry: HistoryFileEntry = { token: token(), path: path.text, ...header[5] === "R" || header[5] === "C" ? { originalPath: original.text } : {}, pathEncodingWarning: path.warning || original.warning,
          ...(path.warning || original.warning ? { exactPathPrefixLength: path.warning ? exactPathPrefixLength(newPath) : path.text.length } : {}),
          status: header[5]!, similarity: header[6] ? Number(header[6]) : null, oldOid: /^0+$/.test(oldOid) ? null : oldOid, newOid: /^0+$/.test(newOid) ? null : newOid, oldMode: header[1]!, newMode: header[2]! };
        files.push(entry); records.push({ entry, oid: value, parent, oldPath, newPath });
      }
      set = { files, state: "ready", warnings: result.stderr.length ? [result.stderr.toString("utf8")] : [], cursors: new Map() };
      this.reserve(session, Buffer.byteLength(JSON.stringify(files)) + records.reduce((sum, record) => sum + record.oldPath.length + record.newPath.length, 0));
      for (const record of records) session.files.set(record.entry.token, record);
    } catch (error) {
      if (!(error instanceof GitError) || !["GIT_EXIT", "OUTPUT_LIMIT"].includes(error.code)) throw error;
      set = { files: [], state: error.code === "OUTPUT_LIMIT" ? "tooLarge" : "unavailable", warnings: [error.message], cursors: new Map() };
    }
    this.reserve(session, key.length + 128 + Buffer.byteLength(JSON.stringify({ state: set.state, warnings: set.warnings })));
    session.fileSets.set(key, set); return set;
  }
  async detail(path: string, snapshotId: string, value: string, options: ReadOptions & { parent?: string | null; filesCursor?: string } = {}): Promise<HistoryDetail> {
    const session = await this.session(path, snapshotId, options.scopeKey);
    return this.operation(options, signal => this.locked(session, async () => {
      const state = await this.state(session.path, signal); this.checkState(session, state);
      const row = session.rows.get(value);
      if (!row) fail("INVALID_SCOPE", "This commit was not returned by the selected history snapshot.");
      const commit = (await this.commits(session, [value], signal)).get(value)!;
      const parent = options.parent === undefined ? commit.objectParents[0] ?? null : options.parent;
      if (parent !== null && !commit.objectParents.includes(parent) || parent === null && commit.objectParents.length > 0) fail("INVALID_SCOPE", "Selected comparison is not a parent of this commit.");
      let set: FileSet = { files: [], state: "unavailable", warnings: ["Commit metadata is unavailable; historical files were not treated as an empty change."], cursors: new Map() };
      if (commit.treeOid) set = await this.fileSet(session, value, parent, signal);
      let offset = 0;
      if (options.filesCursor) {
        const entry = [...set.cursors].find(([, cursor]) => cursor === options.filesCursor);
        if (!entry) fail("INVALID_SCOPE", "File cursor belongs to another commit comparison.");
        offset = entry[0];
      }
      const next = offset + 100, hasMore = set.files.length > next;
      if (hasMore && !set.cursors.has(next)) { this.reserve(session, 128); set.cursors.set(next, token()); }
      const after = await this.state(session.path, signal); this.checkState(session, after);
      return { snapshotId, oid: value, treeOid: commit.treeOid, objectParents: commit.objectParents, traversalParents: row.parents, selectedParent: parent, subject: commit.subject, body: commit.body?.text ?? null, author: commit.author, committer: commit.committer, metadataState: commit.metadataState, encoding: commit.encoding, encodingWarning: commit.encodingWarning, refs: row.refs, boundary: row.boundary, files: structuredClone(set.files.slice(offset, next)), filesCursor: hasMore ? set.cursors.get(next)! : null, totalFiles: set.state === "ready" ? set.files.length : null, filesState: set.state, warnings: [...session.state.warnings, ...set.warnings] };
    }), session);
  }
  async file(path: string, snapshotId: string, fileToken: string, options: ReadOptions = {}): Promise<HistoryFile> {
    const session = await this.session(path, snapshotId, options.scopeKey);
    return this.operation(options, signal => this.locked(session, async () => {
      const state = await this.state(session.path, signal); this.checkState(session, state);
      try {
      const file = session.files.get(fileToken);
      if (!file) fail("INVALID_SCOPE", "Historical file belongs to another commit or snapshot.");
      const entry = structuredClone(file.entry);
      const result: HistoryFile = { snapshotId, oid: file.oid, selectedParent: file.parent, entry, kind: "text", reason: null, old: { oid: entry.oldOid, mode: entry.oldMode, size: entry.oldOid ? null : 0, text: null }, new: { oid: entry.newOid, mode: entry.newMode, size: entry.newOid ? null : 0, text: null }, patch: null, warnings: [] };
      if (entry.oldMode === "160000" || entry.newMode === "160000") return { ...result, kind: "gitlink", reason: "Submodule commit identities are shown without entering another repository.", issue: { code: "HISTORY_SUBMODULE" } };
      const values = [...new Set([entry.oldOid, entry.newOid].filter((value): value is string => value !== null))];
      let infos: Map<string, { type: string; size: number }>;
      try { infos = await this.objectInfo(session.path, values, signal); }
      catch (error) {
        if (!(error instanceof GitError) || error.code !== "GIT_EXIT") throw error;
        return { ...result, kind: "unavailable", reason: "Historical content could not be read locally. Fetch explicitly and refresh.", issue: { code: "HISTORY_READ_FAILED" }, warnings: [error.message] };
      }
      for (const side of [result.old, result.new]) {
        const info = side.oid ? infos.get(side.oid) : undefined;
        if (side.oid && (!info || info.type !== "blob")) return { ...result, kind: "unavailable", reason: "A historical blob is unavailable locally. Fetch explicitly and refresh.", issue: { code: "HISTORY_BLOB_MISSING" } };
        side.size = info?.size ?? 0;
      }
      if ((imageFormat(entry.path) || imageFormat(entry.originalPath ?? entry.path)) && ![entry.oldMode, entry.newMode].includes("120000")) {
        const readSide = async (value: typeof result.old) => value.oid && value.size! <= IMAGE_MAX_BYTES
          ? (await this.run(session.path, ["cat-file", "blob", value.oid], signal, { maxOutputBytes: IMAGE_MAX_BYTES + 1 })).stdout : null;
        result.image = await imagePreviews.compare(session.path,
          { path: entry.originalPath ?? entry.path, exists: Boolean(entry.oldOid), size: result.old.size!, bytes: await readSide(result.old) },
          { path: entry.path, exists: Boolean(entry.newOid), size: result.new.size!, bytes: await readSide(result.new) });
        if (imageFormat(entry.path) !== "svg" && imageFormat(entry.originalPath ?? entry.path) !== "svg") return { ...result, kind: "image" };
      }
      if (entry.oldOid === entry.newOid && entry.oldMode !== entry.newMode) return { ...result, kind: "modeOnly", reason: "Only the file mode changed.", issue: { code: "HISTORY_MODE_ONLY" } };
      if ([result.old, result.new].some(side => side.size! > MiB)) return { ...result, kind: "large", reason: "Historical content exceeds the 1 MiB per-side display limit.", issue: { code: "HISTORY_BYTE_LIMIT" } };
      const objects = await this.contents(session.path, values, signal);
      if (values.some(value => objects.get(value)?.type !== "blob")) fail("INVALID_OBJECT", "Historical file content changed object type.");
      const oldBytes = entry.oldOid ? objects.get(entry.oldOid)!.contents : Buffer.alloc(0), newBytes = entry.newOid ? objects.get(entry.newOid)!.contents : Buffer.alloc(0);
      const oldText = decode(oldBytes), newText = decode(newBytes);
      if (oldBytes.includes(0) || newBytes.includes(0) || oldText.warning || newText.warning) return { ...result, kind: "binary", reason: "Binary or unsupported encoded historical content is not rendered as text.", issue: { code: "HISTORY_BINARY" } };
      if ([oldText.text, newText.text].some(text => text.split("\n").length > 20_000)) return { ...result, kind: "large", reason: "Historical text exceeds the 20,000 line display limit.", issue: { code: "HISTORY_LINE_LIMIT" } };
      result.old.text = entry.oldOid ? oldText.text : null; result.new.text = entry.newOid ? newText.text : null;
      if (entry.oldMode === "120000" || entry.newMode === "120000") return { ...result, kind: "symlink", reason: "Symbolic link targets are shown as stored text; links are not followed.", issue: { code: "HISTORY_SYMLINK" } };
      const directory = await mkdtemp(join(tmpdir(), "gittree-history-diff-"));
      try {
        const before = join(directory, "old"), after = join(directory, "new");
        await Promise.all([writeFile(before, oldBytes, { signal }), writeFile(after, newBytes, { signal })]);
        let patch: Buffer;
        try {
          patch = (await this.run(session.path, [...patchArgs, "--no-index", "--", before, after], signal, { allowedExitCodes: [0, 1], maxOutputBytes: MiB + 4096 })).stdout;
        } catch (error) { if (error instanceof GitError && error.code === "OUTPUT_LIMIT") return { ...result, kind: "large", reason: "Historical patch exceeds the 1 MiB display limit.", issue: { code: "HISTORY_PATCH_LIMIT" }, old: { ...result.old, text: null }, new: { ...result.new, text: null } }; throw error; }
        const index = patch.indexOf(Buffer.from("\n@@ "));
        const hunks = index < 0 ? Buffer.alloc(0) : patch.subarray(index + 1);
        if (hunks.length > MiB) return { ...result, kind: "large", reason: "Historical patch exceeds the 1 MiB display limit.", issue: { code: "HISTORY_PATCH_LIMIT" }, old: { ...result.old, text: null }, new: { ...result.new, text: null } };
        result.patch = hunks.toString("utf8");
      } finally { await rm(directory, { recursive: true, force: true }); }
      return result;
      } finally {
        if (!signal.aborted) { const after = await this.state(session.path, signal); this.checkState(session, after); }
      }
    }), session);
  }
  /** Call when the workspace's final discovery lease is released, if the host supplies that event. */
  releaseScope(scopeKey: string) { for (const session of this.sessions.values()) if (session.scopeKey === scopeKey) this.forget(session); }
  close() { this.shutdown.abort(); for (const session of this.sessions.values()) this.forget(session); }
}
