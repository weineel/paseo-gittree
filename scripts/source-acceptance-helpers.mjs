import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";

export const coreUiTitles = [
  "real Paseo workspace tree, preferences and safe Git interactions",
  "compact workflow keeps the tree visible and reveals one action category at a time",
  "Paseo language updates open panels, existing logs and clipboard commands independently of another client",
];

/** Do not consult the caller's Git configs, credential helper, askpass or netrc. */
export function cleanChildEnvironment(privateHome) {
  const environment = { ...process.env };
  for (const name of Object.keys(environment)) if (/^(GIT_|PASEO_)/.test(name)) delete environment[name];
  delete environment.NODE_PATH;
  delete environment.NODE_OPTIONS;
  return {
    ...environment, HOME: privateHome, XDG_CONFIG_HOME: join(privateHome, ".config"),
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", SSH_ASKPASS_REQUIRE: "never", GIT_TRACE_REDACT: "1",
  };
}

export async function runtimeFiles(directory) {
  const files = ["paseo-plugin.json", "package.json", "package-lock.json", "index.client.tsx", "index.server.ts"];
  for (const name of files) if (!(await lstat(join(directory, name))).isFile()) throw new Error("Runtime root entries must be regular files, not symbolic links.");
  async function visit(relative) {
    if (!(await lstat(join(directory, relative))).isDirectory()) throw new Error("Runtime directories must not be symbolic links.");
    for (const entry of await readdir(join(directory, relative), { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") throw new Error("Runtime directories contain development dependencies or nested Git metadata.");
      const name = `${relative}/${entry.name}`;
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile()) files.push(name);
      else throw new Error("Runtime candidates must not contain symbolic links or special entries.");
    }
  }
  for (const name of ["client", "server", "shared"]) await visit(name);
  return files.sort();
}

export async function runtimeFingerprint(directory, expectedFiles) {
  const actual = await runtimeFiles(directory);
  if (JSON.stringify(actual) !== JSON.stringify(expectedFiles)) throw new Error("Candidate runtime file set differs from the source manifest.");
  const hash = createHash("sha256");
  for (const name of actual) {
    const bytes = await readFile(join(directory, name));
    hash.update(JSON.stringify([name, bytes.length])); hash.update(bytes);
  }
  return hash.digest("hex");
}

/** A nested node_modules can affect resolution too; an access failure is not absence. */
export async function assertCleanPackage(directory) {
  const exists = async path => { try { await lstat(path); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; } };
  for (let current = directory;; current = dirname(current)) {
    if (await exists(join(current, "node_modules"))) throw new Error("Clean-source acceptance found ancestor node_modules.");
    if (dirname(current) === current) break;
  }
  async function visit(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      if (entry.name === "node_modules") throw new Error("Clean-source acceptance found nested node_modules.");
      if (entry.isSymbolicLink()) throw new Error("Clean-source acceptance found a symbolic link.");
      if (entry.isDirectory()) await visit(join(path, entry.name));
      else if (!entry.isFile()) throw new Error("Clean-source acceptance found a special filesystem entry.");
    }
  }
  await visit(directory);
}

/** Own the process group, wait for close on abort, and never print child environments. */
export async function runOwned(file, args, { cwd, env, signal, inherit = false, timeoutMs = 180_000 } = {}) {
  signal?.throwIfAborted();
  const child = spawn(file, args, { cwd, env, detached: process.platform !== "win32", stdio: inherit ? "inherit" : ["ignore", "pipe", "ignore"] });
  const chunks = [];
  let outputBytes = 0, error, closed = false, killTimer;
  const terminate = () => {
    if (closed || !child.pid) return;
    const kill = kind => { try { if (process.platform === "win32") child.kill(kind); else process.kill(-child.pid, kind); } catch { /* only this owned group */ } };
    kill("SIGTERM");
    killTimer ??= setTimeout(() => { if (!closed) kill("SIGKILL"); }, 2_000);
  };
  const abort = () => { error ??= new Error("Source acceptance cancelled."); terminate(); };
  const timer = setTimeout(() => { error ??= new Error("Source acceptance child timed out."); terminate(); }, timeoutMs);
  const completion = new Promise(resolve => {
    child.once("error", reason => { error ??= reason; });
    child.once("close", (code, childSignal) => { closed = true; resolve({ code, signal: childSignal }); });
  });
  child.stdout?.on("data", bytes => {
    outputBytes += bytes.length;
    if (outputBytes > 2 * 1024 * 1024) { error ??= new Error("Source acceptance child exceeded its output limit."); terminate(); }
    else chunks.push(bytes);
  });
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  try { const outcome = await completion; if (error) throw error; return { ...outcome, stdout: Buffer.concat(chunks).toString("utf8") }; }
  finally { clearTimeout(timer); clearTimeout(killTimer); signal?.removeEventListener("abort", abort); }
}

export async function runCoreUi(sourceRoot, fixture, fixturePath, signal, environment = process.env) {
  const reportPath = join(fixture.output, "source-acceptance-report.private.json");
  const outcome = await runOwned(process.execPath, [join(sourceRoot, "node_modules/@playwright/test/cli.js"), "test", "--config", join(sourceRoot, "playwright.config.ts"), "tests/ui/source-control.spec.ts", "tests/ui/workflow-layout.spec.ts", "tests/ui/internationalization.spec.ts", "--grep", coreUiTitles.join("|"), "--reporter=line,json"], {
    cwd: sourceRoot, signal, inherit: true, timeoutMs: 450_000,
    env: { ...environment, PLAYWRIGHT_NO_COPY_PROMPT: "1", PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath, GITTREE_UI_FIXTURE: fixturePath, GITTREE_UI_OUTPUT_DIR: fixture.output },
  });
  const report = JSON.parse(await readFile(reportPath, "utf8"));
  const cases = [];
  const visit = suites => { for (const suite of suites ?? []) { for (const spec of suite.specs ?? []) for (const test of spec.tests ?? []) cases.push({ title: spec.title, expectedStatus: test.expectedStatus, status: test.results?.at(-1)?.status, attempts: test.results?.length }); visit(suite.suites); } };
  visit(report.suites);
  const passed = cases.length === coreUiTitles.length && cases.every(test => coreUiTitles.includes(test.title) && test.expectedStatus === "passed" && test.status === "passed" && test.attempts === 1) && new Set(cases.map(test => test.title)).size === coreUiTitles.length;
  return { uiExit: outcome.code, uiSignal: outcome.signal, passed, cases };
}
