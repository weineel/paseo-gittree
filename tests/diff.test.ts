import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyDiffSelection, DiffError, readDiff, type DiffSnapshot } from "../server/diff.ts";
import { runGit } from "../server/git-process.ts";
import { changedRows, diffDocuments, fullDiffRows } from "../client/diff-model.ts";
import { diffSchema } from "../shared/changes.ts";

async function temporary(work: (repository: string) => Promise<void>) {
  const path = await realpath(await mkdtemp(join(tmpdir(), "paseo-gittree-diff-")));
  try {
    await runGit(path, ["init", "--quiet"]);
    for (const [key, value] of [["user.name", "GitTree Test"], ["user.email", "gittree@example.invalid"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"], ["core.filemode", "true"]]) await runGit(path, ["config", key, value]);
    await work(path);
  } finally { await rm(path, { recursive: true, force: true }); }
}

async function commit(repository: string, files: Record<string, string | Buffer>) {
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(join(repository, path, ".."), { recursive: true });
    await writeFile(join(repository, path), contents);
  }
  await runGit(repository, ["add", "--all"], { write: true });
  await runGit(repository, ["commit", "--quiet", "-m", "seed"], { write: true });
}

async function index(repository: string, path: string): Promise<Buffer> {
  return (await runGit(repository, ["show", `:0:${path}`])).stdout;
}

function ids(view: DiffSnapshot, ...values: string[]): string[] {
  return view.hunks.flatMap((hunk) => hunk.lines).filter((line) => line.type !== "context" && values.includes(line.text)).map((line) => line.id);
}

function selection(view: DiffSnapshot) { return { hunkIds: view.hunks.map((hunk) => hunk.id) }; }
function failure(code: string) {
  return (error: unknown) => { assert.ok(error && typeof error === "object" && "code" in error); assert.equal(error.code, code); return true; };
}

const lines = (amount = 24) => Array.from({ length: amount }, (_, number) => `line ${number + 1}\n`).join("");

test("complete display includes unchanged gaps and both file ends without expanding actionable hunks", async () => temporary(async repository => {
  const base = lines(80);
  const working = base.replace("line 10\n", "new 10\n").replace("line 65\n", "new 65\n");
  await commit(repository, { "complete.txt": base });
  await writeFile(join(repository, "complete.txt"), working);
  const view = diffSchema.parse(await readDiff(repository, "complete.txt", "worktree"));
  assert.equal(view.baseText, base);
  assert.equal(view.hunks.length, 2);
  assert.ok(!view.hunks.flatMap(hunk => hunk.lines).some(line => line.text === "line 40"));
  const rows = fullDiffRows(view), documents = diffDocuments(rows);
  assert.equal(documents.old + "\n", base);
  assert.equal(documents.next + "\n", working);
  const displayed = rows.flatMap(row => row.kind === "line" ? [row.line.text] : []);
  for (const text of ["line 1", "line 40", "line 80"]) assert.ok(displayed.includes(text));
  assert.ok(!changedRows(rows).some(row => row.kind === "line" && row.line.text === "line 40"));
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
  await applyDiffSelection(repository, "complete.txt", "worktree", view.fingerprint, { hunkIds: [view.hunks[0].id] }, "stage");
  assert.equal((await index(repository, "complete.txt")).toString(), base.replace("line 10\n", "new 10\n"));
  assert.equal(await readFile(join(repository, "complete.txt"), "utf8"), working);
}));

test("complete display preserves reviewed BOM, CRLF and absent final newline for additions and deletions", async () => temporary(async repository => {
  const base = "\ufefffirst\r\nunchanged\r\nlast";
  await commit(repository, { "endings.txt": base });
  await writeFile(join(repository, "endings.txt"), base.replace("unchanged", "changed"));
  const view = diffSchema.parse(await readDiff(repository, "endings.txt", "worktree"));
  const rows = fullDiffRows(view);
  const reconstruct = (side: "old" | "next") => rows.flatMap(row => row.kind === "line" && row.line.type !== (side === "old" ? "add" : "delete") ? [row.line.text + (row.line.ending === "crlf" ? "\r\n" : row.line.ending === "lf" ? "\n" : "")] : []).join("");
  assert.equal(reconstruct("old"), base);
  assert.equal(reconstruct("next"), base.replace("unchanged", "changed"));
  await rm(join(repository, "endings.txt"));
  const deleted = fullDiffRows(diffSchema.parse(await readDiff(repository, "endings.txt", "worktree")));
  assert.ok(deleted.every(row => row.kind === "hunk" || row.line.type === "delete"));
  await writeFile(join(repository, "new.txt"), "new\nfile");
  const added = fullDiffRows(diffSchema.parse(await readDiff(repository, "new.txt", "worktree")));
  assert.ok(added.every(row => row.kind === "hunk" || row.line.type === "add"));
}));

test("separates HEAD-to-index and index-to-worktree for MM, selectively unstages and discards while preserving staged content", async () => temporary(async (repository) => {
  const base = lines();
  const staged = base.replace("line 2\n", "staged 2\n");
  const working = staged.replace("line 20\n", "working 20\n");
  await commit(repository, { "file.txt": base });
  await writeFile(join(repository, "file.txt"), staged);
  await runGit(repository, ["add", "--", "file.txt"], { write: true });
  await writeFile(join(repository, "file.txt"), working);
  const initialIndex = await readDiff(repository, "file.txt", "index");
  const initialWorktree = await readDiff(repository, "file.txt", "worktree");
  assert.equal(initialIndex.kind, "text");
  assert.ok(ids(initialIndex, "staged 2").length);
  assert.equal(ids(initialIndex, "working 20").length, 0);
  assert.ok(ids(initialWorktree, "working 20").length);
  assert.equal(ids(initialWorktree, "staged 2").length, 0);
  assert.notEqual(initialIndex.fingerprint, initialWorktree.fingerprint);
  await applyDiffSelection(repository, "file.txt", "worktree", initialWorktree.fingerprint, selection(initialWorktree), "stage");
  assert.equal((await index(repository, "file.txt")).toString(), working);
  const both = await readDiff(repository, "file.txt", "index");
  assert.equal(both.hunks.length, 2);
  await applyDiffSelection(repository, "file.txt", "index", both.fingerprint, { lineIds: ids(both, "line 20", "working 20") }, "unstage");
  assert.equal((await index(repository, "file.txt")).toString(), staged);
  assert.equal(await readFile(join(repository, "file.txt"), "utf8"), working);
  const unstaged = await readDiff(repository, "file.txt", "worktree");
  await applyDiffSelection(repository, "file.txt", "worktree", unstaged.fingerprint, selection(unstaged), "discard");
  assert.equal(await readFile(join(repository, "file.txt"), "utf8"), staged);
  assert.equal((await index(repository, "file.txt")).toString(), staged);
}));

test("selects changed lines within a single hunk and rejects context, unknown IDs, empty selections and wrong groups", async () => temporary(async (repository) => {
  const base = lines(8);
  const working = base.replace("line 2\n", "new 2\n").replace("line 4\n", "new 4\n");
  await commit(repository, { "file.txt": base });
  await writeFile(join(repository, "file.txt"), working);
  const view = await readDiff(repository, "file.txt", "worktree");
  assert.equal(view.hunks.length, 1);
  const context = view.hunks[0]!.lines.find((line) => line.type === "context")!;
  for (const choice of [{ lineIds: [context.id] }, { lineIds: ["missing"] }, { hunkIds: ["missing"] }, {}]) {
    await assert.rejects(applyDiffSelection(repository, "file.txt", "worktree", view.fingerprint, choice, "stage"), failure("INVALID_SELECTION"));
  }
  await assert.rejects(applyDiffSelection(repository, "file.txt", "index", view.fingerprint, selection(view), "stage"), failure("INVALID_SELECTION"));
  await applyDiffSelection(repository, "file.txt", "worktree", view.fingerprint, { lineIds: ids(view, "line 2", "new 2") }, "stage");
  assert.equal((await index(repository, "file.txt")).toString(), base.replace("line 2\n", "new 2\n"));
  const remaining = await readDiff(repository, "file.txt", "worktree");
  await applyDiffSelection(repository, "file.txt", "worktree", remaining.fingerprint, { lineIds: ids(remaining, "line 4", "new 4") }, "discard");
  assert.equal(await readFile(join(repository, "file.txt"), "utf8"), base.replace("line 2\n", "new 2\n"));
}));

test("rejects stale content even when byte count and timestamps are restored, and rejects changed HEAD/config/attributes", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": "before\n" });
  const path = join(repository, "file.txt");
  await writeFile(path, "change\n");
  const view = await readDiff(repository, "file.txt", "worktree");
  const before = await stat(path);
  await writeFile(path, "other!\n");
  await utimes(path, before.atime, before.mtime);
  await assert.rejects(applyDiffSelection(repository, "file.txt", "worktree", view.fingerprint, selection(view), "stage"), failure("STALE_PREVIEW"));
  await writeFile(path, "change\n");
  let current = await readDiff(repository, "file.txt", "worktree");
  await runGit(repository, ["config", "core.filemode", "false"]);
  await assert.rejects(applyDiffSelection(repository, "file.txt", "worktree", current.fingerprint, selection(current), "stage"), failure("STALE_PREVIEW"));
  current = await readDiff(repository, "file.txt", "worktree");
  await writeFile(join(repository, ".gitattributes"), "*.txt text\n");
  await assert.rejects(applyDiffSelection(repository, "file.txt", "worktree", current.fingerprint, selection(current), "stage"), failure("STALE_PREVIEW"));
  current = await readDiff(repository, "file.txt", "worktree");
  await runGit(repository, ["commit", "--allow-empty", "--quiet", "-m", "new HEAD"], { write: true });
  await assert.rejects(applyDiffSelection(repository, "file.txt", "worktree", current.fingerprint, selection(current), "stage"), failure("STALE_PREVIEW"));
  assert.equal((await index(repository, "file.txt")).toString(), "before\n");
}));

test("supports partial new files in an unborn repository and deletes an untracked file only when all its additions are discarded", async () => temporary(async (repository) => {
  await writeFile(join(repository, "new.txt"), "one\ntwo\nthree\n");
  const view = await readDiff(repository, "new.txt", "worktree");
  assert.equal(view.oldExists, false);
  await applyDiffSelection(repository, "new.txt", "worktree", view.fingerprint, { lineIds: ids(view, "two") }, "stage");
  assert.equal((await index(repository, "new.txt")).toString(), "two\n");
  const staged = await readDiff(repository, "new.txt", "index");
  await applyDiffSelection(repository, "new.txt", "index", staged.fingerprint, selection(staged), "unstage");
  assert.equal((await runGit(repository, ["ls-files", "-z"])).stdout.length, 0);
  const untracked = await readDiff(repository, "new.txt", "worktree");
  await applyDiffSelection(repository, "new.txt", "worktree", untracked.fingerprint, { lineIds: ids(untracked, "two") }, "discard");
  assert.equal(await readFile(join(repository, "new.txt"), "utf8"), "one\nthree\n");
  const remaining = await readDiff(repository, "new.txt", "worktree");
  await applyDiffSelection(repository, "new.txt", "worktree", remaining.fingerprint, selection(remaining), "discard");
  await assert.rejects(readFile(join(repository, "new.txt")), { code: "ENOENT" });
}));

test("partially stages, unstages and restores deleted lines and removes a fully selected deleted index entry", async () => temporary(async (repository) => {
  await commit(repository, { "folder/file.txt": "one\ntwo\nthree\n" });
  await rm(join(repository, "folder"), { recursive: true });
  const missing = await readDiff(repository, "folder/file.txt", "worktree");
  await applyDiffSelection(repository, "folder/file.txt", "worktree", missing.fingerprint, { lineIds: ids(missing, "two") }, "stage");
  assert.equal((await index(repository, "folder/file.txt")).toString(), "one\nthree\n");
  const staged = await readDiff(repository, "folder/file.txt", "index");
  await applyDiffSelection(repository, "folder/file.txt", "index", staged.fingerprint, selection(staged), "unstage");
  assert.equal((await index(repository, "folder/file.txt")).toString(), "one\ntwo\nthree\n");
  const deleted = await readDiff(repository, "folder/file.txt", "worktree");
  await applyDiffSelection(repository, "folder/file.txt", "worktree", deleted.fingerprint, { lineIds: ids(deleted, "two") }, "discard");
  assert.equal(await readFile(join(repository, "folder/file.txt"), "utf8"), "two\n");
  assert.equal((await index(repository, "folder/file.txt")).toString(), "one\ntwo\nthree\n");
  await rm(join(repository, "folder/file.txt"));
  const final = await readDiff(repository, "folder/file.txt", "worktree");
  await applyDiffSelection(repository, "folder/file.txt", "worktree", final.fingerprint, selection(final), "stage");
  assert.equal((await runGit(repository, ["ls-files", "-z"])).stdout.length, 0);
}));

test("partial unstage of a renamed file retains the destination and source deletion", async () => temporary(async (repository) => {
  const base = lines();
  const current = base.replace("line 2\n", "renamed 2\n").replace("line 20\n", "renamed 20\n");
  await commit(repository, { "old name.txt": base });
  await runGit(repository, ["mv", "--", "old name.txt", "new name.txt"], { write: true });
  await writeFile(join(repository, "new name.txt"), current);
  await runGit(repository, ["add", "--", "new name.txt"], { write: true });
  const view = await readDiff(repository, "new name.txt", "index");
  assert.equal(view.originalPath, "old name.txt");
  assert.equal(view.hunks.length, 2);
  await applyDiffSelection(repository, "new name.txt", "index", view.fingerprint, { lineIds: ids(view, "line 2", "renamed 2") }, "unstage");
  assert.equal((await runGit(repository, ["ls-files", "-z"])).stdout.toString(), "new name.txt\0");
  assert.equal((await index(repository, "new name.txt")).toString(), base.replace("line 20\n", "renamed 20\n"));
  assert.equal(await readFile(join(repository, "new name.txt"), "utf8"), current);
  await assert.rejects(readFile(join(repository, "old name.txt")), { code: "ENOENT" });
  const remaining = await readDiff(repository, "new name.txt", "index");
  await applyDiffSelection(repository, "new name.txt", "index", remaining.fingerprint, selection(remaining), "unstage");
  assert.equal((await index(repository, "new name.txt")).toString(), base);
  assert.equal((await runGit(repository, ["diff", "--cached", "--name-status", "-M"])).stdout.toString(), "R100\told name.txt\tnew name.txt\n");
}));

test("reports binary, large and symbolic-link limits without exposing partial mutations", async () => temporary(async (repository) => {
  await commit(repository, { "binary.bin": Buffer.from([0, 1, 2]), "large.txt": "a".repeat(256) });
  await writeFile(join(repository, "binary.bin"), Buffer.from([0, 3, 4]));
  await writeFile(join(repository, "large.txt"), "b".repeat(256));
  const binary = await readDiff(repository, "binary.bin", "worktree");
  assert.equal(binary.kind, "binary");
  assert.deepEqual(binary.hunks, []);
  await assert.rejects(applyDiffSelection(repository, "binary.bin", "worktree", binary.fingerprint, { hunkIds: ["h0"] }, "stage"), failure("UNSUPPORTED_DIFF"));
  const large = await readDiff(repository, "large.txt", "worktree", { maxBytes: 64 });
  assert.equal(large.kind, "large");
  assert.equal(large.oldBytes, 256);
  assert.equal(large.newBytes, 256);
  assert.match(large.reason!, /File-level/);
  await symlink("binary.bin", join(repository, "link"));
  const link = await readDiff(repository, "link", "worktree");
  assert.equal(link.kind, "unsupported");
  assert.equal((await index(repository, "binary.bin")).includes(1), true);
}));

test("preserves UTF-8 names, BOM, CRLF and a final carriage return without newline", async () => temporary(async (repository) => {
  const path = "目录/$(literal); [file]*\nname.txt";
  const base = "\uFEFFone\r\ntwo\r\nlast\r";
  const changed = "\uFEFFone\r\nTWO\r\nLAST\r";
  await commit(repository, { [path]: base });
  await writeFile(join(repository, path), changed);
  const view = await readDiff(repository, path, "worktree");
  assert.equal(view.kind, "text");
  assert.ok(view.hunks.flatMap((hunk) => hunk.lines).some((line) => line.type === "add" && line.ending === "none" && line.text === "LAST\r"));
  await applyDiffSelection(repository, path, "worktree", view.fingerprint, selection(view), "stage");
  assert.deepEqual(await index(repository, path), Buffer.from(changed));
  const staged = await readDiff(repository, path, "index");
  await applyDiffSelection(repository, path, "index", staged.fingerprint, selection(staged), "unstage");
  assert.deepEqual(await index(repository, path), Buffer.from(base));
  assert.deepEqual(await readFile(join(repository, path)), Buffer.from(changed));
}));

test("handles empty tracked files and requires a complete final-line replacement when no newline separates retained lines", async () => temporary(async (repository) => {
  await commit(repository, { "empty.txt": "", "eof.txt": "before" });
  await writeFile(join(repository, "empty.txt"), "added\n");
  const empty = await readDiff(repository, "empty.txt", "worktree");
  assert.equal(empty.kind, "text");
  await applyDiffSelection(repository, "empty.txt", "worktree", empty.fingerprint, selection(empty), "stage");
  assert.equal((await index(repository, "empty.txt")).toString(), "added\n");
  await writeFile(join(repository, "eof.txt"), "after");
  const eof = await readDiff(repository, "eof.txt", "worktree");
  await assert.rejects(applyDiffSelection(repository, "eof.txt", "worktree", eof.fingerprint, { lineIds: ids(eof, "after") }, "stage"), failure("INVALID_SELECTION"));
  assert.equal((await index(repository, "eof.txt")).toString(), "before");
  await applyDiffSelection(repository, "eof.txt", "worktree", eof.fingerprint, selection(eof), "stage");
  assert.equal((await index(repository, "eof.txt")).toString(), "after");
}));

test("uses Git EOL normalization for selective staging and smudges back to CRLF on discard", async () => temporary(async (repository) => {
  const base = "one\r\ntwo\r\nthree\r\nfour\r\n";
  await commit(repository, { ".gitattributes": "*.txt text eol=crlf\n", "file.txt": base });
  await writeFile(join(repository, "file.txt"), base.replace("two", "TWO").replace("four", "FOUR"));
  const view = await readDiff(repository, "file.txt", "worktree");
  assert.equal(view.kind, "text");
  await applyDiffSelection(repository, "file.txt", "worktree", view.fingerprint, { lineIds: ids(view, "two", "TWO") }, "stage");
  assert.equal((await index(repository, "file.txt")).toString(), "one\nTWO\nthree\nfour\n");
  const remaining = await readDiff(repository, "file.txt", "worktree");
  await applyDiffSelection(repository, "file.txt", "worktree", remaining.fingerprint, selection(remaining), "discard");
  assert.equal(await readFile(join(repository, "file.txt"), "utf8"), base.replace("two", "TWO"));
  assert.equal((await index(repository, "file.txt")).toString(), "one\nTWO\nthree\nfour\n");
}));

test("does not apply a non-idempotent clean filter twice and honors smudge on selective discard", async () => temporary(async (repository) => {
  const filter = join(repository, "filter.cjs");
  const originalFilter = "const fs=require('node:fs'); const value=fs.readFileSync(0,'utf8'); process.stdout.write(process.argv[2]==='clean'?'CLEAN:'+value:value.replace(/^CLEAN:/,''));\n";
  await writeFile(filter, originalFilter);
  const command = `"${process.execPath}" "${filter}"`;
  await runGit(repository, ["config", "filter.test.clean", `${command} clean`]);
  await runGit(repository, ["config", "filter.test.smudge", `${command} smudge`]);
  await runGit(repository, ["config", "filter.test.required", "true"]);
  await commit(repository, { ".gitattributes": "*.txt filter=test\n", "file.txt": "one\ntwo\n" });
  assert.equal((await index(repository, "file.txt")).toString(), "CLEAN:one\ntwo\n");
  await writeFile(join(repository, "file.txt"), "ONE\ntwo\n");
  const view = await readDiff(repository, "file.txt", "worktree");
  await applyDiffSelection(repository, "file.txt", "worktree", view.fingerprint, selection(view), "stage");
  assert.equal((await index(repository, "file.txt")).toString(), "CLEAN:ONE\ntwo\n");
  await writeFile(join(repository, "file.txt"), "ONE\nTWO\n");
  const remaining = await readDiff(repository, "file.txt", "worktree");
  await writeFile(filter, originalFilter.replace("'CLEAN:'+value", "'OTHER:'+value"));
  await assert.rejects(applyDiffSelection(repository, "file.txt", "worktree", remaining.fingerprint, selection(remaining), "discard"), failure("STALE_PREVIEW"));
  await writeFile(filter, originalFilter);
  await applyDiffSelection(repository, "file.txt", "worktree", remaining.fingerprint, selection(remaining), "discard");
  assert.equal(await readFile(join(repository, "file.txt"), "utf8"), "ONE\ntwo\n");
  assert.equal((await index(repository, "file.txt")).toString(), "CLEAN:ONE\ntwo\n");
  await writeFile(join(repository, "new.txt"), "alpha\nbeta\n");
  const untracked = await readDiff(repository, "new.txt", "worktree");
  await applyDiffSelection(repository, "new.txt", "worktree", untracked.fingerprint, { lineIds: ids(untracked, "beta") }, "stage");
  assert.equal((await index(repository, "new.txt")).toString(), "CLEAN:beta\n");
}));

test("honors binary attributes and diff drivers in both diff groups", async () => temporary(async (repository) => {
  await commit(repository, { ".gitattributes": "plain.txt -diff\ndriver.txt diff=custom\n", "plain.txt": "old\n", "driver.txt": "old\n" });
  await runGit(repository, ["config", "diff.custom.binary", "true"]);
  for (const path of ["plain.txt", "driver.txt"]) {
    await writeFile(join(repository, path), "staged\n");
    await runGit(repository, ["add", "--", path], { write: true });
    await writeFile(join(repository, path), "working\n");
    for (const group of ["index", "worktree"] as const) {
      const view = await readDiff(repository, path, group);
      assert.equal(view.kind, "binary");
      assert.deepEqual(view.hunks, []);
      assert.match(view.reason!, /File-level|file-level/);
    }
  }
}));

test("serializes competing selections and preserves the winning result when the other snapshot expires", async () => temporary(async (repository) => {
  await commit(repository, { "file.txt": lines(8) });
  const worktree = lines(8).replace("line 2", "new 2").replace("line 4", "new 4");
  await writeFile(join(repository, "file.txt"), worktree);
  const view = await readDiff(repository, "file.txt", "worktree");
  const results = await Promise.allSettled([
    applyDiffSelection(repository, "file.txt", "worktree", view.fingerprint, { lineIds: ids(view, "line 2", "new 2") }, "stage"),
    applyDiffSelection(repository, "file.txt", "worktree", view.fingerprint, { lineIds: ids(view, "line 4", "new 4") }, "stage"),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = results.find((result) => result.status === "rejected");
  assert.ok(rejected);
  assert.equal(rejected.reason.code, "STALE_PREVIEW");
  // Canonical path/index discovery is asynchronous: the first call in the array is
  // not guaranteed to enter the write queue first. Only the actual winner may apply.
  const expected = [lines(8).replace("line 2", "new 2"), lines(8).replace("line 4", "new 4")];
  assert.equal((await index(repository, "file.txt")).toString(), expected[results.findIndex(result => result.status === "fulfilled")]);
  assert.equal(await readFile(join(repository, "file.txt"), "utf8"), worktree);
}));

test("refuses metadata, nested repository and ancestor-symlink paths; preserves mode-only changes", async () => temporary(async (repository) => {
  await commit(repository, { "executable.txt": "one\n", "file.txt": "old\n" });
  await chmod(join(repository, "executable.txt"), 0o755);
  const mode = await readDiff(repository, "executable.txt", "worktree");
  assert.equal(mode.kind, "text");
  assert.deepEqual(mode.hunks, []);
  await writeFile(join(repository, "executable.txt"), "changed text\n");
  const textAndMode = await readDiff(repository, "executable.txt", "worktree");
  await applyDiffSelection(repository, "executable.txt", "worktree", textAndMode.fingerprint, selection(textAndMode), "stage");
  assert.match((await runGit(repository, ["ls-files", "--stage", "--", "executable.txt"])).stdout.toString(), /^100644 /);
  assert.ok((await stat(join(repository, "executable.txt"))).mode & 0o111);
  await mkdir(join(repository, "nested"));
  await runGit(join(repository, "nested"), ["init", "--quiet"]);
  await writeFile(join(repository, "nested/file.txt"), "private nested data\n");
  await symlink("nested", join(repository, "alias"), "dir");
  for (const path of [".git/config", "../outside", "nested/file.txt", "alias/file.txt"]) {
    await assert.rejects(readDiff(repository, path, "worktree"), failure("INVALID_SCOPE"));
  }
  await writeFile(join(repository, "file.txt"), "new\n");
  const view = await readDiff(repository, "file.txt", "worktree");
  const controller = new AbortController(); controller.abort();
  await assert.rejects(applyDiffSelection(repository, "file.txt", "worktree", view.fingerprint, selection(view), "stage", { signal: controller.signal }), failure("ABORTED"));
  assert.equal((await index(repository, "file.txt")).toString(), "old\n");
}));

test("labels actual unmerged index stages as conflict and refuses selective writes", async () => temporary(async (repository) => {
  await commit(repository, { "conflict.txt": "base\n" });
  const branch = (await runGit(repository, ["symbolic-ref", "--short", "HEAD"])).stdout.toString().trim();
  await runGit(repository, ["checkout", "--quiet", "-b", "side"], { write: true });
  await writeFile(join(repository, "conflict.txt"), "side\n");
  await runGit(repository, ["commit", "--quiet", "-a", "-m", "side"], { write: true });
  await runGit(repository, ["checkout", "--quiet", branch], { write: true });
  await writeFile(join(repository, "conflict.txt"), "main\n");
  await runGit(repository, ["commit", "--quiet", "-a", "-m", "main"], { write: true });
  await runGit(repository, ["merge", "side"], { write: true, allowedExitCodes: [1] });
  const before = await readFile(join(repository, "conflict.txt"));
  for (const group of ["index", "worktree"] as const) {
    const view = await readDiff(repository, "conflict.txt", group);
    assert.equal(view.kind, "conflict");
    assert.deepEqual(view.hunks, []);
    await assert.rejects(applyDiffSelection(repository, "conflict.txt", group, view.fingerprint, { hunkIds: ["h0"] }, group === "index" ? "unstage" : "stage"), failure("UNSUPPORTED_DIFF"));
  }
  assert.deepEqual(await readFile(join(repository, "conflict.txt")), before);
}));

test("labels submodule pointers without trying to read their commits as parent-repository blobs", async () => temporary(async (repository) => {
  await commit(repository, { "seed": "one\n" });
  const source = join(repository, "source");
  await mkdir(source);
  await runGit(source, ["init", "--quiet"]);
  await runGit(source, ["-c", "user.name=GitTree Test", "-c", "user.email=gittree@example.invalid", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "--quiet", "-m", "seed"], { write: true });
  await runGit(repository, ["-c", "protocol.file.allow=always", "submodule", "add", "--quiet", source, "dependency"], { write: true });
  for (const group of ["index", "worktree"] as const) {
    const view = await readDiff(repository, "dependency", group);
    assert.equal(view.kind, "unsupported");
    assert.match(view.reason!, /submodule/);
    assert.deepEqual(view.hunks, []);
  }
}));
