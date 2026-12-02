import { chmod, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createUiHost } from "./ui-host.mjs";
import { assertCleanPackage, cleanChildEnvironment, expectedRuntimeCount, runCoreUi, runOwned, runtimeFiles, runtimeFingerprint } from "./source-acceptance-helpers.mjs";

// Direct fixed Git delivery acceptance; never a marketplace-install claim.
const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const commit = process.env.GITTREE_PUBLIC_COMMIT;
if (!commit || !/^[a-f0-9]{40}$/.test(commit)) throw new Error("Set GITTREE_PUBLIC_COMMIT to the published, reviewed 40-hex candidate.");
const remote = "https://github.com/weineel/paseo-gittree.git";
const root = await realpath(await mkdtemp("/tmp/paseo-gittree-public-source-"));
await chmod(root, 0o700);
const privateHome = join(root, "empty-home"), checkout = join(root, "anonymous-checkout");
await mkdir(privateHome, { mode: 0o700 });
const gitEnvironment = cleanChildEnvironment(privateHome);
const controller = new AbortController(), preparingHost = new AbortController();
let host, result;
// Once prepared, wait for the owned test process to stop before cleaning its daemon.
const interrupt = () => { controller.abort(); if (!host) preparingHost.abort(); };
process.once("SIGINT", interrupt); process.once("SIGTERM", interrupt);
const git = async (...args) => {
  const outcome = await runOwned("git", ["-c", "credential.helper=", "-c", "core.askPass=", "-c", "core.hooksPath=/dev/null", ...args], { cwd: privateHome, env: gitEnvironment, signal: controller.signal });
  if (outcome.code !== 0) throw new Error("Anonymous public Git fetch or revision verification failed. Verify the public repository and fixed commit.");
  return outcome.stdout.trim();
};
try {
  const files = await runtimeFiles(sourceRoot), before = await runtimeFingerprint(sourceRoot, files);
  await git("clone", "--quiet", "--no-checkout", "--template=", "--", remote, checkout);
  await git("-C", checkout, "checkout", "--quiet", "--detach", commit);
  const fetchedCommit = await git("-C", checkout, "rev-parse", "HEAD");
  const fetchedTree = await git("-C", checkout, "rev-parse", "HEAD^{tree}");
  const fetchedFingerprint = await runtimeFingerprint(checkout, files);
  await assertCleanPackage(checkout);
  if (fetchedCommit !== commit || fetchedFingerprint !== before) throw new Error("The anonymous public checkout does not match the frozen runtime candidate.");
  controller.signal.throwIfAborted();
  // The direct source is the first plugin ever installed in this private home.
  host = await createUiHost({ signal: preparingHost.signal, installSource: `git:${remote}`, installRef: commit, environment: gitEnvironment });
  controller.signal.throwIfAborted();
  const { fixture } = host;
  const cli = process.env.GITTREE_PASEO_CLI ?? "paseo";
  const command = async (...args) => {
    const outcome = await runOwned(cli, [...args, "--home", fixture.home, "--json"], { env: { ...gitEnvironment, PASEO_HOME: fixture.home }, signal: controller.signal });
    if (outcome.code !== 0) throw new Error("The isolated fixed-source CLI check failed.");
    return JSON.parse(outcome.stdout);
  };
  const installed = async () => {
    const listed = await command("plugin", "ls");
    const plugin = (Array.isArray(listed) ? listed : listed.plugins ?? []).find(entry => entry.id === "paseo-gittree");
    const identity = plugin?.installation?.identity;
    if (plugin?.status !== "running" || identity?.kind !== "git" || identity.registry || identity.remote?.replace(/\.git$/, "") !== remote.replace(/\.git$/, "") || ![undefined, ".", ""].includes(identity.pluginPath) || plugin.installation.currentRevision !== commit || !isAbsolute(plugin.path ?? "")) throw new Error("The real host did not start the expected direct fixed Git source.");
    const path = await realpath(plugin.path), home = await realpath(fixture.home), suffix = relative(home, path);
    if (!suffix || isAbsolute(suffix) || suffix === ".." || suffix.startsWith(`..${sep}`)) throw new Error("The managed installation escaped its private daemon home.");
    await assertCleanPackage(path);
    return path;
  };
  const installedPath = await installed(), installedBefore = await runtimeFingerprint(installedPath, files);
  if (installedBefore !== before) throw new Error("The host-managed checkout differs from the frozen candidate.");
  const ui = await runCoreUi(sourceRoot, fixture, host.fixturePath, controller.signal, gitEnvironment);
  controller.signal.throwIfAborted();
  if (await installed() !== installedPath) throw new Error("The managed plugin path changed during UI acceptance.");
  await assertCleanPackage(checkout);
  const after = await runtimeFingerprint(sourceRoot, files), installedAfter = await runtimeFingerprint(installedPath, files), fetchedAfter = await runtimeFingerprint(checkout, files);
  const unchanged = [after, installedBefore, installedAfter, fetchedAfter].every(value => value === before);
  result = { remote, commit, fetchedCommit, fetchedTree, before, fetchedFingerprint, installedBefore, after, installedAfter, fetchedAfter, unchanged, runtimeFiles: expectedRuntimeCount, anonymousFetch: true, cleanCheckoutsWithoutNodeModules: true, developmentPluginPrewarmed: false, sourceKind: "direct fixed Git source, not a marketplace installation", hostVersion: fixture.daemonVersion, ...ui };
  if (ui.uiExit !== 0 || !ui.passed || !unchanged) throw new Error("Public-source UI verification failed, skipped a target, or its source changed.");
} finally {
  try { await host?.cleanup(); }
  finally { process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", interrupt); }
}
// Publish a success summary only after cleanup itself has verified stopped/pid=null.
if (result && host) {
  result.cleanup = JSON.parse(await readFile(join(host.fixture.output, "cleanup.json"), "utf8"));
  await writeFile(join(host.fixture.output, "public-source-summary.json"), JSON.stringify(result, null, 2), { mode: 0o600 });
  console.log(`Public-source evidence: ${host.fixture.output}`);
}
