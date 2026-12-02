import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { GitError, GitProcess, redactGitDiagnostic, runGit, withRepositoryWrite } from "../server/git-process.ts";

async function temporary<T>(work: (directory: string) => Promise<T>): Promise<T> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "paseo-gittree-process-")));
  try { return await work(directory); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

async function repository(directory: string) {
  await runGit(directory, ["init", "--quiet"]);
  await runGit(directory, ["config", "user.name", "GitTree Test"]);
  await runGit(directory, ["config", "user.email", "gittree@example.invalid"]);
  await runGit(directory, ["config", "commit.gpgsign", "false"]);
}

function isFailure(code: string, category?: string) {
  return (error: unknown) => {
    assert.ok(error instanceof GitError);
    assert.equal(error.code, code);
    if (category) assert.equal(error.category, category);
    return true;
  };
}

const delay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

async function waitForFile(path: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { return await readFile(path, "utf8"); } catch { await delay(20); }
  }
  throw new Error("Fixture did not produce its evidence file");
}

test("requires an existing absolute directory and reports spawn/Git failures", async () => temporary(async (directory) => {
  await assert.rejects(runGit("relative", ["status"]), isFailure("INVALID_CWD", "cwd"));
  await assert.rejects(runGit(join(directory, "missing"), ["status"]), isFailure("INVALID_CWD", "cwd"));
  const file = join(directory, "file");
  await writeFile(file, "x");
  await assert.rejects(runGit(file, ["status"]), isFailure("INVALID_CWD", "cwd"));
  await assert.rejects(runGit(directory, ["status"]), (error: unknown) => {
    assert.ok(error instanceof GitError);
    assert.equal(error.code, "GIT_EXIT");
    assert.equal(error.category, "git");
    assert.ok(error.status && error.status > 0);
    assert.match(error.stderr, /not a git repository/);
    return true;
  });
  await assert.rejects(new GitProcess({ executable: join(directory, "missing-executable") }).run(directory, ["status"]), (error: unknown) => {
    assert.ok(error instanceof GitError);
    assert.equal(error.code, "SPAWN_FAILED");
    assert.equal(error.processCode, "ENOENT");
    return true;
  });
  await assert.rejects(runGit(directory, ["status\0"]), isFailure("INVALID_ARGUMENT", "argument"));
}));

test("canonicalizes cwd aliases and preserves significant path spaces", async () => temporary(async (directory) => {
  const repo = join(directory, "repository with trailing space ");
  const alias = join(directory, "alias");
  await mkdir(repo);
  await repository(repo);
  await symlink(repo, alias, "dir");
  const output = await runGit(alias, ["rev-parse", "--show-toplevel"]);
  assert.equal(output.stdout.toString(), `${repo}\n`);
  assert.equal(output.status, 0);
}));

test("runs special filenames as literal arguments without shell expansion", async () => temporary(async (directory) => {
  await repository(directory);
  const name = "$(touch SHELL_EXECUTED); [x]*.txt";
  await writeFile(join(directory, name), "literal\n");
  await writeFile(join(directory, "x-other.txt"), "should remain untracked\n");
  await runGit(directory, ["add", "--", name], { write: true });
  const staged = await runGit(directory, ["diff", "--cached", "--name-only", "-z"]);
  assert.equal(staged.stdout.toString(), `${name}\0`);
  await assert.rejects(readFile(join(directory, "SHELL_EXECUTED")), { code: "ENOENT" });
}));

test("accepts byte-exact stdin and returns Buffers", async () => temporary(async (directory) => {
  await repository(directory);
  const input = Buffer.from([0, 255, 128, 10, 13]);
  const fromInput = await runGit(directory, ["hash-object", "--stdin"], { input });
  await writeFile(join(directory, "bytes"), input);
  const fromFile = await runGit(directory, ["hash-object", "--", "bytes"]);
  assert.ok(Buffer.isBuffer(fromInput.stdout));
  assert.ok(Buffer.isBuffer(fromInput.stderr));
  assert.deepEqual(fromInput.stdout, fromFile.stdout);
}));

test("clears inherited repository redirection while retaining normal Git configuration", async () => temporary(async (directory) => {
  const intended = join(directory, "intended");
  const unrelated = join(directory, "unrelated");
  await mkdir(intended);
  await mkdir(unrelated);
  await repository(intended);
  await repository(unrelated);
  await runGit(intended, ["config", "credential.helper", "controlled-helper"]);
  const runner = new GitProcess({ env: {
    GIT_DIR: join(unrelated, ".git"),
    GIT_WORK_TREE: unrelated,
    GIT_INDEX_FILE: join(unrelated, ".git", "index"),
    GIT_COMMON_DIR: join(unrelated, ".git"),
  } });
  assert.equal((await runner.run(intended, ["rev-parse", "--show-toplevel"])).stdout.toString(), `${intended}\n`);
  assert.equal((await runner.run(intended, ["config", "--get", "credential.helper"])).stdout.toString(), "controlled-helper\n");
}));

test("never removes an existing Git index lock", async () => temporary(async (directory) => {
  await repository(directory);
  await writeFile(join(directory, "file"), "one\n");
  const lock = join(directory, ".git", "index.lock");
  await writeFile(lock, "external operation\n");
  await assert.rejects(runGit(directory, ["add", "--", "file"], { write: true }), isFailure("GIT_EXIT", "lock"));
  assert.equal(await readFile(lock, "utf8"), "external operation\n");
}));

test("runs real hooks, serializes index writes across instances, and releases failed writes", async () => temporary(async (directory) => {
  const repo = join(directory, "repo");
  const alias = join(directory, "alias");
  await mkdir(repo);
  await repository(repo);
  await symlink(repo, alias, "dir");
  const log = join(directory, "hook.log");
  const hook = join(repo, ".git", "hooks", "commit-msg");
  await writeFile(hook, `#!${process.execPath}\nconst fs = require("node:fs");\nconst message = fs.readFileSync(process.argv[2], "utf8").trim();\nfs.appendFileSync(${JSON.stringify(log)}, "start " + message + "\\n");\nsetTimeout(() => { fs.appendFileSync(${JSON.stringify(log)}, "end " + message + "\\n"); process.exit(message === "fail" ? 1 : 0); }, 150);\n`);
  await chmod(hook, 0o755);
  const first = new GitProcess().run(repo, ["commit", "--allow-empty", "--message", "fail"], { write: true });
  // Wait for the first hook so this test does not depend on preflight scheduling.
  await waitForFile(log);
  const second = new GitProcess().run(alias, ["commit", "--allow-empty", "--message", "succeed"], { write: true });
  const results = await Promise.allSettled([first, second]);
  assert.equal(results[0].status, "rejected");
  assert.equal(results[1].status, "fulfilled");
  assert.equal(await readFile(log, "utf8"), "start fail\nend fail\nstart succeed\nend succeed\n");
  assert.equal((await runGit(repo, ["log", "-1", "--format=%s"])).stdout.toString(), "succeed\n");
}));

test("a cancelled queued writer cannot let later writers bypass the active operation", async () => temporary(async (directory) => {
  await repository(directory);
  const log = join(directory, "hook.log");
  const hook = join(directory, ".git", "hooks", "commit-msg");
  await writeFile(hook, `#!${process.execPath}\nconst fs = require("node:fs"); const m=fs.readFileSync(process.argv[2],"utf8").trim(); fs.appendFileSync(${JSON.stringify(log)},"start "+m+"\\n"); setTimeout(()=>{fs.appendFileSync(${JSON.stringify(log)},"end "+m+"\\n");},250);\n`);
  await chmod(hook, 0o755);
  const runner = new GitProcess();
  const first = runner.run(directory, ["commit", "--allow-empty", "-m", "first"], { write: true });
  await waitForFile(log);
  const controller = new AbortController();
  const middle = runner.run(directory, ["commit", "--allow-empty", "-m", "cancelled"], { write: true, signal: controller.signal });
  const cancelled = assert.rejects(middle, isFailure("ABORTED", "cancelled"));
  await delay(40);
  controller.abort();
  await cancelled;
  const last = runner.run(directory, ["commit", "--allow-empty", "-m", "last"], { write: true });
  await Promise.all([first, last]);
  assert.equal(await readFile(log, "utf8"), "start first\nend first\nstart last\nend last\n");
}));

test("timeout terminates its own process group, including descendants", async () => temporary(async (directory) => {
  const childPid = join(directory, "child.pid");
  const runner = new GitProcess({ executable: process.execPath, timeoutMs: 250, killGraceMs: 50 });
  const script = `const {spawn}=require('node:child_process'); const fs=require('node:fs'); const child=spawn(process.execPath,['-e','process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(childPid)},String(child.pid));process.on('SIGTERM',()=>{});setInterval(()=>{},1000);`;
  await assert.rejects(runner.run(directory, ["-e", script]), isFailure("TIMEOUT", "timeout"));
  const pid = Number(await readFile(childPid, "utf8"));
  if (process.platform !== "win32") {
    for (let attempt = 0; attempt < 50; attempt++) {
      try { process.kill(pid, 0); } catch { return; }
      await delay(20);
    }
    assert.fail("Descendant survived process-group cancellation");
  }
}));

test("AbortSignal cancels running work and pre-aborted calls never spawn", async () => temporary(async (directory) => {
  const runner = new GitProcess({ executable: process.execPath, killGraceMs: 20 });
  const controller = new AbortController();
  const pending = runner.run(directory, ["-e", "setInterval(()=>{},1000)"], { signal: controller.signal });
  setTimeout(() => controller.abort(), 80);
  await assert.rejects(pending, isFailure("ABORTED", "cancelled"));
  const file = join(directory, "must-not-exist");
  await assert.rejects(runner.run(directory, ["-e", `require('node:fs').writeFileSync(${JSON.stringify(file)},'bad')`], { signal: controller.signal }), isFailure("ABORTED"));
  await assert.rejects(readFile(file), { code: "ENOENT" });
}));

test("caps combined output and reports an incomplete result", async () => temporary(async (directory) => {
  const runner = new GitProcess({ executable: process.execPath, maxOutputBytes: 1024, killGraceMs: 20 });
  await assert.rejects(runner.run(directory, ["-e", "process.stdout.write('x'.repeat(2048));setInterval(()=>{},1000)"]), isFailure("OUTPUT_LIMIT", "output-limit"));
  await assert.rejects(runner.run(directory, ["-e", "process.stderr.write('y'.repeat(2048));setInterval(()=>{},1000)"]), (error: unknown) => {
    assert.ok(error instanceof GitError);
    assert.equal(error.code, "OUTPUT_LIMIT");
    assert.ok(Buffer.byteLength(error.stderr) <= 1024);
    return true;
  });
}));

test("redacts URL credentials, authorization headers, token fields and sensitive environment values", async () => temporary(async (directory) => {
  const secret = "sensitive-environment-value";
  const diagnostic = `fatal: could not read Username for 'https://alice:private-password@example.invalid/repo?access_token=private-token': terminal prompts disabled\nAuthorization: Bearer header-secret\nproxy-authorization: Basic proxy-secret\npassword=field-secret\n${secret}`;
  const runner = new GitProcess({ executable: process.execPath, env: { TEST_ACCESS_TOKEN: secret } });
  await assert.rejects(runner.run(directory, ["-e", `process.stderr.write(${JSON.stringify(diagnostic)});process.exit(128)`]), (error: unknown) => {
    assert.ok(error instanceof GitError);
    assert.equal(error.category, "authentication");
    const visible = `${error.message}\n${JSON.stringify(error)}`;
    for (const forbidden of ["alice", "private-password", "private-token", "header-secret", "proxy-secret", "field-secret", secret]) assert.ok(!visible.includes(forbidden), forbidden);
    assert.match(error.message, /daemon host/);
    assert.match(error.stderr, /REDACTED/);
    return true;
  });
  const success = await runner.run(directory, ["-e", `process.stderr.write(${JSON.stringify(diagnostic)})`]);
  assert.ok(!success.stderr.toString().includes(secret));
  assert.ok(!redactGitDiagnostic("https://token@example.invalid/?token=abc").includes("abc"));
}));

test("rejects invalid limits before execution", async () => temporary(async (directory) => {
  assert.throws(() => new GitProcess({ timeoutMs: 0 }), isFailure("INVALID_ARGUMENT"));
  await assert.rejects(runGit(directory, ["--version"], { maxOutputBytes: -1 }), isFailure("INVALID_ARGUMENT"));
}));

test("a whole-operation write scope holds the index queue across validation, reads and multiple commands", async () => temporary(async (directory) => {
  await repository(directory);
  await writeFile(join(directory, "file"), "one\n");
  const events: string[] = [];
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => { entered = resolve; });
  const first = withRepositoryWrite(directory, async (git) => {
    events.push("validate");
    entered();
    await delay(80);
    await git(["add", "--", "file"]);
    assert.equal((await git(["show", ":file"])).stdout.toString(), "one\n");
    events.push("first-done");
    return 42;
  });
  await ready;
  const second = new GitProcess().withWrite(directory, async (git) => {
    events.push("second");
    await git(["commit", "--quiet", "--message", "Scoped commit"]);
  });
  assert.equal(await first, 42);
  await second;
  assert.deepEqual(events, ["validate", "first-done", "second"]);
  assert.equal((await runGit(directory, ["log", "-1", "--format=%s"])).stdout.toString(), "Scoped commit\n");
}));

test("whole-operation failures release the queue and scoped commands inherit cancellation", async () => temporary(async (directory) => {
  await repository(directory);
  const failure = new Error("controlled validation failure");
  await assert.rejects(withRepositoryWrite(directory, async () => { throw failure; }), (error: unknown) => error === failure);
  const controller = new AbortController();
  await withRepositoryWrite(directory, async (git) => {
    controller.abort();
    await assert.rejects(git(["status"]), isFailure("ABORTED"));
  }, { signal: controller.signal });
  await withRepositoryWrite(directory, async (git) => {
    await assert.rejects(git(["status\0"]), isFailure("INVALID_ARGUMENT"));
    assert.equal((await git(["status", "--porcelain"])).stdout.length, 0);
  });
}));

test("nonzero process success must be explicitly opted into", async () => temporary(async (directory) => {
  await writeFile(join(directory, "before"), "before\n");
  await writeFile(join(directory, "after"), "after\n");
  const args = ["diff", "--no-ext-diff", "--no-index", "--", "before", "after"];
  await assert.rejects(runGit(directory, args), isFailure("GIT_EXIT"));
  const result = await runGit(directory, args, { allowedExitCodes: [0, 1] });
  assert.equal(result.status, 1);
  assert.match(result.stdout.toString(), /-before\n\+after/);
  await assert.rejects(runGit(directory, args, { allowedExitCodes: [] }), isFailure("INVALID_ARGUMENT"));
}));

test("noninteractive defaults block inherited askpass GUIs while preserving SSH and helper configuration", async () => temporary(async (directory) => {
  const runner = new GitProcess({ executable: process.execPath, env: { GIT_ASKPASS: "/tmp/foreign-gui", SSH_ASKPASS: "/tmp/foreign-ssh-gui", SSH_ASKPASS_REQUIRE: "force", SSH_AUTH_SOCK: "/tmp/fixture-agent", GIT_SSH_COMMAND: "fixture-ssh -o BatchMode=yes", GIT_DIR: "/tmp/redirect" } });
  const result = await runner.run(directory, ["-e", "const e=process.env;process.stdout.write(JSON.stringify({git:e.GIT_ASKPASS,ssh:e.SSH_ASKPASS,require:e.SSH_ASKPASS_REQUIRE,agent:e.SSH_AUTH_SOCK,command:e.GIT_SSH_COMMAND,gitdir:e.GIT_DIR}))"]);
  assert.deepEqual(JSON.parse(result.stdout.toString()), { git: "", ssh: "", require: "never", agent: "/tmp/fixture-agent", command: "fixture-ssh -o BatchMode=yes" });
  assert.throws(() => new GitProcess({ interactiveAskpass: true }), isFailure("INVALID_ARGUMENT"));
}));

test("editor adaptations are explicit per-command and never replace inherited defaults globally", async () => temporary(async (directory) => {
  const runner = new GitProcess({ executable: process.execPath, env: { GIT_EDITOR: "inherited-editor", GIT_SEQUENCE_EDITOR: "inherited-sequence" } });
  const args = ["-e", "process.stdout.write(JSON.stringify([process.env.GIT_EDITOR,process.env.GIT_SEQUENCE_EDITOR]))"];
  assert.deepEqual(JSON.parse((await runner.run(directory, args)).stdout.toString()), ["inherited-editor", "inherited-sequence"]);
  assert.deepEqual(JSON.parse((await runner.run(directory, args, { editor: "accept-git-message", blockSequenceEditor: true })).stdout.toString()), ["true", "false"]);
  assert.deepEqual(JSON.parse((await runner.run(directory, args)).stdout.toString()), ["inherited-editor", "inherited-sequence"]);
}));

test("revoking a bridge keeps dynamic answer redaction until an active child finishes", async () => temporary(async (directory) => {
  const secret = "dynamic-fixture-secret-3926";
  const runner = new GitProcess({ executable: process.execPath, interactiveAskpass: true, env: { GIT_ASKPASS: "/tmp/fixture-askpass", SSH_ASKPASS: "/tmp/fixture-ssh-askpass", GITTREE_ASKPASS_CAP: "private-operation-capability", GITTREE_ASKPASS_SOCKET: "/tmp/fixture-socket", GIT_TRACE_REDACT: "0" } });
  runner.addSecret(secret);
  const pending = runner.run(directory, ["-e", "const value=require('node:fs').readFileSync(0,'utf8');setTimeout(()=>{process.stderr.write(value);process.exit(1)},80)"], { input: secret });
  await delay(20);
  runner.disableAskpass();
  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof GitError);
    assert.ok(!error.message.includes(secret));
    assert.match(error.stderr, /REDACTED/);
    return true;
  });
  const result = await runner.run(directory, ["-e", "process.stdout.write(JSON.stringify({git:process.env.GIT_ASKPASS,ssh:process.env.SSH_ASKPASS,require:process.env.SSH_ASKPASS_REQUIRE,cap:process.env.GITTREE_ASKPASS_CAP,socket:process.env.GITTREE_ASKPASS_SOCKET,traceRedact:process.env.GIT_TRACE_REDACT}))"]);
  assert.deepEqual(JSON.parse(result.stdout.toString()), { git: "", ssh: "", require: "never", traceRedact: "1" });
}));

test("an operation deadline is reported as a timeout rather than a user cancellation", async () => temporary(async (directory) => {
  const runner = new GitProcess({ executable: process.execPath, killGraceMs: 20 });
  await assert.rejects(runner.run(directory, ["-e", "setInterval(()=>{},1000)"], { signal: AbortSignal.timeout(50) }), isFailure("TIMEOUT", "timeout"));
}));
