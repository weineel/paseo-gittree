import { spawn, execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, lstat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
const execute = promisify(execFile);
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = "/Applications/Paseo.app/Contents/Resources/bin/paseo";
const app = "/Applications/Paseo.app/Contents/MacOS/Paseo";
const appDist = "/Applications/Paseo.app/Contents/Resources/app-dist";
const pause = milliseconds => new Promise(done => setTimeout(done, milliseconds));

async function runtimeFiles(root) {
  const files = ["paseo-plugin.json", "package.json", "package-lock.json", "index.client.tsx", "index.server.ts"];
  const visit = async directory => {
    for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) files.push(path);
      else throw new Error("Clean Desktop candidates may not contain source symbolic links.");
    }
  };
  for (const directory of ["client", "server", "shared"]) await visit(directory);
  return files.sort();
}
async function fingerprint(root, files) {
  const hash = createHash("sha256");
  for (const path of files) { const bytes = await readFile(join(root, path)); hash.update(JSON.stringify([path, bytes.length])); hash.update(bytes); }
  return hash.digest("hex");
}
async function assertNoDependencies(candidate) {
  for (let directory = candidate; ; directory = dirname(directory)) {
    try { await lstat(join(directory, "node_modules")); throw new Error("Clean Desktop candidate has development dependencies in its ancestry."); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (dirname(directory) === directory) break;
  }
}
async function portOwner(port) {
  try {
    const pids = (await execute("lsof", ["-t", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN"])).stdout.trim().split("\n");
    if (pids.length !== 1 || !/^\d+$/.test(pids[0])) throw new Error("The dedicated Desktop port has an ambiguous owner.");
    return Number(pids[0]);
  } catch (error) { if (error.code === 1) return null; throw error; }
}
async function freeLoopbackPort() {
  const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = listener.address().port; await new Promise((done, reject) => listener.close(error => error ? reject(error) : done())); return port;
}

async function main() {
  if (process.platform !== "darwin") throw new Error("This harness verifies the installed macOS Paseo Desktop application.");
  if (process.env.GITTREE_DESKTOP_ACCEPTANCE_GATE !== "1") throw new Error("Wait for the explicit final Web acceptance gate, then set GITTREE_DESKTOP_ACCEPTANCE_GATE=1. This harness is not started during preparation.");
  const cliVersion = (await execute(cli, ["--version"], { timeout: 10_000 })).stdout.trim();
  const source = await realpath(process.env.GITTREE_DESKTOP_SOURCE_ROOT ?? repositoryRoot);
  const expected = process.env.GITTREE_DESKTOP_EXPECTED_FINGERPRINT;
  if (!expected || !/^[a-f0-9]{64}$/.test(expected)) throw new Error("Provide the explicitly frozen Desktop candidate fingerprint.");
  const cdpPort = Number(process.env.GITTREE_DESKTOP_CDP_PORT ?? 9394);
  if (!Number.isSafeInteger(cdpPort) || cdpPort < 1024 || cdpPort > 65535) throw new Error("Invalid dedicated Desktop CDP port.");
  if (await portOwner(cdpPort) !== null) throw new Error("A Desktop instance already owns this CDP port. Inspect it rather than replacing it.");
  const files = await runtimeFiles(source), before = await fingerprint(source, files);
  if (before !== expected) throw new Error("The prepared Desktop candidate no longer matches its freeze.");
  const root = await realpath(await mkdtemp("/tmp/paseo-gittree-desktop-host-")); await chmod(root, 0o700);
  const candidate = join(root, "plugin"), home = join(root, "daemon-home"), profile = join(root, "desktop-data"), runRoot = join(root, "run");
  for (const directory of [candidate, home, profile]) await mkdir(directory, { mode: 0o700 });
  for (const path of files) { await mkdir(dirname(join(candidate, path)), { recursive: true }); await writeFile(join(candidate, path), await readFile(join(source, path)), { mode: 0o600 }); }
  await assertNoDependencies(candidate);
  if (await fingerprint(candidate, files) !== expected || await fingerprint(source, files) !== expected) throw new Error("Source changed while copying the clean candidate.");
  const port = await freeLoopbackPort(), inspectorPort = await freeLoopbackPort(), listen = `127.0.0.1:${port}`, cdp = `http://127.0.0.1:${cdpPort}`, inspector = `http://127.0.0.1:${inspectorPort}`;
  await writeFile(join(home, "config.json"), JSON.stringify({ version: 1, daemon: { listen, relay: { enabled: false }, cors: { allowedOrigins: [`http://${listen}`] } }, app: { baseUrl: `http://${listen}` }, pluginsEnabled: true, features: { webUi: { enabled: true, distDir: appDist } } }, null, 2), { mode: 0o600 });
  const setupPath = join(root, "setup.json");
  const setup = { root, candidate, home, profile, runRoot, listen, port, cdp, inspector, appDist, sourceFingerprint: expected, runtimeFiles: files.length, nodeModules: false, sourceKind: "fresh source copy without node_modules or ancestor development dependencies", createdAt: new Date().toISOString() };
  await writeFile(setupPath, JSON.stringify(setup, null, 2), { mode: 0o600 });
  // Do not inherit fixtureGitEnvironment: the daemon is tested with its real
  // caller environment, including its ordinary optional-lock behavior.
  const environment = { ...process.env, PASEO_HOME: home, PASEO_LISTEN: listen, PASEO_WEB_UI_ENABLED: "true", PASEO_WEB_UI_DIST_DIR: appDist, PASEO_RELAY_ENABLED: "false" };
  const command = async (...args) => JSON.parse((await execute(cli, [...args, "--home", home, "--json"], { env: environment, timeout: 30_000, maxBuffer: 2 * 1024 * 1024 })).stdout);
  let daemon, desktop, tests, daemonReady = false;
  const audit = { startedAt: new Date().toISOString(), workspaceArchived: false, appStopped: false, daemonStopped: false, unrelatedProcessesSignalled: false };
  const interrupt = () => tests?.kill("SIGTERM");
  process.once("SIGINT", interrupt); process.once("SIGTERM", interrupt);
  try {
    daemon = spawn(cli, ["daemon", "run", "--home", home], { env: environment, stdio: "ignore", detached: true }); daemon.unref();
    const readyUntil = Date.now() + 45_000; let status;
    while (Date.now() < readyUntil) {
      try { const value = await command("status"); if (value.localDaemon === "running" && value.daemonVersion === cliVersion && value.listen === listen) { status = value; daemonReady = true; break; } } catch {}
      await pause(200);
    }
    if (!status) throw new Error("The fresh private daemon did not become ready.");
    const installed = await command("plugin", "add", candidate);
    if (installed.path !== candidate || installed.status !== "running") throw new Error("The clean candidate did not compile and run in the actual host.");
    setup.cleanInstallation = { status: installed.status, before: await fingerprint(candidate, files), nodeModules: false, daemonVersion: status.daemonVersion };
    await writeFile(setupPath, JSON.stringify(setup, null, 2), { mode: 0o600 });
    const inspectMain = process.env.GITTREE_DESKTOP_MAIN_INSPECTOR === "1";
    desktop = spawn(app, [`--remote-debugging-port=${cdpPort}`, ...(inspectMain ? [`--inspect=127.0.0.1:${inspectorPort}`] : [])], { env: { ...environment, PASEO_ELECTRON_USER_DATA_DIR: profile }, stdio: ["ignore", "ignore", "pipe"], detached: true }); desktop.unref();
    let launchDiagnostic = "";
    desktop.stderr.on("data", chunk => { launchDiagnostic = (launchDiagnostic + chunk).slice(-8192); });
    const appUntil = Date.now() + 90_000; let pageReady = false;
    while (Date.now() < appUntil) {
      if (desktop.exitCode !== null || desktop.signalCode !== null) break;
      try { const response = await fetch(`${cdp}/json/list`); const targets = await response.json(); if (Array.isArray(targets) && targets.some(target => target.type === "page" && String(target.url).startsWith("paseo://app"))) { pageReady = true; break; } } catch {}
      await pause(200);
    }
    if (!pageReady) {
      await writeFile(join(root, "desktop-launch.log"), launchDiagnostic, { mode: 0o600 });
      throw new Error(`The dedicated native Desktop page did not become ready (exit=${desktop.exitCode}, signal=${desktop.signalCode}). See the private desktop-launch.log.`);
    }
    console.log(`Clean native Desktop scope: ${root}`);
    tests = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--experimental-transform-types", join(repositoryRoot, "scripts/desktop-acceptance.ts")], { cwd: repositoryRoot, stdio: "inherit", env: { ...process.env, PLAYWRIGHT_NO_COPY_PROMPT: "1", GITTREE_DESKTOP_SOURCE_ROOT: candidate, GITTREE_DESKTOP_EXPECTED_FINGERPRINT: expected, GITTREE_DESKTOP_HOME: home, GITTREE_DESKTOP_PROFILE: profile, GITTREE_DESKTOP_LISTEN: listen, GITTREE_DESKTOP_CDP: cdp, GITTREE_DESKTOP_INSPECTOR: inspectMain ? inspector : "", GITTREE_DESKTOP_RUN_ROOT: runRoot, GITTREE_DESKTOP_SETUP: setupPath } });
    const [code] = await once(tests, "exit");
    if (code !== 0) throw new Error(`Native Desktop verification returned ${code}; inspect its private message-only summary.`);
  } finally {
    process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", interrupt);
    try {
      const fixture = JSON.parse(await readFile(join(runRoot, "fixture.json"), "utf8"));
      if (fixture.home !== home || fixture.workspace !== join(runRoot, "workspace")) throw new Error("Desktop fixture cleanup scope changed.");
      await command("workspace", "archive", fixture.workspaceId); audit.workspaceArchived = true;
    } catch (error) { if (error.code !== "ENOENT") audit.workspaceCleanupError = error.message; }
    const owner = await portOwner(cdpPort);
    if (owner !== null) {
      const actual = (await execute("ps", ["-p", String(owner), "-o", "command="])).stdout, opened = (await execute("lsof", ["-p", String(owner), "-Fn"])).stdout;
      if (!actual.includes(`${app} --remote-debugging-port=${cdpPort}`) || !opened.includes(`${profile}/`)) throw new Error("Dedicated Desktop identity changed; refusing to signal another process.");
      process.kill(owner, "SIGTERM");
      const until = Date.now() + 5_000; while (Date.now() < until) { if (await portOwner(cdpPort) === null) { audit.appStopped = true; break; } await pause(50); }
    } else audit.appStopped = true;
    if (daemonReady) { await command("daemon", "stop"); const stopped = await command("status"); audit.daemon = { localDaemon: stopped.localDaemon, pid: stopped.pid, listen: stopped.listen }; audit.daemonStopped = stopped.localDaemon === "stopped" && stopped.pid === null; }
    await assertNoDependencies(candidate);
    const sourceAfter = await fingerprint(source, files), candidateAfter = await fingerprint(candidate, files);
    audit.sourceVerification = { before, sourceAfter, candidateAfter, unchanged: before === sourceAfter && before === candidateAfter };
    audit.cleanInstallation = setup.cleanInstallation ?? null; audit.nodeModules = false; audit.finishedAt = new Date().toISOString();
    await writeFile(join(root, "cleanup.json"), JSON.stringify(audit, null, 2), { mode: 0o600 });
    console.log(`Native Desktop evidence: ${join(runRoot, "artifacts")}`);
    if (!audit.appStopped || !audit.daemonStopped || !audit.sourceVerification.unchanged || audit.workspaceCleanupError) throw new Error(`Native Desktop cleanup needs inspection: ${root}`);
  }
}
main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
