import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { historyCheckRpc, historyDetailSchema, historyFileSchema, historyMessageRpc, historyPageSchema, type HistoryPage } from "../shared/history.ts";
import { discoverRepositories } from "../server/discovery.ts";
import { GitError, GitProcess, runGit } from "../server/git-process.ts";
import { HistoryError, HistoryService, parseHistoryBatch } from "../server/history.ts";
import { registerHistoryHandlers } from "../server/history-rpc.ts";
import { RepositoryScopes } from "../server/scope.ts";

async function fixture(work: (directory: string) => Promise<void>) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "gittree-history-")));
  try { await work(directory); } finally { await rm(directory, { force: true, recursive: true }); }
}
async function repository(path: string, format?: string) {
  await mkdir(path, { recursive: true });
  await runGit(path, ["init", "-q", "--initial-branch=main", ...format ? [`--object-format=${format}`] : []]);
  await runGit(path, ["config", "user.name", "History Fixture"]);
  await runGit(path, ["config", "user.email", "history@example.invalid"]);
  await runGit(path, ["config", "commit.gpgsign", "false"]);
}
const gitText = async (path: string, args: string[]) => (await runGit(path, args)).stdout.toString("utf8").replace(/\n$/, "");
async function commit(path: string, message: string) {
  await runGit(path, ["add", "--all"]); await runGit(path, ["commit", "-qm", message, "--allow-empty"]); return gitText(path, ["rev-parse", "HEAD"]);
}
async function all(service: HistoryService, path: string, page: HistoryPage) {
  const result = [...page.rows];
  while (page.cursor) { page = await service.next(path, page.cursor); historyPageSchema.parse(page); result.push(...page.rows); }
  return result;
}
const historyFailure = (code: HistoryError["code"]) => (error: unknown) => error instanceof HistoryError && error.code === code;

test("unborn history is empty, detached history is usable, and Git failure is never an empty graph", () => fixture(async root => {
  const path = join(root, "repo"), service = new HistoryService();
  try {
    await repository(path);
    const empty = historyPageSchema.parse(await service.open(path));
    assert.equal(empty.rows.length, 0); assert.equal(empty.head, null); assert.equal(empty.hasMore, false);
    await writeFile(join(path, ".git", "refs", "heads", "main"), "0000000000000000000000000000000000000000\n");
    await assert.rejects(service.open(path)); await rm(join(path, ".git", "refs", "heads", "main"));
    await assert.rejects(service.open(root), (error: unknown) => error instanceof GitError && error.code === "GIT_EXIT");
    const first = await commit(path, "First commit");
    await runGit(path, ["checkout", "--detach", first]);
    const detached = await service.open(path, { filter: { mode: "current" } });
    assert.equal(detached.head, first); assert.deepEqual(detached.rows.map(row => row.oid), [first]);
    assert.equal(detached.refs.find(ref => ref.name === "HEAD")?.symbolic, undefined);
    await writeFile(join(path, ".git", "HEAD"), "0000000000000000000000000000000000000000\n");
    await assert.rejects(service.open(path));
  } finally { service.close(); }
}));

test("branch, nested annotated tag and current filters use exact refs and retain topological parents", () => fixture(async root => {
  const path = join(root, "repo"), service = new HistoryService();
  try {
    await repository(path); const base = await commit(path, "base");
    await runGit(path, ["checkout", "-qb", "feature"]); const feature = await commit(path, "feature");
    await runGit(path, ["checkout", "main"]); const main = await commit(path, "main");
    await runGit(path, ["merge", "--no-ff", "feature", "-m", "merge"]);
    const merge = await gitText(path, ["rev-parse", "HEAD"]);
    await runGit(path, ["tag", "-a", "v1", "-m", "tag", base]);
    await runGit(path, ["tag", "-a", "nested", "-m", "nested tag", "v1"]);
    const blob = await gitText(path, ["hash-object", "--stdin", "-w"]); await runGit(path, ["tag", "blob-tag", blob]);
    await runGit(path, ["update-ref", "refs/remotes/origin/main", main]);
    const page = await service.open(path, { pageSize: 2 });
    const rows = await all(service, path, page);
    assert.deepEqual(rows.map(row => row.oid), (await gitText(path, ["rev-list", "--topo-order", merge, main, feature, base])).split("\n"));
    assert.deepEqual(rows[0]!.parents, [main, feature]);
    assert.equal(rows[0]!.comparisonParent, main);
    assert.equal(rows.find(row => row.oid === base)!.comparisonParent, null);
    const filtered = await service.open(path, { filter: { mode: "all", sha: merge } });
    assert.equal(filtered.rows[0]!.comparisonParent, main);
    assert.equal(page.refs.find(ref => ref.name === "refs/tags/nested")?.oid, base);
    assert.equal(page.refs.some(ref => ref.name === "refs/tags/blob-tag"), false);
    const selected = await service.open(path, { filter: { mode: "refs", refs: ["refs/heads/feature"] } });
    assert.deepEqual(selected.rows.map(row => row.oid), [feature, base]);
    await assert.rejects(service.open(path, { filter: { mode: "refs", refs: ["--all"] } }), historyFailure("INVALID_SCOPE"));
    await assert.rejects(service.open(path, { filter: { mode: "refs", refs: [] } }), historyFailure("INVALID_SCOPE"));
    const detail = historyDetailSchema.parse(await service.detail(path, page.snapshotId, merge));
    assert.deepEqual(detail.objectParents, [main, feature]); assert.equal(detail.selectedParent, main);
    assert.equal((await service.detail(path, page.snapshotId, merge, { parent: feature })).selectedParent, feature);
    await assert.rejects(service.detail(path, page.snapshotId, merge, { parent: base }), historyFailure("INVALID_SCOPE"));
  } finally { service.close(); }
}));

test("historical text retains blank context lines with a repository's custom diff formatting", () => fixture(async root => {
  const path = join(root, "blank-lines"), service = new HistoryService();
  try {
    await repository(path);
    await runGit(path, ["config", "diff.suppressBlankEmpty", "true"]);
    await writeFile(join(path, "notes.txt"), "first\n\nold\n");
    await commit(path, "Before");
    await writeFile(join(path, "notes.txt"), "first\n\nnew\n");
    const oid = await commit(path, "After");
    const page = await service.open(path);
    const detail = await service.detail(path, page.snapshotId, oid);
    const file = await service.file(path, page.snapshotId, detail.files[0]!.token);
    assert.match(file.patch!, / first\n \n-old\n\+new\n/);
  } finally { service.close(); }
}));

test("author, full message and SHA filters intersect before pagination across the selected history", () => fixture(async root => {
  const path = join(root, "filtered"), service = new HistoryService();
  try {
    await repository(path);
    const first = await commit(path, "first\n\nBody [ticket.42]");
    const second = await commit(path, "second [TICKET.42]");
    await commit(path, "unrelated");
    await runGit(path, ["config", "user.name", "Other"]);
    await runGit(path, ["config", "user.email", "other@example.invalid"]);
    await commit(path, "third [ticket.42]");
    for (const author of ["HISTORY FIX", "History@Example"]) {
      const match = await service.open(path, { pageSize: 1, filter: { mode: "all", author, message: "[ticket.42]" } });
      assert.deepEqual((await all(service, path, match)).map(row => row.oid), [second, first]);
    }
    const selected = await service.open(path, { pageSize: 1, filter: { mode: "current", author: "fixture", message: "[ticket.42]", sha: first.slice(0, 8).toUpperCase() } });
    assert.deepEqual(selected.rows.map(row => row.oid), [first]);
    assert.equal((await service.detail(path, selected.snapshotId, first)).objectParents.length, 0);
    const none = await service.open(path, { filter: { mode: "all", author: "other", sha: first } });
    assert.equal(none.rows.length, 0);
    await assert.rejects(service.open(path, { filter: { mode: "all", sha: "not-hex" } }));
  } finally { service.close(); }
}));

test("pinned pagination survives refs moving and concurrent retries return one immutable page", () => fixture(async root => {
  const path = join(root, "repo"), service = new HistoryService();
  try {
    await repository(path); for (let index = 0; index < 8; index++) await commit(path, `commit ${index}`);
    const expected = (await gitText(path, ["rev-list", "--topo-order", "HEAD"])).split("\n");
    const first = await service.open(path, { pageSize: 2 }); assert.ok(first.cursor);
    await commit(path, "new external commit"); await runGit(path, ["branch", "new-ref"]);
    const [a, b] = await Promise.all([service.next(path, first.cursor), service.next(path, first.cursor)]);
    assert.deepEqual(a, b); assert.equal(a.historyChanged, true); assert.equal(a.page, 1);
    assert.deepEqual([...first.rows, ...await all(service, path, a)].map(row => row.oid), expected);
    a.rows[0]!.subject = "client mutation";
    assert.notEqual((await service.next(path, first.cursor)).rows[0]!.subject, "client mutation");
    assert.equal((await service.open(path)).rows.length, 9);
  } finally { service.close(); }
}));

test("fully loaded snapshots detect external non-HEAD branch and tag changes without new sessions or traversal", () => fixture(async root => {
  await repository(root); const head = await commit(root, "one page");
  const git = new GitProcess({ env: { GIT_NO_LAZY_FETCH: "1" } });
  let inspecting = false; const commands: string[][] = [];
  const service = new HistoryService({ maxSessions: 1, gitProcess: { run: (cwd, args, options) => {
    if (inspecting) commands.push([...args]); return git.run(cwd, args, options);
  } } });
  try {
    const page = await service.open(root); assert.equal(page.cursor, null); assert.equal(page.hasMore, false);
    const original = structuredClone(page);
    inspecting = true;
    assert.deepEqual(await service.check(root, page.snapshotId), { historyChanged: false });
    await runGit(root, ["branch", "external-branch", head]);
    assert.deepEqual(await service.check(root, page.snapshotId), { historyChanged: true });
    await runGit(root, ["branch", "-d", "external-branch"]);
    assert.equal((await service.check(root, page.snapshotId)).historyChanged, false);
    await runGit(root, ["tag", "external-tag", head]);
    assert.equal((await service.check(root, page.snapshotId)).historyChanged, true);
    await runGit(root, ["tag", "-d", "external-tag"]);
    assert.equal((await service.check(root, page.snapshotId)).historyChanged, false);
    assert.equal(await gitText(root, ["rev-parse", "HEAD"]), head);
    assert.equal(commands.some(args => args.includes("rev-list") || args.includes("cat-file") || args.includes("diff-tree")), false);
    assert.deepEqual(page, original); // inspection cannot relabel or append to the fixed graph
    assert.equal((await service.detail(root, page.snapshotId, head)).oid, head); // maxSessions=1 was not evicted
  } finally { service.close(); }
}));

test("checking a tag detects an annotation rewrite with unchanged peeled commit and rejects semantic changes", () => fixture(async root => {
  const service = new HistoryService();
  try {
    await repository(root); const head = await commit(root, "base"); await runGit(root, ["tag", "-a", "release", "-m", "old annotation", head]);
    const page = await service.open(root, { scopeKey: "workspace-a" });
    await assert.rejects(service.check(root, page.snapshotId, { scopeKey: "workspace-b" }), historyFailure("INVALID_SCOPE"));
    assert.equal((await service.check(root, page.snapshotId, { scopeKey: "workspace-a" })).historyChanged, false);
    await runGit(root, ["tag", "-fa", "release", "-m", "new annotation", head]);
    assert.equal((await service.check(root, page.snapshotId, { scopeKey: "workspace-a" })).historyChanged, true);
    assert.equal(await gitText(root, ["rev-parse", "release^{commit}"]), head);
    await writeFile(join(root, ".git", "info", "grafts"), `${head}\n`);
    await assert.rejects(service.check(root, page.snapshotId, { scopeKey: "workspace-a" }), historyFailure("CURSOR_STALE"));
  } finally { service.close(); }
}));

test("workspace and repository identities isolate cursors, commits and historical file tokens", () => fixture(async root => {
  const a = join(root, "a"), b = join(root, "b"), service = new HistoryService();
  try {
    await repository(a); await writeFile(join(a, "file"), "a\n"); await commit(a, "one"); await commit(a, "two");
    await runGit(root, ["clone", "-q", a, b]);
    const page = await service.open(a, { pageSize: 1, scopeKey: "owner-a" }); assert.ok(page.cursor);
    await assert.rejects(service.next(a, page.cursor, { scopeKey: "owner-b" }), historyFailure("INVALID_SCOPE"));
    await assert.rejects(service.next(b, page.cursor, { scopeKey: "owner-a" }), historyFailure("INVALID_SCOPE"));
    await assert.rejects(service.detail(a, page.snapshotId, "HEAD", { scopeKey: "owner-a" }), historyFailure("INVALID_SCOPE"));
    const detail = await service.detail(a, page.snapshotId, page.rows[0]!.oid, { scopeKey: "owner-a" });
    assert.equal(detail.files.length, 0);
    const other = await service.open(a, { scopeKey: "owner-a" });
    const fileDetail = await service.detail(a, other.snapshotId, other.rows[1]!.oid, { scopeKey: "owner-a" });
    await assert.rejects(service.file(a, page.snapshotId, fileDetail.files[0]!.token, { scopeKey: "owner-a" }), historyFailure("INVALID_SCOPE"));
    service.releaseScope("owner-a");
    await assert.rejects(service.next(a, page.cursor, { scopeKey: "owner-a" }), historyFailure("CURSOR_EXPIRED"));
  } finally { service.close(); }
}));

test("shallow boundaries are explicit and deepening invalidates the old cursor", () => fixture(async root => {
  const source = join(root, "source"), path = join(root, "shallow"), service = new HistoryService();
  try {
    await repository(source); for (let index = 0; index < 5; index++) await commit(source, `commit ${index}`);
    await runGit(root, ["clone", "-q", "--depth=2", `file://${source}`, path]);
    const page = await service.open(path, { pageSize: 1 }); assert.equal(page.shallow, true); assert.ok(page.cursor);
    const next = await service.next(path, page.cursor); assert.equal(next.rows[0]!.boundary, true); assert.deepEqual(next.rows[0]!.parents, []);
    assert.equal(next.rows[0]!.comparisonParent, await gitText(source, ["rev-parse", `${next.rows[0]!.oid}^`]));
    const detail = await service.detail(path, page.snapshotId, next.rows[0]!.oid);
    assert.equal(detail.objectParents.length, 1); assert.equal(detail.filesState, "unavailable"); assert.equal(detail.totalFiles, null);
    await runGit(path, ["fetch", "--deepen=2"]);
    await assert.rejects(service.next(path, page.cursor), historyFailure("CURSOR_STALE"));
  } finally { service.close(); }
}));

test("replacement history, repository replacement and TTL invalidate sessions while ordinary repack does not", () => fixture(async root => {
  const path = join(root, "repo"); let clock = 10;
  const service = new HistoryService({ now: () => clock, ttlMs: 100 });
  try {
    await repository(path); const base = await commit(path, "base"); const tip = await commit(path, "tip");
    const page = await service.open(path, { pageSize: 1 }); assert.ok(page.cursor);
    await runGit(path, ["repack", "-ad"]); assert.equal((await service.next(path, page.cursor)).rows[0]!.oid, base);
    await runGit(path, ["replace", "--graft", tip]);
    await assert.rejects(service.next(path, page.cursor), historyFailure("CURSOR_STALE"));
    await runGit(path, ["replace", "-d", tip]);
    const fresh = await service.open(path, { pageSize: 1 }); assert.ok(fresh.cursor);
    clock += 101; await assert.rejects(service.next(path, fresh.cursor), historyFailure("CURSOR_EXPIRED"));
    const identity = await service.open(path, { pageSize: 1 }); assert.ok(identity.cursor);
    await rename(join(path, ".git"), join(path, ".saved-git")); await runGit(path, ["init", "-q"]);
    await assert.rejects(service.next(path, identity.cursor), historyFailure("CURSOR_STALE"));
  } finally { service.close(); }
}));

test("capacity evicts idle cursors explicitly and close rejects all future reads", () => fixture(async root => {
  const service = new HistoryService({ maxSessions: 1 });
  try {
    await repository(root); await commit(root, "one"); await commit(root, "two");
    const first = await service.open(root, { pageSize: 1 }); assert.ok(first.cursor);
    await service.open(root);
    await assert.rejects(service.next(root, first.cursor), historyFailure("CURSOR_EXPIRED"));
    service.close(); await assert.rejects(service.open(root), historyFailure("CLOSED"));
    const limited = new HistoryService({ maxSessionBytes: 20 });
    try { await assert.rejects(limited.open(root), historyFailure("HISTORY_LIMIT")); } finally { limited.close(); }
  } finally { service.close(); }
}));

test("octopus parent order is preserved and graft or actual object pruning cannot silently reuse old pages", () => fixture(async root => {
  const service = new HistoryService();
  try {
    await repository(root); const base = await commit(root, "base"), tree = await gitText(root, ["rev-parse", "HEAD^{tree}"]);
    const branch = async (name: string) => (await runGit(root, ["commit-tree", tree, "-p", base], { input: name })).stdout.toString().trim();
    const a = await branch("a"), b = await branch("b"), c = await branch("c");
    const merge = (await runGit(root, ["commit-tree", tree, "-p", a, "-p", b, "-p", c], { input: "octopus" })).stdout.toString().trim();
    await runGit(root, ["update-ref", "refs/heads/main", merge]);
    const page = await service.open(root, { pageSize: 1 }); assert.deepEqual(page.rows[0]!.parents, [a, b, c]); assert.ok(page.cursor);
    const next = await service.next(root, page.cursor);
    await writeFile(join(root, ".git", "info", "grafts"), `${merge} ${a}\n`);
    await assert.rejects(service.next(root, page.cursor), historyFailure("CURSOR_STALE")); await rm(join(root, ".git", "info", "grafts"));
    await runGit(root, ["update-ref", "refs/heads/main", base]); await runGit(root, ["reflog", "expire", "--expire=now", "--all"]); await runGit(root, ["gc", "--prune=now", "--quiet"]);
    assert.ok(next.rows[0]!.oid !== base);
    await assert.rejects(service.next(root, page.cursor), historyFailure("OBJECT_UNAVAILABLE"));
    await assert.rejects(service.message(root, page.snapshotId, merge), historyFailure("OBJECT_UNAVAILABLE"));
  } finally { service.close(); }
}));

test("a cached page checks history boundaries again after its object validation", () => fixture(async root => {
  await repository(root); await commit(root, "base"); await commit(root, "middle"); const tip = await commit(root, "tip");
  const git = new GitProcess({ env: { GIT_NO_LAZY_FETCH: "1" } }); let mutate = false;
  const service = new HistoryService({ gitProcess: { run: async (cwd, args, options) => {
    if (mutate && args.includes("--batch-check")) { mutate = false; await writeFile(join(root, ".git", "info", "grafts"), `${tip}\n`); }
    return git.run(cwd, args, options);
  } } });
  try {
    const first = await service.open(root, { pageSize: 1 }); assert.ok(first.cursor); await service.next(root, first.cursor);
    mutate = true; await assert.rejects(service.next(root, first.cursor), historyFailure("CURSOR_STALE"));
  } finally { service.close(); }
}));

test("raw object framing prevents message separators, NUL and forged headers from injecting commits", () => fixture(async root => {
  const git = new GitProcess();
  let readingMessageOnly = false;
  const service = new HistoryService({ gitProcess: { run: (path, args, options) => {
    if (readingMessageOnly) assert.equal(args.includes("diff-tree"), false);
    return git.run(path, args, options);
  } } });
  try {
    await repository(root); await commit(root, "base");
    const parent = await gitText(root, ["rev-parse", "HEAD"]), tree = await gitText(root, ["rev-parse", "HEAD^{tree}"]);
    const message = "Title\r\n\r\nNUL\0 record\u001e\n" + "f".repeat(40) + " commit 9\nforged  \n\n";
    const raw = Buffer.from(`tree ${tree}\nparent ${parent}\nauthor 姓名 <mail@example.invalid> 1700000000 +0800\ncommitter Fixture <f@example.invalid> 1700000001 -0700\ngpgsig signature\n continuation\n\n${message}`);
    const value = (await runGit(root, ["hash-object", "-t", "commit", "--literally", "-w", "--stdin"], { input: raw })).stdout.toString().trim();
    await runGit(root, ["update-ref", "refs/heads/main", value]);
    const page = await service.open(root);
    assert.equal(page.rows.length, 2); assert.equal(page.rows[0]!.author?.name, "姓名"); assert.equal(page.rows[0]!.subject, "Title");
    const detail = await service.detail(root, page.snapshotId, value);
    assert.equal(detail.body, message); assert.equal(detail.author?.timezone, "+0800");
    readingMessageOnly = true;
    assert.deepEqual(await service.message(root, page.snapshotId, value), { message });
    const result = await runGit(root, ["cat-file", "--batch"], { input: `${value}\n${parent}\n` });
    assert.deepEqual(parseHistoryBatch(result.stdout, [value, parent]).get(value)!.contents, raw);
    assert.throws(() => parseHistoryBatch(result.stdout.subarray(0, result.stdout.length - 1), [value, parent]), historyFailure("INVALID_OBJECT"));
    assert.throws(() => parseHistoryBatch(result.stdout, [parent, value]), historyFailure("INVALID_OBJECT"));
  } finally { service.close(); }
}));

test("declared encodings and oversized commit objects have explicit metadata states", () => fixture(async root => {
  const service = new HistoryService();
  try {
    await repository(root); await commit(root, "base");
    const tree = await gitText(root, ["rev-parse", "HEAD^{tree}"]);
    const create = async (encoding: string, message: Buffer, author = Buffer.from("Test")) => {
      const raw = Buffer.concat([
        Buffer.from(`tree ${tree}\nauthor `), author,
        Buffer.from(` <t@x> 1700000000 +0000\ncommitter Test <t@x> 1700000000 +0000\nencoding ${encoding}\n\n`), message,
      ]);
      const result = await runGit(root, ["hash-object", "-t", "commit", "--literally", "-w", "--stdin"], { input: raw });
      return result.stdout.toString().trim();
    };
    const latin = await create("ISO-8859-1", Buffer.from([0x63, 0x61, 0x66, 0xe9, 10, 10, 0x80, 10]));
    await runGit(root, ["update-ref", "refs/heads/latin", latin]);
    const unknown = await create("unknown-test-encoding", Buffer.from("unknown\n")); await runGit(root, ["update-ref", "refs/heads/unknown", unknown]);
    const large = await create("UTF-8", Buffer.alloc(1024 * 1024, 120)); await runGit(root, ["update-ref", "refs/heads/large", large]);
    const invalid = await create("UTF-8", Buffer.from([0xff])); await runGit(root, ["update-ref", "refs/heads/invalid", invalid]);
    const nonAscii = await create("US-ASCII", Buffer.from([0x80])); await runGit(root, ["update-ref", "refs/heads/non-ascii", nonAscii]);
    const authorWarning = await create("UTF-8", Buffer.from("valid message\n"), Buffer.from([0xff]));
    await runGit(root, ["update-ref", "refs/heads/author-warning", authorWarning]);
    const ambiguous = new Map<string, string>();
    for (const encoding of ["ISO-8859-9", "ISO-8859-11", "GB2312"]) {
      const oid = await create(encoding, Buffer.from([0x80]));
      await runGit(root, ["update-ref", `refs/heads/${encoding}`, oid]);
      ambiguous.set(encoding, oid);
    }
    const page = await service.open(root);
    assert.equal(page.rows.find(row => row.oid === latin)!.subject, "café"); assert.equal(page.rows.find(row => row.oid === latin)!.encodingWarning, false);
    assert.equal(page.rows.find(row => row.oid === unknown)!.encodingWarning, true);
    assert.equal(page.rows.find(row => row.oid === large)!.metadataState, "tooLarge");
    assert.equal(page.rows.find(row => row.oid === large)!.comparisonParent, undefined);
    assert.equal((await service.detail(root, page.snapshotId, large)).filesState, "unavailable");
    assert.deepEqual(await service.message(root, page.snapshotId, latin), { message: "café\n\n\u0080\n" });
    assert.equal(page.rows.find(row => row.oid === authorWarning)!.encodingWarning, true);
    assert.deepEqual(await service.message(root, page.snapshotId, authorWarning), { message: "valid message\n" });
    await assert.rejects(service.message(root, page.snapshotId, unknown), historyFailure("INVALID_OBJECT"));
    await assert.rejects(service.message(root, page.snapshotId, invalid), historyFailure("INVALID_OBJECT"));
    await assert.rejects(service.message(root, page.snapshotId, nonAscii), historyFailure("INVALID_OBJECT"));
    await assert.rejects(service.message(root, page.snapshotId, large), historyFailure("HISTORY_LIMIT"));
    for (const [encoding, oid] of ambiguous) {
      // The graph still shows a best-effort summary for these encodings.
      assert.ok(page.rows.find(row => row.oid === oid)?.subject, encoding);
      await assert.rejects(service.message(root, page.snapshotId, oid), historyFailure("INVALID_OBJECT"), encoding);
    }
  } finally { service.close(); }
}));

test("SHA-256 root, modification and deletion comparisons use full identities and no hard-coded empty tree", () => fixture(async root => {
  const service = new HistoryService();
  try {
    await repository(root, "sha256"); await writeFile(join(root, "file"), "old\n"); const base = await commit(root, "root");
    await writeFile(join(root, "file"), "new\n"); const changed = await commit(root, "changed"); await rm(join(root, "file")); const deleted = await commit(root, "deleted");
    const page = await service.open(root); assert.equal(page.objectFormat, "sha256"); assert.equal(page.rows[0]!.oid.length, 64);
    for (const value of [base, changed, deleted]) {
      const detail = await service.detail(root, page.snapshotId, value); assert.equal(detail.files.length, 1);
      const file = historyFileSchema.parse(await service.file(root, page.snapshotId, detail.files[0]!.token)); assert.equal(file.kind, "text");
      assert.ok(file.patch?.startsWith("@@ ")); assert.equal(file.patch?.includes(root), false);
      if (value === base) { assert.equal(file.old.oid, null); assert.equal(file.new.text, "old\n"); }
      if (value === changed) { assert.match(file.patch!, /-old\n\+new/); assert.equal(file.old.oid?.length, 64); }
      if (value === deleted) { assert.equal(file.new.oid, null); assert.equal(file.old.text, "new\n"); }
    }
  } finally { service.close(); }
}));

test("rename paths, special names and non-UTF8 bytes remain bound to exact blob tokens", () => fixture(async root => {
  const service = new HistoryService();
  try {
    await repository(root);
    const original = "old name\nwith tab\t:slash\\BOM\ufeff.txt", next = "new name\n:雪.txt";
    await writeFile(join(root, original), "a\nb\nc\nd\ne\n"); await commit(root, "old");
    await rename(join(root, original), join(root, next)); await writeFile(join(root, next), "a\nb\nc\nd\nchanged\n");
    // APFS rejects invalid UTF-8 filesystem names. Git trees can store them, so
    // construct the real index/tree object without checking that entry out.
    await runGit(root, ["add", "--all"]);
    const blob = (await runGit(root, ["hash-object", "-w", "--stdin"], { input: "non-UTF8 file path\n" })).stdout.toString().trim();
    await runGit(root, ["update-index", "-z", "--index-info"], { input: Buffer.concat([Buffer.from(`100644 ${blob}\t`), Buffer.from("ok/"), Buffer.from([0xff]), Buffer.from("/x\0")]) });
    const tree = await gitText(root, ["write-tree"]), parent = await gitText(root, ["rev-parse", "HEAD"]);
    const value = (await runGit(root, ["commit-tree", tree, "-p", parent], { input: "rename and bytes\n" })).stdout.toString().trim();
    await runGit(root, ["update-ref", "refs/heads/main", value]); const page = await service.open(root);
    const detail = await service.detail(root, page.snapshotId, value);
    const moved = detail.files.find(file => file.status === "R")!;
    assert.equal(moved.originalPath, original); assert.equal(moved.path, next);
    const file = await service.file(root, page.snapshotId, moved.token); assert.equal(file.old.text, "a\nb\nc\nd\ne\n"); assert.equal(file.new.text, "a\nb\nc\nd\nchanged\n");
    const bad = detail.files.find(entry => entry.pathEncodingWarning)!; assert.ok(bad);
    assert.equal(bad.exactPathPrefixLength, "ok/".length);
    assert.equal((await service.file(root, page.snapshotId, bad.token)).new.text, "non-UTF8 file path\n");
  } finally { service.close(); }
}));

test("binary, large, symlink, gitlink and mode-only changes report metadata without crossing repositories", () => fixture(async root => {
  const path = join(root, "repo"), service = new HistoryService();
  try {
    await repository(path); await writeFile(join(root, "outside"), "outside stays private\n");
    await writeFile(join(path, "mode"), "same\n"); await commit(path, "base");
    await chmod(join(path, "mode"), 0o755); await writeFile(join(path, "binary"), Buffer.from([0, 1, 2]));
    await writeFile(join(path, "large"), Buffer.alloc(1024 * 1024 + 1, 120)); await writeFile(join(path, "lines"), "x\n".repeat(20_001));
    await symlink("../outside", join(path, "link"));
    const target = await gitText(path, ["rev-parse", "HEAD"]); await runGit(path, ["update-index", "--add", "--cacheinfo", `160000,${target},module`]);
    await runGit(path, ["add", "--", "mode", "binary", "large", "lines", "link"]); await runGit(path, ["commit", "-qm", "specials"]);
    const page = await service.open(path), detail = await service.detail(path, page.snapshotId, page.rows[0]!.oid);
    const expected: Record<string, string> = { mode: "modeOnly", binary: "binary", large: "large", lines: "large", link: "symlink", module: "gitlink" };
    for (const entry of detail.files) {
      const file = historyFileSchema.parse(await service.file(path, page.snapshotId, entry.token)); assert.equal(file.kind, expected[entry.path]);
      if (entry.path === "link") assert.equal(file.new.text, "../outside");
      if (["large", "lines", "binary", "module", "mode"].includes(entry.path)) assert.equal(file.new.text, null);
    }
    assert.equal(await readFile(join(root, "outside"), "utf8"), "outside stays private\n");
  } finally { service.close(); }
}));

test("two allowed 1 MiB blobs can still produce a patch over its separate display budget", () => fixture(async root => {
  const service = new HistoryService();
  try {
    await repository(root); await writeFile(join(root, "file"), Buffer.alloc(1024 * 1024, 97)); await commit(root, "old");
    await writeFile(join(root, "file"), Buffer.alloc(1024 * 1024, 98)); await commit(root, "new");
    const page = await service.open(root), detail = await service.detail(root, page.snapshotId, page.rows[0]!.oid);
    const file = await service.file(root, page.snapshotId, detail.files[0]!.token);
    assert.equal(file.kind, "large"); assert.match(file.reason!, /patch/); assert.equal(file.old.size, 1024 * 1024); assert.equal(file.new.size, 1024 * 1024);
    assert.equal(file.old.text, null); assert.equal(file.new.text, null); assert.equal(file.patch, null);
  } finally { service.close(); }
}));

test("commit file pagination is stable and a cursor cannot switch comparisons", () => fixture(async root => {
  const service = new HistoryService();
  try {
    await repository(root); await Promise.all(Array.from({ length: 205 }, (_, i) => writeFile(join(root, `file-${i}`), `${i}\n`)));
    const value = await commit(root, "many files"), page = await service.open(root);
    const first = await service.detail(root, page.snapshotId, value); assert.equal(first.totalFiles, 205); assert.equal(first.files.length, 100); assert.ok(first.filesCursor);
    const next = await service.detail(root, page.snapshotId, value, { filesCursor: first.filesCursor }); assert.equal(next.files.length, 100); assert.ok(next.filesCursor);
    const last = await service.detail(root, page.snapshotId, value, { filesCursor: next.filesCursor }); assert.equal(last.files.length, 5); assert.equal(last.filesCursor, null);
    assert.equal(new Set([...first.files, ...next.files, ...last.files].map(entry => entry.token)).size, 205);
    await assert.rejects(service.detail(root, page.snapshotId, value, { filesCursor: "fabricated" }), historyFailure("INVALID_SCOPE"));
  } finally { service.close(); }
}));

test("partial clone missing blobs never lazy-fetch and historical reads never invoke external conversions", () => fixture(async root => {
  const source = join(root, "source"), path = join(root, "partial"), marker = join(root, "transport-called"), convertMarker = join(root, "converter-called");
  const service = new HistoryService();
  try {
    await repository(source); await writeFile(join(source, "file"), "protected historical blob\n"); await commit(source, "source");
    await runGit(source, ["config", "uploadpack.allowFilter", "true"]);
    await runGit(root, ["clone", "-q", "--filter=blob:none", "--no-checkout", `file://${source}`, path]);
    const transport = join(root, "transport.mjs"); await writeFile(transport, `import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(marker)},'called');process.exit(1);`);
    await runGit(path, ["config", "protocol.ext.allow", "always"]); await runGit(path, ["config", "remote.origin.url", `ext::${process.execPath} ${transport}`]);
    const page = await service.open(path), detail = await service.detail(path, page.snapshotId, page.rows[0]!.oid);
    const file = await service.file(path, page.snapshotId, detail.files[0]!.token); assert.equal(file.kind, "unavailable"); await assert.rejects(lstat(marker), { code: "ENOENT" });
    const converter = join(root, "converter.sh"); await writeFile(converter, `#!/bin/sh\nprintf called > '${convertMarker}'\nexit 1\n`); await chmod(converter, 0o755);
    await writeFile(join(source, ".gitattributes"), "* diff=history\n"); await writeFile(join(source, "file"), "new historical blob\n"); await commit(source, "changed");
    await runGit(source, ["config", "diff.external", converter]); await runGit(source, ["config", "diff.history.textconv", converter]);
    const sourcePage = await service.open(source), sourceDetail = await service.detail(source, sourcePage.snapshotId, sourcePage.rows[0]!.oid);
    for (const entry of sourceDetail.files) assert.equal((await service.file(source, sourcePage.snapshotId, entry.token)).kind, "text");
    await assert.rejects(lstat(convertMarker), { code: "ENOENT" });
  } finally { service.close(); }
}));

test("ten thousand real commits load incrementally without duplicate or omitted identities", () => fixture(async root => {
  const service = new HistoryService();
  try {
    await repository(root);
    const input = ["blob\nmark :1\ndata 5\nbase\n\n"];
    for (let i = 0; i < 10_000; i++) {
      const message = `commit ${i}`;
      input.push(`commit refs/heads/main\nmark :${i + 2}\ncommitter History <history@example.invalid> ${1700000000 + i} +0000\ndata ${Buffer.byteLength(message)}\n${message}\n${i ? `from :${i + 1}\n` : ""}M 100644 :1 file\n\n`);
    }
    await runGit(root, ["fast-import", "--quiet"], { input: input.join(""), timeoutMs: 30_000 });
    const expected = (await gitText(root, ["rev-list", "--topo-order", "HEAD"])).split("\n");
    const start = performance.now(); const first = await service.open(root, { pageSize: 100 });
    const firstMs = performance.now() - start;
    assert.equal(first.rows.length, 100); assert.ok(first.cursor);
    const rows = await all(service, root, first);
    assert.equal(rows.length, 10_000); assert.equal(new Set(rows.map(row => row.oid)).size, 10_000); assert.deepEqual(rows.map(row => row.oid), expected);
    assert.ok(firstMs < 20_000); process.stdout.write(`History fixture 10000 commits: first page ${Math.round(firstMs)} ms, full pagination ${Math.round(performance.now() - start)} ms\n`);
  } finally { service.close(); }
}));

test("history's total deadline, cancellation and close stop a controlled child rather than returning an empty graph", () => fixture(async root => {
  await repository(root); await commit(root, "base");
  const executable = join(root, "git-wrapper.mjs"), marker = join(root, "started");
  await writeFile(executable, `#!${process.execPath}\nimport {writeFileSync} from 'node:fs';import {spawnSync} from 'node:child_process';if(process.argv.includes('rev-list')){writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{},1000);}else{const p=spawnSync('/usr/bin/git',process.argv.slice(2),{stdio:'inherit'});process.exit(p.status??1);}\n`); await chmod(executable, 0o755);
  const wait = async () => { for (let i = 0; i < 200; i++) { try { return await readFile(marker, "utf8"); } catch { await new Promise(resolve => setTimeout(resolve, 20)); } } throw new Error("Controlled child did not start"); };
  const timeout = new HistoryService({ gitProcess: new GitProcess({ executable }), timeoutMs: 1000 });
  try { await assert.rejects(timeout.open(root), (error: unknown) => error instanceof GitError && error.code === "TIMEOUT"); }
  finally { timeout.close(); }
  await rm(marker, { force: true });
  const cancel = new HistoryService({ gitProcess: new GitProcess({ executable }), timeoutMs: 5000 }), controller = new AbortController();
  const pending = cancel.open(root, { signal: controller.signal }); const rejected = assert.rejects(pending, (error: unknown) => error instanceof GitError && error.code === "ABORTED");
  await wait(); controller.abort(); await rejected; cancel.close();
  await rm(marker, { force: true });
  const closing = new HistoryService({ gitProcess: new GitProcess({ executable }), timeoutMs: 5000, maxSessions: 1 });
  const active = closing.open(root); const closed = assert.rejects(active); await wait();
  await assert.rejects(closing.open(root), historyFailure("HISTORY_LIMIT")); closing.close(); await closed;
}));

test("RPC producer schemas match consumers and discovery scope is revalidated before returning reads", () => fixture(async root => {
  await repository(root); await writeFile(join(root, "file"), "value\n"); const first = await commit(root, "one\n\nFirst commit body"); await commit(root, "two");
  const discovered = await discoverRepositories(root), discoveredRepository = discovered.repositories[0]!, scopes = new RepositoryScopes();
  const lease = scopes.open("workspace", root); lease.update(discovered.repositories);
  const handlers = new Map<string, (input: any, context: any) => Promise<any>>();
  const close = registerHistoryHandlers({ handle: ((rpc: { name: string }, handler: (input: any, context: any) => Promise<any>) => { handlers.set(rpc.name, handler); }) as any }, scopes);
  const context = { paseo: { workspaces: { ref: () => ({ refresh: async () => ({ workspaceDirectory: root }) }) } } };
  const input = { workspaceId: "workspace", repositoryId: discoveredRepository.id };
  try {
    const page = historyPageSchema.parse(await handlers.get("history.open")!({ ...input, pageSize: 1 }, context)); assert.ok(page.cursor);
    const readMessage = handlers.get("history.message"); assert.ok(readMessage);
    const messageInput = { ...input, snapshotId: page.snapshotId, oid: first };
    await assert.rejects(readMessage(messageInput, context), historyFailure("INVALID_SCOPE"));
    assert.deepEqual(historyCheckRpc.output.parse(await handlers.get("history.check")!({ ...input, snapshotId: page.snapshotId }, context)), { historyChanged: false });
    await runGit(root, ["tag", "external-tag"]);
    assert.deepEqual(historyCheckRpc.output.parse(await handlers.get("history.check")!({ ...input, snapshotId: page.snapshotId }, context)), { historyChanged: true });
    const next = historyPageSchema.parse(await handlers.get("history.next")!({ ...input, cursor: page.cursor }, context));
    assert.deepEqual(historyMessageRpc.output.parse(await readMessage(historyMessageRpc.input.parse(messageInput), context)), { message: "one\n\nFirst commit body\n" });
    const detail = historyDetailSchema.parse(await handlers.get("history.detail")!({ ...input, snapshotId: page.snapshotId, oid: next.rows[0]!.oid }, context));
    historyFileSchema.parse(await handlers.get("history.file")!({ ...input, snapshotId: page.snapshotId, fileToken: detail.files[0]!.token }, context));
    lease.close(); await assert.rejects(handlers.get("history.next")!({ ...input, cursor: page.cursor }, context), /scope/);
    await assert.rejects(handlers.get("history.check")!({ ...input, snapshotId: page.snapshotId }, context), /scope/);
    await assert.rejects(readMessage(messageInput, context), /scope/);
  } finally { close(); scopes.close(); }
}));

test("an RPC whose discovery lease disappears during a read rejects and clears that scope", () => fixture(async root => {
  await repository(root); await commit(root, "one");
  const discovered = await discoverRepositories(root), target = discovered.repositories[0]!, scopes = new RepositoryScopes();
  const lease = scopes.open("workspace", root); lease.update(discovered.repositories);
  let resolutions = 0, captured: HistoryPage | undefined;
  const service = new HistoryService();
  const wrapped = { resolve: async (workspace: string, repository: string, directory: string) => {
    const result = await scopes.resolve(workspace, repository, directory); if (++resolutions === 1) queueMicrotask(() => lease.close()); return result;
  } };
  const original = service.open.bind(service);
  service.open = async (path, options) => { captured = await original(path, options); return captured; };
  const handlers = new Map<string, (input: any, context: any) => Promise<any>>();
  const close = registerHistoryHandlers({ handle: ((rpc: { name: string }, handler: (input: any, context: any) => Promise<any>) => { handlers.set(rpc.name, handler); }) as any }, wrapped, service);
  const context = { paseo: { workspaces: { ref: () => ({ refresh: async () => ({ workspaceDirectory: root }) }) } } };
  try {
    await assert.rejects(handlers.get("history.open")!({ workspaceId: "workspace", repositoryId: target.id }, context), /scope/);
    assert.ok(captured);
    await assert.rejects(service.detail(root, captured.snapshotId, captured.rows[0]!.oid, { scopeKey: JSON.stringify(["workspace", target.id]) }), historyFailure("CURSOR_EXPIRED"));
  } finally { close(); scopes.close(); }
}));
