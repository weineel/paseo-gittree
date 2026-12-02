import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createUiHost } from "./ui-host.mjs";
import { assertCleanPackage, cleanChildEnvironment, expectedRuntimeCount, runCoreUi, runOwned, runtimeFiles, runtimeFingerprint } from "./source-acceptance-helpers.mjs";

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const files = await runtimeFiles(sourceRoot), before = await runtimeFingerprint(sourceRoot, files);
const root = await realpath(await mkdtemp("/tmp/paseo-gittree-clean-package-"));
await chmod(root, 0o700);
const candidate = join(root, "plugin"), privateHome = join(root, "empty-home");
await mkdir(candidate); await mkdir(privateHome, { mode: 0o700 });
async function copyEntry(from, to) {
  const entry = await lstat(from);
  if (entry.isFile()) { await mkdir(dirname(to), { recursive: true }); await copyFile(from, to); }
  else if (entry.isDirectory()) {
    await mkdir(to, { recursive: true });
    for (const name of await readdir(from)) {
      if (name === "node_modules" || name === ".git") throw new Error("Clean package support files contain development dependencies or Git metadata.");
      await copyEntry(join(from, name), join(to, name));
    }
  } else throw new Error("Clean package support files must not contain symbolic links or special entries.");
}
for (const path of [...files, "README.md", "README.zh-CN.md", "OVERVIEW.md", "OVERVIEW.zh-CN.md", "LICENSE", "THIRD_PARTY_NOTICES.md"]) await copyEntry(join(sourceRoot, path), join(candidate, path));
try { await lstat(join(sourceRoot, "assets")); await copyEntry(join(sourceRoot, "assets"), join(candidate, "assets")); }
catch (error) { if (error.code !== "ENOENT") throw error; }
await assertCleanPackage(candidate);
if (await runtimeFingerprint(candidate, files) !== before || await runtimeFingerprint(sourceRoot, files) !== before) throw new Error("Candidate changed during its clean-directory copy.");
let host, result;
const environment = cleanChildEnvironment(privateHome);
const controller = new AbortController(), preparingHost = new AbortController();
const interrupt = () => { controller.abort(); if (!host) preparingHost.abort(); };
process.once("SIGINT", interrupt); process.once("SIGTERM", interrupt);
try {
  host = await createUiHost({ signal: preparingHost.signal, installSource: candidate, environment });
  controller.signal.throwIfAborted();
  const { fixture } = host, cli = process.env.GITTREE_PASEO_CLI ?? "paseo";
  const outcome = await runOwned(cli, ["plugin", "ls", "--home", fixture.home, "--json"], { env: { ...environment, PASEO_HOME: fixture.home }, signal: controller.signal });
  if (outcome.code !== 0) throw new Error("Could not inspect the isolated clean-package installation.");
  const listed = JSON.parse(outcome.stdout), plugin = (Array.isArray(listed) ? listed : listed.plugins ?? []).find(plugin => plugin.id === "paseo-gittree");
  if (plugin?.status !== "running" || !plugin.path || await realpath(plugin.path) !== candidate) throw new Error("The real host did not run the clean-directory candidate.");
  const ui = await runCoreUi(sourceRoot, fixture, host.fixturePath, controller.signal, environment);
  controller.signal.throwIfAborted(); await assertCleanPackage(candidate);
  const after = await runtimeFingerprint(sourceRoot, files), cleanAfter = await runtimeFingerprint(candidate, files);
  result = { before, after, cleanAfter, unchanged: before === after && before === cleanAfter, runtimeFiles: expectedRuntimeCount, developmentPluginPrewarmed: false, sourceKind: "fresh private directory without node_modules or ancestor development dependencies", hostVersion: fixture.daemonVersion, ...ui };
  if (ui.uiExit !== 0 || !ui.passed || !result.unchanged) throw new Error("Clean-package UI verification failed, skipped a target, or its source changed.");
} finally {
  try { await host?.cleanup(); }
  finally { process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", interrupt); }
}
if (result && host) {
  result.cleanup = JSON.parse(await readFile(join(host.fixture.output, "cleanup.json"), "utf8"));
  await writeFile(join(host.fixture.output, "clean-package-summary.json"), JSON.stringify(result, null, 2), { mode: 0o600 });
  console.log(`Clean-package evidence: ${host.fixture.output}`);
}
