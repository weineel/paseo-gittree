import { expectLog, showLogs, focusPluginPanel, expectWorkflowCompleted } from "./host-helpers.ts";
import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { createAuthenticatedGitTransport } from "./auth-transport.ts";
import { loadFixture } from "./fixture.ts";
import { closeWorkflowMenu, createUiRepository, gitInFixture, openRealGitTree, openWorkflowMenu, selectUiRepository } from "./host-helpers.ts";
import { jobSnapshotSchema } from "../../shared/jobs.ts";

const execute = promisify(execFile);
type LocalStatus = { localDaemon: string; pid: number | null; listen: string | null; daemonVersion?: string; serverId?: string };

test("real daemon restarts restore read subscriptions and drafts without replaying an interrupted authenticated publish", async ({ page }) => {
  // Two actual process restarts have explicit readiness/recovery deadlines.
  test.setTimeout(300_000);
  const fixture = loadFixture();
  const root = await realpath(fixture.root), home = await realpath(fixture.home);
  expect(dirname(root)).toBe(await realpath("/tmp"));
  expect(basename(root).startsWith("paseo-gittree-ui-")).toBe(true);
  expect(home).toBe(join(root, "daemon-home"));
  const origin = new URL(fixture.baseURL);
  expect(origin.protocol).toBe("http:");
  expect(origin.hostname).toBe("127.0.0.1");
  const cli = process.env.GITTREE_PASEO_CLI ?? "paseo";
  // The observer helper disables optional Git locks. Do not inject that
  // observer-only setting into the daemon process restarted by this test.
  const environment: NodeJS.ProcessEnv = { ...process.env, PASEO_HOME: home };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_INTERNAL_SUPER_PREFIX"]) delete environment[key];
  for (const key of ["PASEO_LISTEN", "PASEO_WEB_UI_ENABLED", "PASEO_WEB_UI_DIST_DIR", "PASEO_RELAY_ENABLED", "PASEO_HOST"]) delete environment[key];
  const configPath = join(home, "config.json");
  const configHash = createHash("sha256").update(await readFile(configPath)).digest("hex");
  const cliCall = async (args: string[], timeout = 20_000) => {
    try { return (await execute(cli, args, { env: environment, timeout, maxBuffer: 2 * 1024 * 1024 })).stdout; }
    catch { throw new Error(`The isolated daemon CLI ${args.slice(0, 2).join(" ")} command failed; inspect this private fixture home.`); }
  };
  expect((await cliCall(["--version"])).trim()).toBe("0.18.2");
  const help = await cliCall(["daemon", "start", "--help"]);
  expect(help.includes("--home") && help.includes("persistent configuration")).toBe(true);
  const status = async (): Promise<LocalStatus> => {
    try { return JSON.parse(await cliCall(["status", "--home", home, "--json"])); }
    catch { throw new Error("The private daemon did not return its documented status JSON."); }
  };
  const initial = await status();
  expect(initial.localDaemon).toBe("running");
  expect(initial.daemonVersion).toBe("0.18.2");
  expect(initial.serverId).toBe(fixture.serverId);
  expect(initial.pid).not.toBeNull();
  expect(String(initial.listen).includes(origin.host)).toBe(true);
  const pids = [initial.pid!];
  const stop = async () => {
    await cliCall(["daemon", "stop", "--home", home, "--timeout", "20", "--json"], 30_000);
    await expect.poll(async () => { const value = await status(); return value.localDaemon === "stopped" && value.pid === null; }, { timeout: 25_000, intervals: [250, 500, 1000] }).toBe(true);
  };
  const start = async () => {
    // daemon start is the documented local managed operation. --home selects
    // only this fixture; its existing config retains its port and bundled app.
    await cliCall(["daemon", "start", "--home", home, "--timeout", "45"], 55_000);
    await expect.poll(async () => { const value = await status(); return value.localDaemon === "running" && value.daemonVersion === "0.18.2"; }, { timeout: 45_000, intervals: [250, 500, 1000] }).toBe(true);
    const value = await status();
    expect(value.serverId).toBe(fixture.serverId);
    expect(value.listen).toBe(initial.listen);
    expect(pids.includes(value.pid!)).toBe(false);
    pids.push(value.pid!);
    expect(createHash("sha256").update(await readFile(configPath)).digest("hex")).toBe(configHash);
  };

  const repository = await createUiRepository(fixture, "reconnection-ui");
  const transport = await createAuthenticatedGitTransport(fixture, "reconnection-git-transport");
  const git = (...args: string[]) => gitInFixture(fixture, repository.path, ...args);
  const path = join(repository.path, "marker.txt");
  await writeFile(path, "RECONNECTION_INDEX_BASE\n");
  await git("add", "--", "marker.txt");
  await git("commit", "--quiet", "--message", "Reconnection UI base");
  await git("config", "http.sslCAInfo", transport.certificate);
  await git("config", "http.sslVerify", "true");
  await git("config", "credential.helper", "");
  await git("remote", "add", "tls-reconnection", transport.url);
  await writeFile(path, "ONLINE_BEFORE_DAEMON_RESTART\n");
  const head = (await git("rev-parse", "HEAD")).trim(), index = await git("show", ":marker.txt");
  const marker = `OFFLINE_MARKER_${randomUUID()}`;
  const markerAfterAuth = `AUTH_RESTART_MARKER_${randomUUID()}`;
  const panel = page.getByTestId("gittree-panel");
  const workflow = page.getByTestId(`gittree-workflow-${repository.id}`);
  const message = workflow.getByRole("textbox", { name: "Commit message", exact: true });
  const diff = page.getByTestId("gittree-diff");
  const auth = page.getByTestId("gittree-auth-prompt"), answer = auth.getByTestId("gittree-auth-answer");
  const completed: string[] = [];
  let phase = "setup", firstTicket = "", receivedCredential = false, expiredJobObserved = false;
  let networkOfflineClosedSocket = false, recoveryBranch = "not-run", unknownBusyPreserved = false;
  let socketCloseEvents = 0;
  const liveSockets = new Set<{ isClosed(): boolean }>();
  let firstCycleAutomaticRuns = -1, secondCycleAutomaticRuns = -1;
  let homeInspection: { files: number; leaked: boolean } | null = null;
  const writes: Array<{ phase: string; elapsedMs: number }> = [];
  const watches: Array<{ phase: string; id: string; elapsedMs: number }> = [];
  const scanWatches: Array<{ phase: string; elapsedMs: number }> = [];
  const jobs: Array<{ phase: string; status: string; authKind: string | null }> = [];
  const runRequests = new Set<string>();
  const jobWatchRequests = new Map<string, string>();
  const jobSubscriptions = new Map<string, string>();
  const startTime = performance.now();
  const elapsed = () => Math.round(performance.now() - startTime);
  page.on("websocket", socket => {
    const endpoint = new URL(socket.url());
    if (endpoint.port !== origin.port || !["127.0.0.1", "localhost", "::1", "[::1]"].includes(endpoint.hostname)) return;
    liveSockets.add(socket);
    socket.on("close", () => { liveSockets.delete(socket); socketCloseEvents++; });
    const inspect = (payload: string | Buffer, direction: "sent" | "received") => {
      const raw = typeof payload === "string" ? payload : payload.toString();
      if (direction === "received" && transport.containsCredential(raw)) receivedCredential = true;
      const visit = (value: unknown, depth: number) => {
        if (!value || depth > 12) return;
        if (typeof value === "string") {
          if (/^[\[{]/.test(value)) { try { visit(JSON.parse(value), depth + 1); } catch {} }
        } else if (Array.isArray(value)) value.forEach(item => visit(item, depth + 1));
        else if (typeof value === "object") {
          const item = value as Record<string, unknown>;
          const input = item.input as { repositoryId?: string; workspaceId?: string; ticket?: { id?: string } | null } | undefined;
          if (direction === "sent" && item.type === "plugin.rpc.invoke.request" && item.method === "workflows.run" && input?.repositoryId === repository.id && typeof item.requestId === "string") {
            runRequests.add(item.requestId); writes.push({ phase, elapsedMs: elapsed() });
          }
          if (direction === "received" && item.type === "plugin.rpc.invoke.response") {
            const response = item.payload as { requestId?: string; output?: { id?: string } } | undefined;
            if (!firstTicket && runRequests.has(response?.requestId ?? "") && response?.output?.id) firstTicket = response.output.id;
          }
          if (direction === "sent" && item.type === "plugin.rpc.subscribe.request") {
            if (item.method === "jobs.watch" && input?.ticket?.id) {
              watches.push({ phase, id: input.ticket.id, elapsedMs: elapsed() });
              if (typeof item.requestId === "string") jobWatchRequests.set(item.requestId, input.ticket.id);
            }
            if (item.method === "workspace.watch" && input?.workspaceId === fixture.workspaceId) scanWatches.push({ phase, elapsedMs: elapsed() });
          }
          if (direction === "received") {
            const response = item.payload as { requestId?: string; subscriptionId?: string; error?: string } | undefined;
            if (item.type === "plugin.rpc.subscribe.response" && response?.subscriptionId && response.requestId) {
              const id = jobWatchRequests.get(response.requestId);
              if (id) jobSubscriptions.set(response.subscriptionId, id);
            }
            const errorOwner = item.type === "plugin.rpc.closed" ? jobSubscriptions.get(response?.subscriptionId ?? "") : item.type === "rpc_error" ? jobWatchRequests.get(response?.requestId ?? "") : undefined;
            if (firstTicket && errorOwner === firstTicket && /Git operation is unavailable or access is denied/.test(response?.error ?? "")) expiredJobObserved = true;
            const snapshot = jobSnapshotSchema.safeParse(value);
            if (snapshot.success && snapshot.data.id === firstTicket) jobs.push({ phase, status: snapshot.data.status, authKind: snapshot.data.authPrompt?.kind ?? null });
          }
          Object.values(item).forEach(child => visit(child, depth + 1));
        }
      };
      try { visit(JSON.parse(raw), 0); } catch {}
    };
    socket.on("framesent", frame => inspect(frame.payload, "sent"));
    socket.on("framereceived", frame => inspect(frame.payload, "received"));
  });
  const step = async (name: string, work: () => Promise<void>) => { phase = name; console.log(`Reconnection step: ${name}`); await test.step(name, work); completed.push(name); };
  const draft = "RECONNECTION_COMMIT_DRAFT_MUST_STAY";
  const inputAnswer = async (value: string, submit: boolean) => {
    await answer.focus();
    const nativeInput = await page.context().newCDPSession(page);
    try { await nativeInput.send("Input.insertText", { text: value }); }
    finally { await nativeInput.detach(); }
    expect(await answer.evaluate((node: HTMLInputElement) => node.value.length)).toBe(value.length);
    if (submit) await auth.getByRole("button", { name: "Submit authentication answer", exact: true }).click();
  };
  const publish = async () => {
    const menu = await openWorkflowMenu(page, repository.id, "Remote operations");
    await menu.getByRole("radio", { name: "tls-reconnection", exact: true }).click();
    await menu.getByRole("button", { name: "Publish branch…", exact: true }).click();
    await page.getByTestId(`gittree-workflow-review-${repository.id}`).getByRole("button", { name: "Confirm operation", exact: true }).click();
    await expect(auth).toBeVisible();
  };

  try {
    await step("restarts the isolated daemon and automatically re-reads an offline marker while preserving the draft", async () => {
      await openRealGitTree(page, fixture);
      const card = await selectUiRepository(page, repository);
      await message.fill(draft);
      await expectLog(page, /Watching local changes/);
      await card.getByTestId(`gittree-file-${JSON.stringify([repository.id, "worktree", "file", "marker.txt"])}`).getByRole("button", { name: /^Open diff:/ }).click();
      await expect(diff).toContainText("ONLINE_BEFORE_DAEMON_RESTART");
      const before = writes.length;
      await stop();
      await expect(workflow.getByRole("button", { name: "More Git actions", exact: true, includeHidden: true })).toBeDisabled();
      // The SCM tab is retained in the background while the independent Diff
      // tab shows the user-facing reconnection state.
      await expect(panel.getByText(/Connecting or reconnecting/)).toHaveCount(0);
      await expect(diff.getByText("ONLINE_BEFORE_DAEMON_RESTART", { exact: true })).toBeVisible();
      await expect(diff.getByRole("button", { name: "Stage file", exact: true })).toBeDisabled();
      await writeFile(path, `${marker}\n`);
      await start();
      // No Refresh or page reload: only CLI process control and direct fixture IO.
      await expect(diff).toContainText(marker, { timeout: 45_000 });
      firstCycleAutomaticRuns = writes.length - before;
      expect(firstCycleAutomaticRuns).toBe(0);
      expect(await git("show", ":marker.txt")).toBe(index);
      expect((await git("rev-parse", "HEAD")).trim()).toBe(head);
      await diff.getByRole("button", { name: "Close diff", exact: true }).click();
      await expect(workflow.getByRole("button", { name: "More Git actions", exact: true })).toBeEnabled({ timeout: 45_000 });
      await expect(message).toHaveValue(draft);
    });

    await step("drops the old password prompt on daemon loss and observes the old job without replaying Publish", async () => {
      await publish();
      await expect(answer).toHaveJSProperty("type", "text");
      await inputAnswer(transport.username(), true);
      await expect(answer).toHaveAttribute("type", "password");
      await inputAnswer(transport.password(), false);
      expect(firstTicket.length > 0).toBe(true);
      const priorWatches = watches.filter(value => value.id === firstTicket).length;
      const before = writes.length;
      // A real browser network transition should close its actual transport;
      // do not assume setOffline alone did so or fabricate a terminal event.
      expect(liveSockets.size).toBeGreaterThan(0);
      await page.context().setOffline(true);
      try {
        await expect.poll(() => liveSockets.size, { timeout: 5000, intervals: [100, 250, 500] }).toBe(0);
        networkOfflineClosedSocket = true;
      } catch { await page.context().setOffline(false); }
      if (networkOfflineClosedSocket) {
        await expect(auth).toHaveCount(0);
        await expect(workflow.getByRole("button", { name: "Commit", exact: true })).toBeDisabled();
        await expect(workflow.getByRole("button", { name: "Cancel Git operation", exact: true })).toBeVisible();
      }
      await stop();
      await expect(auth).toHaveCount(0);
      await expect(workflow.getByRole("button", { name: "More Git actions", exact: true, includeHidden: true })).toBeDisabled();
      if (!jobs.some(value => value.status !== "running")) {
        await expect(workflow.getByRole("button", { name: "Commit", exact: true })).toBeDisabled();
        await expect(workflow.getByRole("button", { name: "Cancel Git operation", exact: true })).toBeVisible();
        unknownBusyPreserved = true;
      }
      await writeFile(path, `${markerAfterAuth}\n`);
      await start();
      await page.context().setOffline(false);
      await expect(workflow.getByRole("button", { name: "More Git actions", exact: true })).toBeEnabled({ timeout: 45_000 });
      await expect(workflow.getByRole("button", { name: "Commit", exact: true })).toBeEnabled({ timeout: 45_000 });
      await expect(workflow.getByRole("button", { name: "Cancel Git operation", exact: true })).toHaveCount(0);
      await expect(auth).toHaveCount(0);
      await expect(message).toHaveValue(draft);
      const terminalObserved = jobs.some(value => value.status !== "running");
      if (networkOfflineClosedSocket || !terminalObserved) {
        await expect.poll(() => watches.filter(value => value.id === firstTicket).length, { timeout: 45_000 }).toBeGreaterThan(priorWatches);
        expect(expiredJobObserved).toBe(true);
        recoveryBranch = "expired-old-ticket-observed-after-restart";
      } else recoveryBranch = "graceful-stop-delivered-terminal-before-disconnect";
      secondCycleAutomaticRuns = writes.length - before;
      expect(secondCycleAutomaticRuns).toBe(0);
      expect(await gitInFixture(fixture, transport.remote, "for-each-ref", "--format=%(refname)")).toBe("");
      expect(transport.counts.authenticated).toBe(0);
      expect(receivedCredential).toBe(false);
    });

    await step("publishes only after a new explicit user action and keeps credentials out of persistent state", async () => {
      await publish();
      await expect(answer).toHaveJSProperty("type", "text");
      expect(await answer.evaluate((node: HTMLInputElement) => node.value.length)).toBe(0);
      await inputAnswer(transport.username(), true);
      await expect(answer).toHaveAttribute("type", "password");
      expect(await answer.evaluate((node: HTMLInputElement) => node.value.length)).toBe(0);
      await inputAnswer(transport.password(), true);
      await expect(auth).toHaveCount(0);
      await expect.poll(async () => (await gitInFixture(fixture, transport.remote, "for-each-ref", "--format=%(objectname)", "refs/heads/main")).trim(), { timeout: 30_000 }).toBe(head);
      await expectWorkflowCompleted(page, workflow, repository.path);
      await expect(workflow.getByRole("button", { name: "More Git actions", exact: true })).toBeEnabled();
      await expect(message).toHaveValue(draft);
      expect(writes).toHaveLength(2);
      expect(await git("show", ":marker.txt")).toBe(index);
      expect(await readFile(path, "utf8")).toBe(`${markerAfterAuth}\n`);
      expect(receivedCredential).toBe(false);
      homeInspection = await transport.inspectHomeForCredentials();
      expect(homeInspection.leaked).toBe(false);
      await workflow.screenshot({ path: join(fixture.output, "reconnection-recovered.png"), animations: "disabled" });
    });
  } finally {
    // A failed assertion after stop must not take down later tests that share
    // this owned fixture; the harness still performs the final daemon cleanup.
    if ((await status()).localDaemon !== "running") await start();
    await page.context().setOffline(false).catch(() => {});
    await closeWorkflowMenu(page, repository.id).catch(() => {});
    await transport.close();
    await writeFile(join(fixture.output, "reconnection-ui-summary.json"), JSON.stringify({
      completed, sourceFingerprint: fixture.sourceFingerprint, hostVersion: fixture.daemonVersion, repository: repository.path,
      daemonPids: pids, verifiedRestarts: pids.length - 1, sameHomeAndPersistentConfig: pids.length === 3, configHash, startHelpVerified: true,
      firstCycleAutomaticRuns, secondCycleAutomaticRuns, workflowRunCount: writes.length,
      expiredJobObserved, oldJobWatchCount: watches.filter(value => value.id === firstTicket).length,
      networkOfflineClosedSocket, recoveryBranch, unknownBusyPreserved, socketCloseEvents,
      scanSubscriptionRequests: scanWatches, writeRequestPhases: writes, oldJobStates: jobs,
      receivedCredential, homeInspection, transportCounts: transport.counts,
      coverage: "Real installed local daemon stop/start against the same private home/config, real TLS Git backend, no manual Refresh/reload, no automatic write retry, no physical-phone or remote-daemon claim. No answers or raw network frames are saved.",
    }, null, 2), { mode: 0o600 });
  }
});
