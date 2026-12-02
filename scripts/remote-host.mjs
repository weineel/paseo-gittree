import { spawn, execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourceRoot = resolve(process.env.GITTREE_REMOTE_SOURCE_ROOT ?? repositoryRoot);
const quote = value => `'${String(value).replace(/'/g, "'\\''")}'`;

function configuration() {
  const host = process.env.GITTREE_REMOTE_SSH;
  const root = process.env.GITTREE_REMOTE_ROOT;
  const baseURL = process.env.GITTREE_REMOTE_BASE_URL;
  const node = process.env.GITTREE_REMOTE_NODE;
  if (!host || !/^[A-Za-z0-9_.@-]+$/.test(host)) throw new Error("Set GITTREE_REMOTE_SSH to the already authorized SSH host.");
  if (!root || !/^\/tmp\/paseo-gittree-remote-[A-Za-z0-9-]+$/.test(root)) throw new Error("Set GITTREE_REMOTE_ROOT to this task's existing private temporary host root.");
  if (!baseURL || !/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)) throw new Error("Set GITTREE_REMOTE_BASE_URL to the existing loopback SSH tunnel. This harness never starts a tunnel.");
  if (!node || !isAbsolute(node)) throw new Error("Set GITTREE_REMOTE_NODE to an absolute existing Node executable or mise shim.");
  return { host, root, baseURL, node };
}

async function remoteAction(payload) {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const crypto = await import("node:crypto");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const execute = promisify(execFile);
  const { root, action, runRoot } = payload;
  if (!/^\/tmp\/paseo-gittree-remote-[A-Za-z0-9-]+$/.test(root) || await fs.realpath(root) !== root) throw new Error("Remote root is outside the authorized canonical temporary scope.");
  const scope = JSON.parse(await fs.readFile(path.join(root, "scope.json"), "utf8"));
  if (scope.root !== root) throw new Error("Remote scope marker does not match.");
  const home = path.join(root, "daemon-home");
  const cli = path.join(root, "runtime/node_modules/.bin/paseo");
  const environment = { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH ?? ""}`, PASEO_HOME: home, GIT_TERMINAL_PROMPT: "0" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_INTERNAL_SUPER_PREFIX"]) delete environment[key];
  const command = async (...args) => JSON.parse((await execute(cli, [...args, "--home", home, "--json"], { env: environment, timeout: 45_000, maxBuffer: 4 * 1024 * 1024 })).stdout.trim());
  const status = async () => {
    const current = await command("status");
    if (current.localDaemon !== "running" || current.daemonVersion !== "0.18.2" || !current.serverId) throw new Error("The existing isolated real Paseo 0.18.2 daemon is unavailable.");
    return { daemonVersion: current.daemonVersion, serverId: current.serverId, listen: current.listen, localDaemon: current.localDaemon };
  };
  if (action === "inspect") return { ...await status(), cliVersion: (await execute(cli, ["--version"], { env: environment, timeout: 15_000 })).stdout.trim(), node: process.version, git: (await execute("git", ["--version"], { env: environment })).stdout.trim(), platform: process.platform, arch: process.arch, os: (await execute("uname", ["-sr"], { env: environment })).stdout.trim() };
  if (!runRoot || !runRoot.startsWith(`${root}/ui-run-`) || path.dirname(runRoot) !== root || !/^[a-z0-9-]+$/.test(path.basename(runRoot))) throw new Error("Remote acceptance run root is not private to this harness.");
  const contained = candidate => {
    if (typeof candidate !== "string" || (candidate !== runRoot && !candidate.startsWith(`${runRoot}/`)) || path.resolve(candidate) !== candidate) throw new Error("Remote fixture operation escaped its private run root.");
    return candidate;
  };
  const existing = async candidate => {
    contained(candidate);
    if (await fs.realpath(candidate) !== candidate) throw new Error("Remote fixture operations never follow symbolic-link directories.");
    return candidate;
  };
  const git = async (cwd, args) => (await execute("git", ["-C", await existing(cwd), ...args], { env: environment, timeout: 30_000, maxBuffer: 4 * 1024 * 1024 })).stdout;
  const initialize = async (directory, marker, nested = false) => {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    await git(directory, ["init", "--quiet", "--initial-branch=main", "--template="]);
    await fs.mkdir(path.join(directory, ".git/hooks"), { recursive: true });
    const rules = path.join(directory, ".git/acceptance-empty-rules"); await fs.writeFile(rules, "");
    for (const [key, value] of [["user.name", "GitTree Remote Fixture"], ["user.email", "gittree-remote@example.invalid"], ["commit.gpgsign", "false"], ["core.hooksPath", path.join(directory, ".git/hooks")], ["core.attributesFile", rules], ["core.excludesFile", rules], ["pull.rebase", "false"], ["pull.ff", "only"], ["merge.autoStash", "false"], ["rebase.autoStash", "false"]]) await git(directory, ["config", key, value]);
    await fs.writeFile(path.join(directory, "file.txt"), `${marker}_BASE\n`);
    if (nested) await fs.writeFile(path.join(directory, ".gitignore"), "nested/\n");
    await git(directory, ["add", "--all"]); await git(directory, ["commit", "--quiet", "--message", `${marker} remote fixture seed`]);
    return { path: directory, id: crypto.createHash("sha256").update(directory).digest("hex"), marker };
  };
  const markerPath = path.join(runRoot, "owned-run.json");
  if (action === "prepare") {
    await status();
    await fs.mkdir(runRoot, { mode: 0o700 });
    const pluginPath = path.join(runRoot, "plugin"); await fs.mkdir(pluginPath);
    const workspace = path.join(runRoot, "non-git-workspace"); await fs.mkdir(workspace);
    const alpha = await initialize(path.join(workspace, "alpha"), "REMOTE_ALPHA", true);
    const beta = await initialize(path.join(workspace, "alpha/nested/.hidden/beta"), "REMOTE_BETA");
    const worktreePath = path.join(workspace, "alpha-linked");
    await git(alpha.path, ["worktree", "add", "--quiet", "-b", "remote-worktree", worktreePath]);
    const worktree = { path: worktreePath, id: crypto.createHash("sha256").update(worktreePath).digest("hex"), marker: "REMOTE_ALPHA" };
    await fs.writeFile(path.join(alpha.path, "file.txt"), "REMOTE_ALPHA_UI_STAGE_COMMIT\n");
    await fs.writeFile(path.join(beta.path, "file.txt"), "REMOTE_BETA_MUST_STAY_UNSTAGED\n");
    const remote = path.join(runRoot, "local-origin.git"); await git(runRoot, ["init", "--bare", "--quiet", "--initial-branch=main", remote]);
    await git(alpha.path, ["remote", "add", "fixture-origin", remote]);
    await git(alpha.path, ["config", "remote.pushDefault", "fixture-origin"]);
    await git(alpha.path, ["config", "branch.main.pushRemote", "fixture-origin"]);
    await git(alpha.path, ["config", "push.default", "simple"]);
    const record = { runRoot, pluginPath, workspace, remote, peer: path.join(runRoot, "peer"), repositories: { alpha, beta, worktree }, createdAt: new Date().toISOString() };
    await fs.writeFile(markerPath, JSON.stringify(record, null, 2), { mode: 0o600 });
    return record;
  }
  await existing(runRoot);
  const record = JSON.parse(await fs.readFile(markerPath, "utf8"));
  if (record.runRoot !== runRoot) throw new Error("Remote run ownership marker does not match.");
  if (action === "install") {
    const files = payload.sourceFiles;
    const hash = crypto.createHash("sha256");
    for (const name of files) {
      if (name.startsWith("/") || name.split("/").includes("..")) throw new Error("Invalid plugin source path.");
      const bytes = await fs.readFile(path.join(record.pluginPath, name));
      hash.update(JSON.stringify([name, bytes.length])); hash.update(bytes);
    }
    const sourceFingerprint = hash.digest("hex");
    if (sourceFingerprint !== payload.sourceFingerprint) throw new Error("The uploaded plugin is not the frozen local candidate.");
    const before = await command("plugin", "ls");
    const beforeRecords = Array.isArray(before) ? before : before.plugins ?? [];
    if (beforeRecords.some(item => item.id === "paseo-gittree")) throw new Error("GitTree is already installed in this isolated host; refusing to replace another run.");
    await command("plugin", "add", record.pluginPath);
    record.pluginInstalled = true;
    await fs.writeFile(markerPath, JSON.stringify(record, null, 2), { mode: 0o600 });
    const installed = await command("plugin", "ls");
    const plugin = (Array.isArray(installed) ? installed : installed.plugins ?? []).find(item => item.id === "paseo-gittree");
    if (plugin?.status !== "running" || plugin.path !== record.pluginPath) throw new Error("The remote real host did not run this exact candidate plugin.");
    const title = `GitTree remote Linux acceptance ${path.basename(runRoot).slice(7)}`;
    const created = await command("workspace", "create", "--isolation", "local", "--path", record.workspace, "--title", title);
    if (typeof created.workspaceId !== "string" || !/^[A-Za-z0-9._~-]+$/.test(created.workspaceId)) throw new Error("Remote host returned no valid workspace ID.");
    Object.assign(record, { workspaceId: created.workspaceId, title, sourceFingerprint });
    await fs.writeFile(markerPath, JSON.stringify(record, null, 2), { mode: 0o600 });
    return { ...record, ...await status() };
  }
  if (action === "git") return git(payload.cwd, payload.args);
  if (action === "read") {
    const target = contained(payload.path); await existing(path.dirname(target));
    if ((await fs.lstat(target)).isSymbolicLink()) throw new Error("Remote fixture reads never follow a symbolic link.");
    return fs.readFile(target, "utf8");
  }
  if (action === "write") {
    const target = contained(payload.path); await existing(path.dirname(target));
    try { if ((await fs.lstat(target)).isSymbolicLink()) throw new Error("Remote fixture writes never follow a symbolic link."); } catch (error) { if (error.code !== "ENOENT") throw error; }
    await fs.writeFile(target, payload.content, { mode: 0o600 }); return true;
  }
  if (action === "configure-peer") {
    await git(runRoot, ["clone", "--quiet", record.remote, record.peer]);
    for (const [key, value] of [["user.name", "GitTree Remote Peer"], ["user.email", "gittree-remote-peer@example.invalid"], ["commit.gpgsign", "false"], ["core.hooksPath", path.join(record.peer, ".git/hooks")], ["pull.ff", "only"], ["pull.rebase", "false"]]) await git(record.peer, ["config", key, value]);
    return true;
  }
  if (action === "cleanup") {
    const outcome = { workspaceArchived: false, pluginRemoved: false, runRemoved: false, daemonAndTunnel: "left running; owned by the caller" };
    if (record.workspaceId) { await command("workspace", "archive", record.workspaceId); outcome.workspaceArchived = true; }
    if (record.pluginInstalled) {
      const listed = await command("plugin", "ls");
      const plugin = (Array.isArray(listed) ? listed : listed.plugins ?? []).find(item => item.id === "paseo-gittree");
      if (plugin && plugin.path !== record.pluginPath) throw new Error("Another candidate replaced GitTree; refusing to remove its registration.");
      if (plugin) await command("plugin", "remove", "paseo-gittree");
      outcome.pluginRemoved = true;
    }
    await fs.rm(runRoot, { recursive: true }); outcome.runRemoved = true;
    return outcome;
  }
  throw new Error("Unknown private remote fixture action.");
}

export async function invokeRemote(configuration, operation) {
  const child = spawn("ssh", ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=15", configuration.host, `${quote(configuration.node)} --input-type=module -`], { stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; }); child.stderr.on("data", chunk => { stderr += chunk; });
  child.stdin.end(`(${remoteAction.toString()})(${JSON.stringify({ root: configuration.root, ...operation })}).then(value=>process.stdout.write(JSON.stringify(value)),error=>{console.error(error.message);process.exitCode=1;});`);
  const [code] = await once(child, "exit");
  if (code !== 0) throw new Error(`Private remote fixture command failed: ${stderr.trim().slice(0, 4000)}`);
  return JSON.parse(stdout);
}

async function sourceSnapshot() {
  const files = ["paseo-plugin.json", "package.json", "package-lock.json", "index.client.tsx", "index.server.ts"];
  const visit = async directory => {
    for (const item of await readdir(join(sourceRoot, directory), { withFileTypes: true })) {
      const name = `${directory}/${item.name}`;
      if (item.isDirectory()) await visit(name);
      else if (item.isFile()) files.push(name);
      else throw new Error("Acceptance candidates must not contain source symbolic links.");
    }
  };
  for (const directory of ["client", "server", "shared"]) await visit(directory);
  files.sort();
  const hash = createHash("sha256");
  for (const name of files) { const content = await readFile(join(sourceRoot, name)); hash.update(JSON.stringify([name, content.length])); hash.update(content); }
  return { files, fingerprint: hash.digest("hex") };
}

async function uploadCandidate(configuration, pluginPath, files) {
  const receiver = spawn("ssh", ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", configuration.host, `tar -xf - --no-same-owner -C ${quote(pluginPath)}`], { stdio: ["pipe", "ignore", "pipe"] });
  const archive = spawn("tar", ["-cf", "-", "--", ...files], { cwd: sourceRoot, env: { ...process.env, COPYFILE_DISABLE: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  let errors = ""; receiver.stderr.on("data", chunk => { errors += chunk; }); archive.stderr.on("data", chunk => { errors += chunk; });
  archive.stdout.pipe(receiver.stdin);
  const [[archiveCode], [receiverCode]] = await Promise.all([once(archive, "exit"), once(receiver, "exit")]);
  if (archiveCode !== 0 || receiverCode !== 0) throw new Error(`Candidate upload failed: ${errors.slice(0, 2000)}`);
}

async function main() {
  if (process.argv[2] === "--invoke") {
    const fixture = JSON.parse(await readFile(process.argv[3], "utf8"));
    const operation = JSON.parse(process.argv[4]);
    process.stdout.write(JSON.stringify(await invokeRemote(fixture.connection, { ...operation, runRoot: fixture.runRoot })));
    return;
  }
  const connection = configuration();
  if (process.argv.includes("--inspect")) { console.log(JSON.stringify(await invokeRemote(connection, { action: "inspect" }), null, 2)); return; }
  if (process.env.GITTREE_REMOTE_STAGE5_PASSED !== "1") throw new Error("Wait for the local phase-five acceptance gate, then set GITTREE_REMOTE_STAGE5_PASSED=1. --inspect remains read-only.");
  const output = await realpath(await mkdtemp(join(tmpdir(), "paseo-gittree-remote-evidence-"))); await chmod(output, 0o700);
  const runRoot = `${connection.root}/ui-run-${randomUUID().slice(0, 12)}`;
  let prepared;
  const before = await sourceSnapshot();
  if (process.env.GITTREE_REMOTE_EXPECTED_FINGERPRINT && before.fingerprint !== process.env.GITTREE_REMOTE_EXPECTED_FINGERPRINT) throw new Error("The selected source cache does not match the approved candidate fingerprint.");
  try {
    const baseline = await invokeRemote(connection, { action: "inspect" });
    prepared = await invokeRemote(connection, { action: "prepare", runRoot });
    await uploadCandidate(connection, prepared.pluginPath, before.files);
    const installed = await invokeRemote(connection, { action: "install", runRoot, sourceFiles: before.files, sourceFingerprint: before.fingerprint });
    const fixture = { ...installed, output, connection, baseURL: connection.baseURL, workspaceURL: `${connection.baseURL}/h/${encodeURIComponent(installed.serverId)}/workspace/${encodeURIComponent(installed.workspaceId)}`, baseline, device: "Local desktop Chromium connected through SSH to an actual remote Linux Paseo 0.18.2 daemon; not native/mobile acceptance" };
    const fixturePath = join(output, "fixture.json"); await writeFile(fixturePath, JSON.stringify(fixture, null, 2), { mode: 0o600 });
    console.log(`Remote Linux real-daemon fixture: ${fixturePath}`);
    if (process.argv.includes("--prepare-only")) { console.log(`Workspace URL: ${fixture.workspaceURL}`); console.log("Kept this run for the caller; invoke --invoke <fixture> '{\"action\":\"cleanup\"}' when finished. The existing daemon/tunnel remain caller-owned."); prepared = undefined; return; }
    const tests = spawn(process.execPath, [join(repositoryRoot, "node_modules/@playwright/test/cli.js"), "test", "--config", join(repositoryRoot, "playwright.config.ts"), "remote.spec.ts", ...process.argv.slice(2)], { cwd: repositoryRoot, stdio: "inherit", env: { ...process.env, PLAYWRIGHT_NO_COPY_PROMPT: "1", GITTREE_REMOTE_FIXTURE: fixturePath, GITTREE_UI_OUTPUT_DIR: output } });
    const [code] = await once(tests, "exit"); process.exitCode = code ?? 1;
  } finally {
    const after = await sourceSnapshot();
    const unchanged = before.fingerprint === after.fingerprint;
    await writeFile(join(output, "source-verification.json"), JSON.stringify({ before: before.fingerprint, after: after.fingerprint, unchanged }, null, 2), { mode: 0o600 });
    if (!unchanged) { process.exitCode = 1; console.error("Plugin source changed during remote acceptance; rerun a frozen candidate."); }
    if (prepared) {
      try { await writeFile(join(output, "cleanup.json"), JSON.stringify(await invokeRemote(connection, { action: "cleanup", runRoot }), null, 2), { mode: 0o600 }); }
      catch (error) { process.exitCode = 1; console.error(`Private run cleanup needs recovery: ${error.message}. Run root: ${runRoot}`); }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.message); process.exitCode = 1; });
