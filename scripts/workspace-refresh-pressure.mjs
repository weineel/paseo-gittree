import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Start the Git load when the measured browser has its foreground workspace.
// Concurrent Chrome startup has a separate failure mode before any plugin action.
const cwd = fileURLToPath(new URL("../", import.meta.url));
const output = await mkdtemp(join(tmpdir(), "gittree-refresh-pressure-"));
const workloads = {};
const completions = [];
console.log(`Pressure evidence: ${output}`);

function start(name, command, environment, readyText) {
  const log = createWriteStream(join(output, `${name}.log`), { mode: 0o600 });
  const record = workloads[name] = { command, startMs: Date.now() };
  const child = spawn(command[0], command.slice(1), { cwd, env: { ...process.env, ...environment }, stdio: ["ignore", "pipe", "pipe"] });
  let resolveReady;
  const ready = new Promise(resolve => { resolveReady = resolve; });
  let tail = "";
  child.stdout.on("data", chunk => {
    log.write(chunk);
    if (readyText && !record.readyMs) {
      tail = (tail + chunk.toString()).slice(-16384);
      if (tail.includes(readyText)) {
        record.readyMs = Date.now();
        console.log(`${name} ready`);
        resolveReady(true);
      }
    }
  });
  child.stderr.on("data", chunk => log.write(chunk));
  child.on("error", error => log.write(String(error)));
  completions.push(new Promise(resolve => child.on("close", (code, signal) => {
    Object.assign(record, { endMs: Date.now(), exit: code, signal });
    resolveReady(false);
    log.end(resolve);
  })));
  return ready;
}

const host = [process.execPath, "scripts/ui-host.mjs"];
const functionalReady = await start("stress-functional", host, { GITTREE_PERFORMANCE: "0" }, "Authentication step: configures");
if (functionalReady) {
  const warm = await start("stress-perf", [...host, "tests/ui/performance.spec.ts"], { GITTREE_PERFORMANCE: "1", GITTREE_REFRESH_TRACE: "1" }, "Warm workspace ready for 100 saves");
  if (warm) start("stress-git", ["npm", "test"], {});
}
await Promise.all(completions);
await writeFile(join(output, "pressure-workloads.json"), JSON.stringify(workloads, null, 2) + "\n");
console.log(JSON.stringify(workloads));
if (Object.keys(workloads).length !== 3 || Object.values(workloads).some(job => job.exit !== 0)) process.exitCode = 1;
