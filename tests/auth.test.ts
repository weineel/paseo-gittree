import assert from "node:assert/strict";
import { lstat, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer as createHttpsServer } from "node:https";
import type { ServerResponse, IncomingMessage } from "node:http";
import { createConnection, createServer as createTcpServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AuthBroker, type AuthSession } from "../server/auth.ts";
import { GitProcess, runGit } from "../server/git-process.ts";
import { JobService } from "../server/jobs.ts";
import { jobSnapshotSchema, type JobSnapshot, type JobTicket } from "../shared/jobs.ts";

const delay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
const username = "gittree-fixture-user";
const password = "gittree-fixture-password-7391";

async function until(condition: () => boolean, message: string, milliseconds = 5_000) {
  const deadline = Date.now() + milliseconds;
  while (!condition()) { assert.ok(Date.now() < deadline, message); await delay(10); }
}

async function fixture(work: (repository: string, jobs: JobService, broker: AuthBroker) => Promise<void>, options: ConstructorParameters<typeof AuthBroker>[1] = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "gittree-auth-test-")));
  const jobs = new JobService();
  const broker = new AuthBroker(jobs, options);
  try { await runGit(root, ["init", "--quiet"]); await work(root, jobs, broker); }
  finally { await broker.close(); jobs.close(); await rm(root, { recursive: true, force: true }); }
}

function credentialJob(repository: string, jobs: JobService, broker: AuthBroker) {
  let ticket!: JobTicket;
  let session: AuthSession | undefined;
  let output = "";
  ticket = jobs.start(async (signal) => {
    session = await broker.createAuthSession(ticket, signal);
    try {
      output = (await session.gitProcess.run(repository, ["-c", "credential.helper=", "credential", "fill"], { input: "protocol=https\nhost=example.invalid\n\n", signal: session.signal })).stdout.toString();
      return { type: "selection", applied: true };
    } finally { await session.close(); }
  });
  return { ticket, session: () => session, output: () => output };
}

function observe(jobs: JobService, ticket: JobTicket, respond?: (snapshot: JobSnapshot) => Promise<void>) {
  const events: JobSnapshot[] = [];
  const controller = new AbortController();
  const done = jobs.watch(ticket, async (snapshot) => { events.push(jobSnapshotSchema.parse(snapshot)); await respond?.(snapshot); }, controller.signal);
  return { events, controller, done };
}

function answer(broker: AuthBroker, ticket: JobTicket, snapshot: JobSnapshot) {
  if (snapshot.authPrompt) broker.respond(ticket, snapshot.authPrompt.id, snapshot.authPrompt.kind === "username" ? username : password);
}

test("real Git askpass helpers use a private socket, exact owner channel and no secret files", async () => fixture(async (repository, jobs, broker) => {
  const task = credentialJob(repository, jobs, broker);
  const seen: string[] = [];
  const watch = observe(jobs, task.ticket, async (snapshot) => {
    if (!snapshot.authPrompt) return;
    const session = task.session()!;
    assert.equal((await lstat(session.directory)).mode & 0o777, 0o700);
    assert.equal((await lstat(join(session.directory, "ipc.sock"))).mode & 0o777, 0o600);
    assert.equal((await lstat(join(session.directory, "helper.cjs"))).mode & 0o777, 0o600);
    assert.equal((await lstat(join(session.directory, "askpass"))).mode & 0o777, 0o700);
    seen.push(snapshot.authPrompt.kind);
    for (const name of await readdir(session.directory)) {
      if (name.endsWith(".sock")) continue;
      const text = await readFile(join(session.directory, name), "utf8");
      assert.ok(!text.includes(username));
      assert.ok(!text.includes(password));
    }
    answer(broker, task.ticket, snapshot);
  });
  await watch.done;
  const final = watch.events.at(-1)!;
  assert.equal(final.status, "succeeded", final.error);
  assert.deepEqual(seen, ["username", "password"]);
  assert.ok(task.output().includes(`username=${username}\n`));
  assert.ok(task.output().includes(`password=${password}\n`));
  assert.equal(final.authPrompt, null);
  assert.ok(!JSON.stringify(watch.events).includes(password));
  assert.ok(!JSON.stringify(watch.events).includes(username));
  await assert.rejects(lstat(task.session()!.directory), { code: "ENOENT" });
}));

test("two owner jobs cannot see or answer one another's authentication prompts", async () => fixture(async (repository, jobs, broker) => {
  const first = credentialJob(repository, jobs, broker);
  const second = credentialJob(repository, jobs, broker);
  const a = observe(jobs, first.ticket);
  const b = observe(jobs, second.ticket);
  try {
    await until(() => a.events.some(value => value.authPrompt) && b.events.some(value => value.authPrompt), "Both controlled prompts must arrive");
    const promptA = a.events.find(value => value.authPrompt)!.authPrompt!;
    const promptB = b.events.find(value => value.authPrompt)!.authPrompt!;
    assert.notEqual(promptA.id, promptB.id);
    assert.ok(!JSON.stringify(a.events).includes(promptB.id));
    assert.ok(!JSON.stringify(b.events).includes(promptA.id));
    assert.throws(() => broker.respond(second.ticket, promptA.id, "wrong-owner"), /another operation/);
    assert.throws(() => broker.respond({ ...first.ticket, key: "x".repeat(43) }, promptA.id, "wrong-capability"), /access is denied/);
    broker.respond(first.ticket, promptA.id, username);
    assert.throws(() => broker.respond(first.ticket, promptA.id, username), /expired|cancelled|another operation/);
    await until(() => a.events.some(value => value.authPrompt?.kind === "password"), "First owner's password prompt must arrive");
    broker.respond(first.ticket, a.events.find(value => value.authPrompt?.kind === "password")!.authPrompt!.id, password);
    broker.respond(second.ticket, promptB.id, username);
    await until(() => b.events.some(value => value.authPrompt?.kind === "password"), "Second owner's password prompt must arrive");
    broker.respond(second.ticket, b.events.find(value => value.authPrompt?.kind === "password")!.authPrompt!.id, password);
    await Promise.all([a.done, b.done]);
    assert.equal(jobs.get(first.ticket).status, "succeeded");
    assert.equal(jobs.get(second.ticket).status, "succeeded");
  } finally { a.controller.abort(); b.controller.abort(); await Promise.all([a.done, b.done]); }
}));

test("an operation may briefly wait for its initiating subscription to attach", async () => fixture(async (repository, jobs, broker) => {
  const task = credentialJob(repository, jobs, broker);
  await until(() => Boolean(task.session()), "Auth session must be created");
  await delay(40);
  const watch = observe(jobs, task.ticket, async (snapshot) => answer(broker, task.ticket, snapshot));
  await watch.done;
  assert.equal(jobs.get(task.ticket).status, "succeeded");
}, { attachTimeoutMs: 500 }));

test("no owner and expired prompts fail in bounded time without late responses", async () => {
  await fixture(async (repository, jobs, broker) => {
    const task = credentialJob(repository, jobs, broker);
    await until(() => jobs.get(task.ticket).status !== "running", "Unobserved authentication must finish", 2_000);
    const final = jobs.get(task.ticket);
    assert.equal(final.status, "failed");
    assert.match(final.error!, /initiating client|authentication|Username/);
    assert.equal(final.authPrompt, null);
    await assert.rejects(lstat(task.session()!.directory), { code: "ENOENT" });
  }, { attachTimeoutMs: 60, promptTimeoutMs: 100 });
  await fixture(async (repository, jobs, broker) => {
    const task = credentialJob(repository, jobs, broker);
    const watch = observe(jobs, task.ticket);
    await watch.done;
    assert.equal(jobs.get(task.ticket).status, "failed");
    const old = watch.events.find(value => value.authPrompt)!.authPrompt!;
    assert.throws(() => broker.respond(task.ticket, old.id, password), /expired|cancelled|another operation/);
    assert.equal(jobs.get(task.ticket).authPrompt, null);
  }, { promptTimeoutMs: 60 });
});

test("disconnect revokes a pending prompt and never transfers it to another owner", async () => fixture(async (repository, jobs, broker) => {
  const task = credentialJob(repository, jobs, broker);
  const watch = observe(jobs, task.ticket);
  await until(() => watch.events.some(value => value.authPrompt), "Prompt must be visible before disconnect");
  const prompt = watch.events.find(value => value.authPrompt)!.authPrompt!;
  watch.controller.abort();
  await watch.done;
  await until(() => jobs.get(task.ticket).status !== "running", "Disconnected askpass must stop");
  assert.equal(jobs.get(task.ticket).status, "failed");
  assert.equal(jobs.get(task.ticket).authPrompt, null);
  assert.throws(() => broker.respond(task.ticket, prompt.id, password), /expired|cancelled|another operation/);
  const replay = observe(jobs, task.ticket);
  await replay.done;
  assert.ok(replay.events.every(snapshot => snapshot.authPrompt === null));
  await assert.rejects(lstat(task.session()!.directory), { code: "ENOENT" });
}));

test("explicit prompt cancellation cancels the job and clears sockets, launchers and late answers", async () => fixture(async (repository, jobs, broker) => {
  const task = credentialJob(repository, jobs, broker);
  const watch = observe(jobs, task.ticket, async (snapshot) => { if (snapshot.authPrompt) broker.respond(task.ticket, snapshot.authPrompt.id, null); });
  await watch.done;
  const final = jobs.get(task.ticket);
  assert.equal(final.status, "cancelled");
  assert.equal(final.authPrompt, null);
  const old = watch.events.find(value => value.authPrompt)!.authPrompt!;
  assert.throws(() => broker.respond(task.ticket, old.id, password), /expired|cancelled|another operation/);
  await assert.rejects(lstat(task.session()!.directory), { code: "ENOENT" });
}));

test("answers remain redacted in Git and final job diagnostics after the bridge closes", async () => fixture(async (repository, jobs, broker) => {
  let ticket!: JobTicket;
  let gitDiagnostic = "";
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  ticket = jobs.start(async signal => {
    const session = await broker.createAuthSession(ticket, signal);
    try {
      await session.gitProcess.run(repository, ["-c", "credential.helper=", "credential", "fill"], { input: "protocol=https\nhost=example.invalid\n\n", signal: session.signal });
      const echo = "const value=require('node:fs').readFileSync(0);process.stderr.write(value);process.exit(1)";
      try { await session.gitProcess.run(repository, ["-c", `alias.echo-fixture-secret=!${quote(process.execPath)} -e ${quote(echo)}`, "echo-fixture-secret"], { input: password, signal: session.signal }); }
      catch (error) { gitDiagnostic = String((error as Error).message); }
    } finally { await session.close(); }
    // An upstream workflow may still be building its result after finally has
    // closed the bridge. The job's transient secret registry protects that path.
    throw new Error(`controlled downstream diagnostic: ${password}`);
  });
  const watch = observe(jobs, ticket, async snapshot => answer(broker, ticket, snapshot));
  await watch.done;
  assert.equal(jobs.get(ticket).status, "failed");
  assert.ok(!gitDiagnostic.includes(password));
  assert.match(gitDiagnostic, /REDACTED/);
  assert.ok(!JSON.stringify(watch.events).includes(password));
  assert.match(jobs.get(ticket).error!, /REDACTED/);
}));

test("the complete authentication operation has a deadline and cleans an active child", async () => fixture(async (repository, jobs, broker) => {
  let ticket!: JobTicket;
  let session: AuthSession | undefined;
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  ticket = jobs.start(async signal => {
    session = await broker.createAuthSession(ticket, signal);
    try {
      await session.gitProcess.run(repository, ["-c", `alias.wait-fixture=!${quote(process.execPath)} -e ${quote("setInterval(()=>{},1000)")}`, "wait-fixture"], { signal: session.signal });
      return { type: "selection", applied: true };
    } finally { await session.close(); }
  });
  const watch = observe(jobs, ticket);
  await watch.done;
  assert.equal(jobs.get(ticket).status, "failed");
  assert.match(jobs.get(ticket).error!, /timed out/);
  assert.equal(jobs.get(ticket).authPrompt, null);
  await assert.rejects(lstat(session!.directory), { code: "ENOENT" });
}, { operationTimeoutMs: 150 }));

test("the local IPC endpoint rejects an invalid per-operation capability without publishing a prompt", async () => fixture(async (_repository, jobs, broker) => {
  let ticket!: JobTicket;
  let session: AuthSession | undefined;
  let finish!: () => void;
  const held = new Promise<void>(resolve => { finish = resolve; });
  ticket = jobs.start(async signal => {
    const opening = broker.createAuthSession(ticket, signal);
    await assert.rejects(broker.createAuthSession(ticket, signal), /unavailable/);
    session = await opening;
    try { await held; return { type: "selection", applied: true }; }
    finally { await session.close(); }
  });
  const watch = observe(jobs, ticket);
  await until(() => Boolean(session), "Private endpoint must start");
  await new Promise<void>((resolve, reject) => {
    const client = createConnection(join(session!.directory, "ipc.sock"));
    client.once("error", reject);
    client.once("connect", () => client.write(JSON.stringify({ cap: "invalid-capability", prompt: "Password for intruder:" }) + "\n"));
    client.once("close", () => resolve());
  });
  assert.ok(watch.events.every(snapshot => snapshot.authPrompt === null));
  finish();
  await watch.done;
  assert.equal(jobs.get(ticket).status, "succeeded");
}));

test("only the SSH launcher and a complete verified OpenSSH frame can produce a host-key confirmation", async () => fixture(async (repository, jobs, broker) => {
  const complete = `The authenticity of host 'fixture.invalid (127.0.0.1)' can't be established.\nED25519 key fingerprint is SHA256:${"A".repeat(43)}.\nThis key is not known by any other names.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? `;
  const cases = [
    { transport: "ssh", message: complete, expected: "confirm" },
    { transport: "git", message: complete, expected: null },
    { transport: "ssh", message: "The authenticity of host 'fixture.invalid' can't be established.\nAre you sure you want to continue connecting (yes/no)? ", expected: null },
    { transport: "ssh", message: complete.replace(`SHA256:${"A".repeat(43)}`, "SHA256:truncated"), expected: null },
    { transport: "ssh", message: "Please provide a fingerprint value", expected: null },
    { transport: "git", message: "Please provide a fingerprint value", expected: "text" },
  ];
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  for (const item of cases) {
    let ticket!: JobTicket;
    ticket = jobs.start(async signal => {
      const session = await broker.createAuthSession(ticket, signal);
      try {
        const launcher = join(session.directory, item.transport === "ssh" ? "ssh-askpass" : "askpass");
        await session.gitProcess.run(repository, ["-c", `alias.bridge-challenge=!${quote(launcher)} ${quote(item.message)}`, "bridge-challenge"], { signal: session.signal });
        return { type: "selection", applied: true };
      } finally { await session.close(); }
    });
    const watch = observe(jobs, ticket, async snapshot => {
      if (!snapshot.authPrompt) return;
      assert.equal(snapshot.authPrompt.kind, item.expected);
      assert.equal(snapshot.authPrompt.transport, item.transport);
      broker.respond(ticket, snapshot.authPrompt.id, item.expected === "confirm" ? "no" : null);
    });
    await watch.done;
    const prompts = watch.events.filter(snapshot => snapshot.authPrompt);
    assert.equal(prompts.length, item.expected === null ? 0 : 1);
    if (item.expected === null) assert.equal(jobs.get(ticket).status, "failed");
  }
}));

test("real TLS-protected Git HTTP transport authenticates through askpass, then reuses a configured credential helper", async () => fixture(async (repository, jobs, broker) => {
  const key = join(repository, "test-server.key");
  const certificate = join(repository, "test-server.crt");
  await new GitProcess({ executable: "openssl" }).run(repository, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", certificate, "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-days", "1"], { timeoutMs: 10_000 });
  const remote = join(repository, "remote.git");
  await runGit(repository, ["init", "--quiet", "--bare", "--initial-branch=main", remote]);
  for (const [name, value] of [["user.name", "GitTree Fixture"], ["user.email", "fixture@example.invalid"], ["commit.gpgsign", "false"], ["http.sslCAInfo", certificate], ["credential.helper", ""]]) await runGit(repository, ["config", name, value]);
  await writeFile(join(repository, "content.txt"), "real HTTPS Git fixture\n");
  await runGit(repository, ["add", "--", "content.txt"], { write: true });
  await runGit(repository, ["commit", "--quiet", "-m", "Fixture"], { write: true });
  await runGit(repository, ["push", "--quiet", remote, "HEAD:main"], { write: true });
  const expected = (await runGit(repository, ["rev-parse", "HEAD"])).stdout.toString().trim();
  const backend = join((await runGit(repository, ["--exec-path"])).stdout.toString().trim(), "git-http-backend");
  let challenges = 0;
  let authenticated = 0;
  const serve = async (request: IncomingMessage, response: ServerResponse) => {
    const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
    if (request.headers.authorization !== authorization) {
      challenges++;
      response.writeHead(401, { "WWW-Authenticate": "Basic realm=GitTree fixture" });
      response.end("Authentication required");
      return;
    }
    authenticated++;
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks);
    const url = new URL(request.url!, "https://127.0.0.1");
    const child = spawn(backend, [], { env: {
      ...process.env, GIT_PROJECT_ROOT: repository, GIT_HTTP_EXPORT_ALL: "1", PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1), REQUEST_METHOD: request.method!, CONTENT_TYPE: request.headers["content-type"] ?? "",
      CONTENT_LENGTH: String(body.length), REMOTE_USER: username, REMOTE_ADDR: "127.0.0.1", HTTP_GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
    }, stdio: ["pipe", "pipe", "pipe"] });
    const output: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
    child.stderr.resume();
    child.stdin.on("error", () => {});
    child.stdin.end(body);
    await new Promise<void>((resolve, reject) => { child.once("error", reject); child.once("close", code => code === 0 ? resolve() : reject(new Error("Controlled git-http-backend failed"))); });
    const raw = Buffer.concat(output);
    const separator = raw.indexOf("\r\n\r\n");
    assert.ok(separator >= 0);
    for (const line of raw.subarray(0, separator).toString().split("\r\n")) {
      const index = line.indexOf(":");
      const name = line.slice(0, index);
      const value = line.slice(index + 1).trim();
      if (name.toLowerCase() === "status") response.statusCode = Number(value.split(" ")[0]);
      else response.setHeader(name, value);
    }
    response.end(raw.subarray(separator + 4));
  };
  const server = createHttpsServer({ key: await readFile(key), cert: await readFile(certificate) }, (request, response) => { void serve(request, response).catch(() => { response.statusCode = 500; response.end("Controlled fixture backend failure"); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No HTTPS fixture port");
  const url = `https://127.0.0.1:${address.port}/remote.git`;
  const query = () => {
    let ticket!: JobTicket;
    let output = "";
    ticket = jobs.start(async signal => {
      const session = await broker.createAuthSession(ticket, signal);
      try { output = (await session.gitProcess.run(repository, ["ls-remote", url], { signal: session.signal })).stdout.toString(); return { type: "selection", applied: true }; }
      finally { await session.close(); }
    });
    return { ticket, output: () => output };
  };
  try {
    const interactive = query();
    const first = observe(jobs, interactive.ticket, async snapshot => answer(broker, interactive.ticket, snapshot));
    await first.done;
    assert.equal(jobs.get(interactive.ticket).status, "succeeded", jobs.get(interactive.ticket).error);
    assert.ok(interactive.output().includes(expected));
    assert.deepEqual(first.events.filter(snapshot => snapshot.authPrompt).map(snapshot => snapshot.authPrompt!.kind), ["username", "password"]);
    assert.ok(challenges > 0 && authenticated > 0);
    assert.ok(!JSON.stringify(first.events).includes(password));
    const helper = join(repository, "controlled-credential-helper.cjs");
    const store = join(repository, "controlled-helper-store.json");
    const calls = join(repository, "controlled-helper-calls.log");
    // This fixture helper deliberately has its own credential store. It is not
    // an askpass bridge file; its existing storage policy remains independent.
    await writeFile(store, JSON.stringify({ username, password }), { mode: 0o600 });
    await writeFile(helper, `const fs=require("node:fs");fs.readFileSync(0);fs.appendFileSync(${JSON.stringify(calls)},process.argv[2]+"\\n");if(process.argv[2]==="get"){const c=JSON.parse(fs.readFileSync(${JSON.stringify(store)},"utf8"));process.stdout.write("username="+c.username+"\\npassword="+c.password+"\\n");}\n`);
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    await runGit(repository, ["config", "--add", "credential.helper", `!${quote(process.execPath)} ${quote(helper)}`]);
    const supplied = query();
    const second = observe(jobs, supplied.ticket);
    await second.done;
    assert.equal(jobs.get(supplied.ticket).status, "succeeded", jobs.get(supplied.ticket).error);
    assert.ok(supplied.output().includes(expected));
    assert.ok(second.events.every(snapshot => snapshot.authPrompt === null));
    assert.ok((await readFile(calls, "utf8")).includes("get"));
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}));

test("real high-port OpenSSH rejects unknown trust by default, accepts explicit trust and an encrypted key, then rejects a changed host key", async (context) => fixture(async (repository, jobs, broker) => {
  const sshd = "/usr/sbin/sshd";
  try { await lstat(sshd); } catch { context.skip("A local sshd binary is unavailable; real SSH authentication remains unverified."); return; }
  const hostKey = join(repository, "fixture-host-key");
  const changedKey = join(repository, "fixture-changed-key");
  const clientKey = join(repository, "fixture-client-key");
  const knownHosts = join(repository, "fixture-known-hosts");
  const authorized = join(repository, "fixture-authorized-keys");
  const passphrase = "encrypted-fixture-passphrase-5827";
  const keygen = new GitProcess({ executable: "/usr/bin/ssh-keygen" });
  await keygen.run(repository, ["-q", "-t", "ed25519", "-N", "", "-f", hostKey]);
  await keygen.run(repository, ["-q", "-t", "ed25519", "-N", "", "-f", changedKey]);
  // The private-key passphrase enters key generation over stdin, never argv.
  await keygen.run(repository, ["-q", "-t", "ed25519", "-f", clientKey], { input: `${passphrase}\n${passphrase}\n` });
  await writeFile(authorized, await readFile(`${clientKey}.pub`), { mode: 0o600 });
  const allocation = createTcpServer();
  await new Promise<void>(resolve => allocation.listen(0, "127.0.0.1", resolve));
  const allocated = allocation.address();
  if (!allocated || typeof allocated === "string") throw new Error("No high-port SSH allocation");
  const port = allocated.port;
  await new Promise<void>(resolve => allocation.close(() => resolve()));
  const configuration = join(repository, "fixture-sshd.conf");
  await writeFile(configuration, [
    `Port ${port}`, "ListenAddress 127.0.0.1", `HostKey ${hostKey}`, `PidFile ${join(repository, "fixture-sshd.pid")}`,
    `AuthorizedKeysFile ${authorized}`, "PubkeyAuthentication yes", "PasswordAuthentication no", "KbdInteractiveAuthentication no", "UsePAM no", "PermitRootLogin prohibit-password",
    // This dedicated test server permits an authorized_keys file outside HOME.
    // Client host-key checks remain strict and use only the private fixture file.
    "StrictModes no", `AllowUsers ${userInfo().username}`, "LogLevel VERBOSE",
  ].join("\n") + "\n");
  const daemon = spawn(sshd, ["-D", "-e", "-f", configuration], { stdio: ["ignore", "ignore", "pipe"] });
  let diagnostic = "";
  let daemonError: Error | undefined;
  daemon.on("error", error => { daemonError = error; });
  daemon.stderr.on("data", (value: Buffer) => { diagnostic = (diagnostic + value.toString()).slice(-16_384); });
  try {
    await until(() => /Server listening/.test(diagnostic) || daemon.exitCode !== null || Boolean(daemonError), "Dedicated SSH daemon did not initialize");
    if (daemonError || daemon.exitCode !== null) {
      context.skip(`Dedicated high-port sshd could not run in this environment: ${daemonError?.message ?? diagnostic.replaceAll(repository, "[fixture]")}`);
      return;
    }
    const remote = join(repository, "ssh-remote.git");
    await runGit(repository, ["init", "--quiet", "--bare", "--initial-branch=main", remote]);
    await runGit(repository, ["-c", "user.name=GitTree Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "--quiet", "-m", "SSH fixture"], { write: true });
    await runGit(repository, ["push", "--quiet", remote, "HEAD:main"], { write: true });
    const expected = (await runGit(repository, ["rev-parse", "HEAD"])).stdout.toString().trim();
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const sshCommand = `/usr/bin/ssh -F /dev/null -p ${port} -i ${quote(clientKey)} -o IdentitiesOnly=yes -o IdentityAgent=none -o UserKnownHostsFile=${quote(knownHosts)} -o GlobalKnownHostsFile=/dev/null -o StrictHostKeyChecking=ask -o HashKnownHosts=no -o BatchMode=no -o PreferredAuthentications=publickey`;
    await runGit(repository, ["config", "core.sshCommand", sshCommand]);
    const url = `ssh://${userInfo().username}@127.0.0.1:${port}${remote}`;
    const query = () => {
      let ticket!: JobTicket;
      let output = "";
      ticket = jobs.start(async signal => {
        const session = await broker.createAuthSession(ticket, signal);
        try { output = (await session.gitProcess.run(repository, ["ls-remote", url], { signal: session.signal })).stdout.toString(); return { type: "selection", applied: true }; }
        finally { await session.close(); }
      });
      return { ticket, output: () => output };
    };
    const unknown = query();
    const refused = observe(jobs, unknown.ticket);
    await refused.done;
    assert.equal(jobs.get(unknown.ticket).status, "failed");
    assert.equal(refused.events.find(snapshot => snapshot.authPrompt)!.authPrompt!.kind, "confirm");
    await assert.rejects(readFile(knownHosts), { code: "ENOENT" });
    const accepted = query();
    const authorizedOwner = observe(jobs, accepted.ticket, async snapshot => {
      if (!snapshot.authPrompt) return;
      assert.equal(snapshot.authPrompt.transport, "ssh");
      if (snapshot.authPrompt.kind === "confirm") {
        assert.ok(snapshot.authPrompt.message.includes(`[127.0.0.1]:${port}`));
        assert.match(snapshot.authPrompt.message, /ED25519 key fingerprint is SHA256:[A-Za-z0-9+/]{43}/);
        broker.respond(accepted.ticket, snapshot.authPrompt.id, "yes");
      } else {
        assert.equal(snapshot.authPrompt.kind, "passphrase");
        broker.respond(accepted.ticket, snapshot.authPrompt.id, passphrase);
      }
    });
    await authorizedOwner.done;
    assert.equal(jobs.get(accepted.ticket).status, "succeeded", jobs.get(accepted.ticket).error);
    assert.ok(accepted.output().includes(expected));
    assert.ok(authorizedOwner.events.some(snapshot => snapshot.authPrompt?.kind === "passphrase"));
    assert.ok((await readFile(knownHosts, "utf8")).includes(`[127.0.0.1]:${port}`));
    assert.ok(!JSON.stringify(authorizedOwner.events).includes(passphrase));
    let agentTicket!: JobTicket;
    let phase: "load" | "query" = "load";
    let agentOutput = "";
    agentTicket = jobs.start(async signal => {
      const session = await broker.createAuthSession(agentTicket, signal);
      const agentSocket = join(session.directory, "agent.sock");
      let agentPid: number | undefined;
      try {
        const started = await new GitProcess({ executable: "/usr/bin/ssh-agent" }).run(repository, ["-s", "-a", agentSocket]);
        agentPid = Number(/SSH_AGENT_PID=(\d+);/.exec(started.stdout.toString())?.[1]);
        assert.ok(Number.isSafeInteger(agentPid) && agentPid > 0);
        const alias = `!SSH_AUTH_SOCK=${quote(agentSocket)} /usr/bin/ssh-add ${quote(clientKey)}`;
        await session.gitProcess.run(repository, ["-c", `alias.load-fixture-agent=${alias}`, "load-fixture-agent"], { signal: session.signal });
        await runGit(repository, ["config", "core.sshCommand", sshCommand.replace("-o IdentityAgent=none", `-o IdentityAgent=${quote(agentSocket)}`)]);
        phase = "query";
        agentOutput = (await session.gitProcess.run(repository, ["ls-remote", url], { signal: session.signal })).stdout.toString();
        return { type: "selection", applied: true };
      } finally {
        if (agentPid !== undefined && Number.isSafeInteger(agentPid)) {
          const command = await new GitProcess({ executable: "/bin/ps" }).run(repository, ["-ww", "-p", String(agentPid), "-o", "command="], { allowedExitCodes: [0, 1] });
          if (command.stdout.toString().includes(agentSocket)) { try { process.kill(agentPid, "SIGTERM"); } catch { /* agent already stopped */ } }
        }
        await session.close();
      }
    });
    const withAgent = observe(jobs, agentTicket, async snapshot => {
      if (!snapshot.authPrompt) return;
      assert.equal(phase, "load", "An already-loaded SSH agent must not ask again during Git transport");
      assert.equal(snapshot.authPrompt.kind, "passphrase");
      broker.respond(agentTicket, snapshot.authPrompt.id, passphrase);
    });
    await withAgent.done;
    assert.equal(jobs.get(agentTicket).status, "succeeded", jobs.get(agentTicket).error);
    assert.ok(agentOutput.includes(expected));
    assert.equal(withAgent.events.filter(snapshot => snapshot.authPrompt).length, 1);
    await runGit(repository, ["config", "core.sshCommand", sshCommand]);
    const alternative = (await readFile(`${changedKey}.pub`, "utf8")).trim().split(" ").slice(0, 2).join(" ");
    const wrongKnownHost = `[127.0.0.1]:${port} ${alternative}\n`;
    await writeFile(knownHosts, wrongKnownHost, { mode: 0o600 });
    const changed = query();
    const rejected = observe(jobs, changed.ticket);
    await rejected.done;
    assert.equal(jobs.get(changed.ticket).status, "failed");
    assert.match(jobs.get(changed.ticket).error!, /HOST IDENTIFICATION HAS CHANGED|Host key verification failed/);
    assert.ok(rejected.events.every(snapshot => snapshot.authPrompt === null));
    assert.equal(await readFile(knownHosts, "utf8"), wrongKnownHost);
  } finally {
    const exited = new Promise<void>(resolve => daemon.once("close", () => resolve()));
    if (daemon.exitCode === null) { daemon.kill("SIGTERM"); await exited; }
  }
}, { promptTimeoutMs: 1_000, operationTimeoutMs: 15_000 }));
