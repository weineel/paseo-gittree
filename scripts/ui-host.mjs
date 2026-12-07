import { spawn, execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { access, chmod, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pause = (milliseconds) => new Promise((resolvePause) => setTimeout(resolvePause, milliseconds));

async function freeLoopbackPort() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate a loopback test port.");
  await new Promise((resolveClose, reject) => listener.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}

async function resolveExecutable(name) {
  if (isAbsolute(name)) return realpath(name);
  for (const entry of (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":")) {
    const candidate = join(entry, name);
    try { await access(candidate); return await realpath(candidate); } catch { /* next PATH entry */ }
  }
  throw new Error(`Cannot find ${name}; set GITTREE_PASEO_CLI to an installed Paseo CLI.`);
}

function parseCliJson(stdout) {
  try { return JSON.parse(stdout.trim()); }
  catch { throw new Error("The installed Paseo CLI did not return its documented JSON result."); }
}

async function pluginFingerprint() {
  const files = ["paseo-plugin.json", "package.json", "package-lock.json", "index.client.tsx", "index.server.ts"];
  const visit = async (directory) => {
    for (const entry of await readdir(join(repositoryRoot, directory), { withFileTypes: true })) {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) files.push(path);
    }
  };
  for (const directory of ["client", "server", "shared"]) await visit(directory);
  const hash = createHash("sha256");
  for (const path of files.sort()) {
    const content = await readFile(join(repositoryRoot, path));
    hash.update(JSON.stringify([path, content.length]));
    hash.update(content);
  }
  return hash.digest("hex");
}

async function initializeRepository(path, marker, { nested = false, environment: inheritedEnvironment = process.env, signal } = {}) {
  await mkdir(join(path, "src", "deep"), { recursive: true });
  const gitEnvironment = { ...inheritedEnvironment };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_INTERNAL_SUPER_PREFIX"]) delete gitEnvironment[key];
  const git = async (...args) => (await execute("git", ["-C", path, ...args], { env: gitEnvironment, signal, timeout: 15_000 })).stdout;
  await git("init", "--quiet", "--initial-branch=main");
  await git("config", "user.name", "GitTree UI Fixture");
  await git("config", "user.email", "gittree-ui@example.invalid");
  await git("config", "commit.gpgsign", "false");
  await writeFile(join(path, ".git", "ui-empty-rules"), "");
  await git("config", "core.hooksPath", join(path, ".git", "hooks"));
  await git("config", "core.attributesFile", join(path, ".git", "ui-empty-rules"));
  await git("config", "core.excludesFile", join(path, ".git", "ui-empty-rules"));
  if (nested) await writeFile(join(path, ".gitignore"), "nested/\n");
  const base = Array.from({ length: 12 }, (_, index) => `${marker}_BASE_${index + 1}`).join("\n") + "\n";
  await writeFile(join(path, "src", "deep", "partial.txt"), base);
  await writeFile(join(path, "src", "deep", "sibling.txt"), `${marker}_SIBLING_BASE\n`);
  await writeFile(join(path, "outside.txt"), `${marker}_OUTSIDE_BASE\n`);
  await git("add", "--all");
  await git("commit", "--quiet", "--message", "Create isolated UI fixture");
  const staged = `${base}${marker}_STAGED\n`;
  await writeFile(join(path, "src", "deep", "partial.txt"), staged);
  await git("add", "--", "src/deep/partial.txt");
  await writeFile(join(path, "src", "deep", "partial.txt"), `${staged}${marker}_WORKTREE_ONE\n${marker}_WORKTREE_TWO\n`);
  await writeFile(join(path, "src", "deep", "sibling.txt"), `${marker}_SIBLING_EDIT\n`);
  await writeFile(join(path, "outside.txt"), `${marker}_OUTSIDE_EDIT\n`);
  await writeFile(join(path, "delete-me.txt"), `${marker}_UNTRACKED_DELETE\n`);
  return { path, marker, partial: "src/deep/partial.txt", sibling: "src/deep/sibling.txt", outside: "outside.txt", untracked: "delete-me.txt" };
}

/** Real installed daemon + bundled Web client; never a standalone plugin mock. */
export async function createUiHost({ signal, installSource = repositoryRoot, installRef, environment: inheritedEnvironment = process.env } = {}) {
  const cli = await resolveExecutable(inheritedEnvironment.GITTREE_PASEO_CLI ?? "paseo");
  const cliVersion = (await execute(cli, ["--version"], { env: inheritedEnvironment, signal, timeout: 10_000 })).stdout.trim();
  if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(cliVersion)) throw new Error("The installed CLI returned an invalid Paseo version.");
  const appDist = inheritedEnvironment.GITTREE_PASEO_APP_DIST ?? resolve(dirname(cli), "..", "app-dist");
  await access(join(appDist, "index.html"));
  const root = await realpath(await mkdtemp(join(inheritedEnvironment.TMPDIR ?? (process.platform === "win32" ? tmpdir() : "/tmp"), "paseo-gittree-ui-")));
  await chmod(root, 0o700);
  const home = join(root, "daemon-home");
  const workspace = join(root, "non-git-workspace");
  const output = join(root, "artifacts");
  await Promise.all([mkdir(home), mkdir(workspace), mkdir(output)]);
  const alpha = await initializeRepository(join(workspace, "alpha"), "ALPHA", { nested: true, environment: inheritedEnvironment, signal });
  const beta = await initializeRepository(join(workspace, "alpha", "nested", ".hidden", "beta"), "BETA", { environment: inheritedEnvironment, signal });
  const port = await freeLoopbackPort();
  const baseURL = `http://127.0.0.1:${port}`;
  await writeFile(join(home, "config.json"), JSON.stringify({
    version: 1,
    daemon: { listen: `127.0.0.1:${port}`, relay: { enabled: false }, cors: { allowedOrigins: [baseURL] } },
    app: { baseUrl: baseURL }, pluginsEnabled: true,
    features: { webUi: { enabled: true, distDir: appDist } },
  }, null, 2), { mode: 0o600 });

  const environment = { ...inheritedEnvironment, PASEO_HOME: home, PASEO_LISTEN: `127.0.0.1:${port}`, PASEO_WEB_UI_ENABLED: "true", PASEO_WEB_UI_DIST_DIR: appDist, PASEO_RELAY_ENABLED: "false" };
  // Ignore foreground output: provider startup may contain private account labels.
  // The daemon's own diagnostic home remains private, under this /tmp fixture.
  if (signal?.aborted) throw new Error("UI fixture preparation cancelled.");
  const daemon = spawn(cli, ["daemon", "run", "--home", home], { env: environment, stdio: "ignore", detached: process.platform !== "win32" });
  let launchError;
  daemon.once("error", (error) => { launchError = error; });
  let cleanupPending;
  const interrupt = () => { void cleanup().catch(() => {}); };
  const cleanup = () => {
    cleanupPending ??= (async () => {
      signal?.removeEventListener("abort", interrupt);
      try { await execute(cli, ["daemon", "stop", "--home", home, "--json"], { env: environment, timeout: 15_000 }); }
      catch { /* Still terminate only the foreground launcher owned by this fixture. */ }
      if (daemon.exitCode === null && daemon.signalCode === null) {
        if (process.platform !== "win32" && daemon.pid) {
          try { process.kill(-daemon.pid, "SIGTERM"); } catch { /* owned group already exited */ }
        } else daemon.kill("SIGTERM");
        await Promise.race([once(daemon, "exit").catch(() => {}), pause(2_000)]);
        if (daemon.exitCode === null && daemon.signalCode === null) {
          if (process.platform !== "win32" && daemon.pid) {
            try { process.kill(-daemon.pid, "SIGKILL"); } catch { /* owned group already exited */ }
          } else daemon.kill("SIGKILL");
        }
      }
      const stopped = parseCliJson((await execute(cli, ["status", "--home", home, "--json"], { env: environment, timeout: 10_000 })).stdout);
      await writeFile(join(output, "cleanup.json"), JSON.stringify({ localDaemon: stopped.localDaemon, pid: stopped.pid, listen: stopped.listen }, null, 2), { mode: 0o600 });
      if (stopped.localDaemon !== "stopped" || stopped.pid !== null) throw new Error(`The UI fixture daemon did not stop; inspect its private home ${home}.`);
    })();
    return cleanupPending;
  };
  signal?.addEventListener("abort", interrupt, { once: true });
  if (signal?.aborted) interrupt();
  const command = async (...args) => parseCliJson((await execute(cli, [...args, "--home", home, "--json"], { env: environment, signal, timeout: args[0] === "plugin" && args[1] === "add" && installSource !== repositoryRoot ? 180_000 : 30_000, maxBuffer: 2 * 1024 * 1024 })).stdout);

  try {
    let status;
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error("UI fixture preparation cancelled.");
      if (launchError) throw new Error(`Could not launch isolated Paseo: ${launchError.code ?? launchError.name}`);
      if (daemon.exitCode !== null || daemon.signalCode !== null) throw new Error(`Isolated Paseo exited before readiness (${daemon.exitCode ?? daemon.signalCode}).`);
      try {
        const current = await command("status");
        if (current.localDaemon === "running" && current.serverId) { status = current; break; }
      } catch { /* read local instance status again within the bounded deadline */ }
      await pause(200);
    }
    if (!status) throw new Error("Isolated Paseo did not become ready within 60 seconds.");
    if (status.daemonVersion !== cliVersion) throw new Error(`The isolated daemon version ${status.daemonVersion} does not match the CLI version ${cliVersion}.`);
    const sourceFingerprint = await pluginFingerprint();
    await command("plugin", "add", installSource, ...(installRef ? ["--ref", installRef] : []));
    const installed = await command("plugin", "ls");
    const records = Array.isArray(installed) ? installed : installed.plugins ?? [];
    if (!records.some((entry) => entry.id === "paseo-gittree" && entry.status === "running")) {
      throw new Error("GitTree did not enter running state in the real isolated daemon.");
    }
    const title = "GitTree isolated UI acceptance";
    const created = await command("workspace", "create", "--isolation", "local", "--path", workspace, "--title", title);
    const workspaceId = created.workspaceId;
    if (typeof workspaceId !== "string" || !/^[A-Za-z0-9._~-]+$/.test(workspaceId)) throw new Error("The real host did not return a URL-safe workspace ID.");
    // Exact route contract inspected at Paseo 0.18.2 commit
    // 7762ce06398a365a31befd507da9319d0175b6b6,
    // packages/app/src/utils/host-routes.ts:348-359 buildHostWorkspaceRoute.
    const workspaceURL = `${baseURL}/h/${encodeURIComponent(status.serverId)}/workspace/${encodeURIComponent(workspaceId)}`;
    const fixture = { root, home, output, baseURL, workspaceURL, workspaceId, serverId: status.serverId, workspace, title, cliVersion, daemonVersion: status.daemonVersion, appDist, sourceFingerprint, launcherPid: process.pid, repositories: { alpha, beta } };
    const fixturePath = join(root, "fixture.json");
    await writeFile(fixturePath, JSON.stringify(fixture, null, 2), { mode: 0o600 });
    return { fixture, fixturePath, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function main() {
  const controller = new AbortController();
  let host;
  let tests;
  const stop = () => { controller.abort(); tests?.kill("SIGTERM"); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    host = await createUiHost({ signal: controller.signal });
    if (controller.signal.aborted) return;
    console.log(`Real Paseo ${host.fixture.daemonVersion} UI fixture: ${host.fixture.root}`);
    console.log(`Evidence directory: ${host.fixture.output}`);
    if (process.argv.includes("--prepare-only")) {
      console.log(`Workspace URL: ${host.fixture.workspaceURL}`);
      console.log("Prepared isolated host; SIGINT/SIGTERM stops only this fixture.");
      await new Promise((resolveStop) => {
        if (controller.signal.aborted) { resolveStop(); return; }
        process.once("SIGINT", resolveStop);
        process.once("SIGTERM", resolveStop);
      });
      return;
    }
    tests = spawn(process.execPath, [join(repositoryRoot, "node_modules", "@playwright", "test", "cli.js"), "test", "--config", join(repositoryRoot, "playwright.config.ts"), ...process.argv.slice(2)], {
      cwd: repositoryRoot, stdio: "inherit",
      env: { ...process.env, PLAYWRIGHT_NO_COPY_PROMPT: "1", GITTREE_UI_FIXTURE: host.fixturePath, GITTREE_UI_OUTPUT_DIR: host.fixture.output },
    });
    const [code, signal] = await once(tests, "exit");
    process.exitCode = code ?? (signal ? 1 : 0);
    const sourceAfter = await pluginFingerprint();
    const stable = sourceAfter === host.fixture.sourceFingerprint;
    await writeFile(join(host.fixture.output, "source-verification.json"), JSON.stringify({ before: host.fixture.sourceFingerprint, after: sourceAfter, unchanged: stable }, null, 2), { mode: 0o600 });
    if (!stable) {
      console.error("Plugin source changed during UI acceptance; rerun against a stable candidate before claiming verification.");
      process.exitCode = 1;
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await host?.cleanup();
    // Evidence remains private in /tmp for inspection. No logs, raw DOM,
    // storage state, videos or traces are copied into the publishable package.
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
}
