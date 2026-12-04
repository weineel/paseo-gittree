import { measureWorkspacePerformance } from "../tests/ui/workspace-performance.ts";
import { chromium, expect as baseExpect, type Locator, type Page } from "@playwright/test";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createUiRepository, gitInFixture, showLogs, expectWorkflowCompleted, type UiHostFixture } from "../tests/ui/host-helpers.ts";
import { createHistoryUiFixture } from "../tests/ui/history-fixture.ts";
import { createAuthenticatedGitTransport } from "../tests/ui/auth-transport.ts";

const execute = promisify(execFile);
process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
const expect = baseExpect.configure({ timeout: 15_000 });
const sourceRoot = resolve(process.env.GITTREE_DESKTOP_SOURCE_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const expected = process.env.GITTREE_DESKTOP_EXPECTED_FINGERPRINT;
const home = process.env.GITTREE_DESKTOP_HOME ?? "/tmp/gittree-host-home";
const cdp = process.env.GITTREE_DESKTOP_CDP ?? "http://127.0.0.1:9394";
const listen = process.env.GITTREE_DESKTOP_LISTEN ?? "127.0.0.1:6793";
const profile = process.env.GITTREE_DESKTOP_PROFILE ?? "/tmp/gittree-desktop-data";
const cli = "/Applications/Paseo.app/Contents/Resources/bin/paseo";
async function fingerprint() {
  const files = ["paseo-plugin.json", "package.json", "package-lock.json", "index.client.tsx", "index.server.ts"];
  const visit = async (directory: string) => { for (const entry of await readdir(join(sourceRoot, directory), { withFileTypes: true })) { const path = `${directory}/${entry.name}`; if (entry.isDirectory()) await visit(path); else if (entry.isFile()) files.push(path); } };
  for (const directory of ["client", "server", "shared"]) await visit(directory);
  const hash = createHash("sha256"); for (const path of files.sort()) { const content = await readFile(join(sourceRoot, path)); hash.update(JSON.stringify([path, content.length])); hash.update(content); } return hash.digest("hex");
}
const command = async (...args: string[]) => JSON.parse((await execute(cli, [...args, "--home", home, "--json"], { timeout: 30_000, maxBuffer: 2 * 1024 * 1024 })).stdout);

// These standalone helpers deliberately use this file's configured 15-second
// expect. The test runner's project config does not apply to a direct Node run.
async function selectUiRepository(page: Page, repository: { id: string; path: string }) {
  const panel = page.getByTestId("gittree-panel"), checkbox = panel.getByRole("checkbox", { name: repository.path, exact: true });
  const opened = !await checkbox.isVisible();
  if (opened) await panel.getByRole("button", { name: "Repositories", exact: true }).click();
  await expect(checkbox).toBeVisible();
  if (await checkbox.getAttribute("aria-checked") !== "true") await checkbox.click();
  if (opened) await panel.getByRole("button", { name: "Repositories", exact: true }).click();
  const card = panel.getByTestId(`gittree-repository-${repository.id}`); await expect(card).toBeVisible(); return card;
}
async function closeWorkflowMenu(page: Page, id: string) {
  const menu = page.getByTestId(`gittree-workflow-menu-${id}`);
  if (await menu.isVisible()) { await page.keyboard.press("Escape"); await expect(menu).toHaveCount(0); }
}
async function openWorkflowMenu(page: Page, id: string, category: string) {
  await closeWorkflowMenu(page, id);
  const workflow = page.getByTestId(`gittree-workflow-${id}`);
  await expect(workflow.getByRole("button", { name: "More Git actions", exact: true })).toBeEnabled();
  await workflow.getByRole("button", { name: "More Git actions", exact: true }).click();
  const menu = page.getByTestId(`gittree-workflow-menu-${id}`);
  await menu.getByRole("button", { name: category, exact: true }).click(); await expect(menu).toBeVisible();
  await expect(workflow.getByRole("button", { name: "More Git actions", exact: true, includeHidden: true })).toBeEnabled();
  await expect.poll(() => menu.evaluate(node => { let opacity = 1; for (let current: Element | null = node; current; current = current.parentElement) opacity *= Number(getComputedStyle(current).opacity); return opacity; })).toBeGreaterThanOrEqual(0.999);
  return menu;
}
async function foreground(target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await expect.poll(() => target.evaluate(node => {
    const box = node.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
    return box.width > 0 && box.height > 0 && node.contains(document.elementFromPoint(x, y));
  })).toBe(true);
}
const nativeResizeAttempts: Array<{ width: number; height: number; method: string; succeeded: boolean; reason?: string }> = [];
/** Resize the owned native window, never a simulated browser viewport. */
async function nativeWindowSize(page: Page, width: number, height: number) {
  const port = new URL(cdp).port;
  if (!/^\d+$/.test(port) || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)) throw new Error("Invalid dedicated native-window dimensions.");
  const pids = (await execute("lsof", ["-t", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN"])).stdout.trim().split("\n");
  if (pids.length !== 1 || !/^\d+$/.test(pids[0]!)) throw new Error("The dedicated native CDP listener is ambiguous.");
  const pid = pids[0]!, actual = (await execute("ps", ["-p", pid, "-o", "command="])).stdout;
  const files = (await execute("lsof", ["-p", pid, "-Fn"])).stdout;
  if (!actual.includes(`/Applications/Paseo.app/Contents/MacOS/Paseo --remote-debugging-port=${port}`) || !files.includes(`${await realpath(profile)}/`)) throw new Error("Native window no longer belongs to the dedicated profile.");
  // Chromium's native window API needs no macOS Accessibility permission.
  // Some Electron builds omit it; only then use the main inspector belonging
  // to this same dedicated PID, never an unrelated application or viewport.
  const client = await page.context().newCDPSession(page);
  try {
    const target = await client.send("Target.getTargetInfo");
    const window = await client.send("Browser.getWindowForTarget", { targetId: target.targetInfo.targetId });
    await client.send("Browser.setWindowBounds", { windowId: window.windowId, bounds: { windowState: "normal" } });
    await client.send("Browser.setWindowBounds", { windowId: window.windowId, bounds: { width, height } });
    const actual = await client.send("Browser.getWindowBounds", { windowId: window.windowId });
    if (actual.bounds.width !== width || actual.bounds.height !== height) throw new Error("Native CDP window bounds did not match the requested dimensions.");
    nativeResizeAttempts.push({ width, height, method: "Browser.setWindowBounds", succeeded: true }); return true;
  } catch (error) {
    nativeResizeAttempts.push({ width, height, method: "Browser.setWindowBounds", succeeded: false, reason: error instanceof Error ? error.message : String(error) });
  } finally { await client.detach(); }
  const endpoint = process.env.GITTREE_DESKTOP_INSPECTOR;
  if (!endpoint) return false;
  const inspector = new URL(endpoint);
  if (inspector.protocol !== "http:" || inspector.hostname !== "127.0.0.1" || !/^\d+$/.test(inspector.port)) throw new Error("Main inspector must be a dedicated loopback endpoint.");
  try {
    const inspectorPids = (await execute("lsof", ["-t", "-nP", `-iTCP:${inspector.port}`, "-sTCP:LISTEN"])).stdout.trim().split("\n");
    if (inspectorPids.length !== 1 || inspectorPids[0] !== pid || !actual.includes(`--inspect=127.0.0.1:${inspector.port}`)) throw new Error("Main inspector is not owned by the verified native Desktop PID.");
    const response = await fetch(`${inspector.origin}/json/list`);
    const targets: Array<{ type: string; webSocketDebuggerUrl: string }> = await response.json();
    if (targets.length !== 1 || targets[0]!.type !== "node") throw new Error("Dedicated main inspector target is ambiguous.");
    const socketUrl = new URL(targets[0]!.webSocketDebuggerUrl);
    if (socketUrl.protocol !== "ws:" || socketUrl.hostname !== "127.0.0.1" || socketUrl.port !== inspector.port) throw new Error("Main inspector websocket left its verified loopback endpoint.");
    const socket = new WebSocket(socketUrl);
    try {
      await new Promise<void>((done, reject) => {
        const deadline = setTimeout(() => reject(new Error("Native main inspector resize timed out.")), 10_000);
        const finish = (error?: Error) => { clearTimeout(deadline); if (error) reject(error); else done(); };
        socket.addEventListener("error", () => finish(new Error("Dedicated main inspector connection failed.")), { once: true });
        socket.addEventListener("open", () => socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: `(() => { const { BrowserWindow } = process.getBuiltinModule('module').createRequire(process.execPath)('electron'); const windows = BrowserWindow.getAllWindows().filter(window => window.webContents.getURL().startsWith('paseo://app')); if (windows.length !== 1) throw new Error('Native window scope is ambiguous'); windows[0].setSize(${width}, ${height}); return windows[0].getSize(); })()`, returnByValue: true } })), { once: true });
        socket.addEventListener("message", event => {
          const message = JSON.parse(String(event.data)); if (message.id !== 1) return;
          if (message.error || message.result?.exceptionDetails) { finish(new Error("Dedicated Electron BrowserWindow.setSize was unavailable.")); return; }
          const size = message.result?.result?.value;
          if (!Array.isArray(size) || size[0] !== width || size[1] !== height) { finish(new Error("Native Electron window size did not match the requested dimensions.")); return; }
          finish();
        });
      });
    } finally { socket.close(); }
    nativeResizeAttempts.push({ width, height, method: "Electron BrowserWindow.setSize", succeeded: true }); return true;
  } catch (error) {
    nativeResizeAttempts.push({ width, height, method: "Electron BrowserWindow.setSize", succeeded: false, reason: error instanceof Error ? error.message : String(error) }); return false;
  }
}

async function main() {
  if (!expected || !/^[a-f0-9]{64}$/.test(expected)) throw new Error("Set the explicitly frozen GITTREE_DESKTOP_EXPECTED_FINGERPRINT.");
  if (!home.startsWith("/tmp/") && !home.startsWith("/private/tmp/")) throw new Error("Desktop acceptance must use an explicit private temporary daemon home.");
  const before = await fingerprint(); if (before !== expected) throw new Error(`Desktop source moved before acceptance: ${before}`);
  const requestedRoot = process.env.GITTREE_DESKTOP_RUN_ROOT;
  if (requestedRoot && !requestedRoot.startsWith("/private/tmp/paseo-gittree-desktop-host-") && !requestedRoot.startsWith("/tmp/paseo-gittree-desktop-host-")) throw new Error("Requested Desktop run root is outside its private host scope.");
  const root = requestedRoot ? await realpath(await mkdir(requestedRoot, { mode: 0o700 }).then(() => requestedRoot)) : await realpath(await mkdtemp("/tmp/paseo-gittree-desktop-acceptance-")); await chmod(root, 0o700);
  const output = join(root, "artifacts"), workspace = join(root, "workspace"); await mkdir(output); await mkdir(workspace);
  const status = await command("status"); if (status.daemonVersion !== "0.18.2" || status.localDaemon !== "running" || status.listen !== listen) throw new Error("Expected existing isolated Paseo 0.18.2 daemon at its verified port.");
  const title = `GitTree Desktop acceptance ${root.split("-").at(-1)}`;
  const created = await command("workspace", "create", "--isolation", "local", "--path", workspace, "--title", title);
  const fixture: UiHostFixture = { root, home, output, workspace, title, baseURL: "paseo://app", workspaceURL: `paseo://app/h/${status.serverId}/workspace/${created.workspaceId}`, workspaceId: created.workspaceId, serverId: status.serverId, cliVersion: "0.18.2", daemonVersion: "0.18.2", appDist: "/Applications/Paseo.app/Contents/Resources/app-dist", sourceFingerprint: before, repositories: {} as UiHostFixture["repositories"] };
  await writeFile(join(root, "fixture.json"), JSON.stringify(fixture, null, 2), { mode: 0o600 });
  console.log(`Desktop fixture: ${root}`);
  const browser = await chromium.connectOverCDP(cdp);
  const page = browser.contexts().flatMap(context => context.pages()).find(page => page.url().startsWith("paseo://app"));
  if (!page) { await browser.close(); throw new Error("The dedicated CDP endpoint has no actual native Paseo page."); }
  page.setDefaultTimeout(20_000); page.setDefaultNavigationTimeout(30_000);
  const completed: string[] = [], failures: string[] = [];
  const recoveryOnly = process.env.GITTREE_DESKTOP_RECOVERY_ONLY === "1";
  let originalChinese = false, authCompleted = false, nativeNarrowPane = false;
  let amendBranch: { before: string; amended: string; created: string } | null = null;
  let homeInspection: { files: number; leaked: boolean } | null = null;
  let themeObservation: { background: string; explicitHostThemeSwitch: string } | null = null;
  const detailForeground = { wide: false, narrow: false, wideAgain: false, nativeWindowResize: false };
  let automaticReconnection: Record<string, unknown> | null = null;
  let transportClosed = false;
  let transport: Awaited<ReturnType<typeof createAuthenticatedGitTransport>> | undefined;
  const step = async (name: string, work: () => Promise<void>) => { console.log(`Desktop step: ${name}`); await work(); completed.push(name); console.log(`Desktop passed: ${name}`); };
  const panel = page.getByTestId("gittree-panel");
  let alpha: Awaited<ReturnType<typeof createUiRepository>> | undefined;
  let historyData: Awaited<ReturnType<typeof createHistoryUiFixture>> | undefined;
  try {
    const openPanel = async () => {
      await command("plugin", "reload", "paseo-gittree");
      // Desktop restores its last workspace when its scheme root is loaded;
      // navigate to the verified host workspace route instead of Web home.
      await page.goto(fixture.workspaceURL, { waitUntil: "domcontentloaded" });
      await expect(page).toHaveURL(fixture.workspaceURL);
      if (!await panel.isVisible()) { await page.getByTestId("workspace-new-tab-button").first().click(); await page.getByRole("menuitem", { name: "GitTree", exact: true }).click(); }
      await expect(panel).toBeVisible();
      const chineseOptions = panel.getByRole("button", { name: "源代码管理选项", exact: true });
      originalChinese = await chineseOptions.isVisible();
      if (originalChinese) { await chineseOptions.click(); await page.getByRole("radio", { name: "English", exact: true }).click(); await page.getByRole("button", { name: "保存", exact: true }).click(); }
      await expect(panel.getByText("SOURCE CONTROL", { exact: true })).toBeVisible();
      themeObservation = { background: await panel.evaluate(node => getComputedStyle(node).backgroundColor), explicitHostThemeSwitch: "Not exercised in this native core run; follow-up host appearance verification remains separate." };
      expect(page.url().startsWith("paseo://app/")).toBe(true);
      if (await nativeWindowSize(page, 1600, 1000)) await expect.poll(async () => (await panel.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(920);
    };
    if (process.env.GITTREE_DESKTOP_PERFORMANCE === "1") {
      const alpha = await createUiRepository(fixture, "desktop-alpha");
      const beta = await createUiRepository(fixture, "desktop-beta");
      await step("single-file feedback and external saves in native Desktop", () => measureWorkspacePerformance(page, fixture, openPanel, [alpha.path, beta.path]));
      return;
    }
    await step("opens the frozen candidate in the actual isolated native Desktop workspace", openPanel);
    alpha = await createUiRepository(fixture, "desktop-alpha");
    const beta = await createUiRepository(fixture, "desktop-beta");
    const git = (...args: string[]) => gitInFixture(fixture, alpha!.path, ...args);
    const base = Array.from({ length: 30 }, (_, index) => `DESKTOP_BASE_${index + 1}`).join("\n") + "\n";
    for (const repository of [alpha, beta]) { await writeFile(join(repository.path, "content.txt"), base); await gitInFixture(fixture, repository.path, "add", "--", "content.txt"); await gitInFixture(fixture, repository.path, "commit", "--quiet", "--message", "Desktop fixture seed"); }
    const betaHead = await gitInFixture(fixture, beta.path, "rev-parse", "HEAD");
    await writeFile(join(alpha.path, "content.txt"), base.replace("DESKTOP_BASE_3\n", "DESKTOP_SELECTED_LINE\n").replace("DESKTOP_BASE_25\n", "DESKTOP_UNSTAGED_LINE\n"));
    const workflow = page.getByTestId(`gittree-workflow-${alpha.id}`);
    if (!recoveryOnly) {
    await step("stages one diff hunk and commits only the native Desktop repository index", async () => {
      const card = await selectUiRepository(page, alpha!); await selectUiRepository(page, beta);
      await card.getByTestId(`gittree-file-${JSON.stringify([alpha!.id, "worktree", "file", "content.txt"])}`).getByRole("button", { name: /^Open diff:/ }).click();
      const diff = page.getByTestId("gittree-diff");
      await diff.getByTestId("gittree-diff-hunk-h0").getByRole("button", { name: "Stage hunk", exact: true }).click();
      await expect.poll(() => git("show", ":content.txt")).toContain("DESKTOP_SELECTED_LINE\n");
      expect(await git("show", ":content.txt")).not.toContain("DESKTOP_UNSTAGED_LINE\n");
      await expect(diff.getByTestId("gittree-diff-hunk-h1")).toHaveCount(0);
      await diff.screenshot({ path: join(output, "desktop-selected-hunk-diff.png"), animations: "disabled" });
      await diff.getByRole("button", { name: "Close diff", exact: true }).click();
      await workflow.getByRole("textbox", { name: "Commit message", exact: true }).fill("Desktop selected index commit");
      await workflow.getByTestId(`gittree-commit-controls-${alpha!.id}`).getByRole("button", { name: "Commit", exact: true }).click();
      await expect.poll(() => git("log", "-1", "--format=%s")).toBe("Desktop selected index commit\n");
      expect(await git("show", "HEAD:content.txt")).toContain("DESKTOP_SELECTED_LINE\n");
      expect(await git("show", "HEAD:content.txt")).not.toContain("DESKTOP_UNSTAGED_LINE\n");
      expect(await gitInFixture(fixture, beta.path, "rev-parse", "HEAD")).toBe(betaHead);
    });
    await step("amends then immediately creates from the refreshed HEAD and completes the native Desktop stash workflow", async () => {
      const oldHead = (await git("rev-parse", "HEAD")).trim();
      await workflow.getByRole("textbox", { name: "Commit message", exact: true }).fill("Desktop amended fresh HEAD");
      let menu = await openWorkflowMenu(page, alpha!.id, "Commit options");
      await menu.getByRole("button", { name: "Amend…", exact: true }).click();
      const review = page.getByTestId(`gittree-workflow-review-${alpha!.id}`);
      await expect(review).toContainText(oldHead);
      await review.getByRole("button", { name: "Confirm operation", exact: true }).click();
      await expect.poll(() => git("log", "-1", "--format=%s")).toBe("Desktop amended fresh HEAD\n");
      const amended = (await git("rev-parse", "HEAD")).trim();
      expect(amended).not.toBe(oldHead);
      // Do not manually refresh or delay: readiness must protect the first
      // branch action after amend from using a stale catalog HEAD.
      menu = await openWorkflowMenu(page, alpha!.id, "Branches");
      await expect(menu).toContainText(amended);
      await menu.getByRole("textbox", { name: "New branch name", exact: true }).fill("desktop/feature");
      await menu.getByRole("button", { name: "Create branch", exact: true }).click();
      await expect.poll(() => git("branch", "--show-current")).toBe("desktop/feature\n");
      const created = (await git("rev-parse", "refs/heads/desktop/feature")).trim();
      expect(created).toBe(amended); amendBranch = { before: oldHead, amended, created };
      // With an empty index, confirmed amend can stage the outstanding file.
      // Give the stash its own new working edit, independent of that policy.
      const stashContent = `${await readFile(join(alpha!.path, "content.txt"), "utf8")}DESKTOP_STASH_FRESH_EDIT\n`;
      await writeFile(join(alpha!.path, "content.txt"), stashContent);
      await closeWorkflowMenu(page, alpha!.id);
      menu = await openWorkflowMenu(page, alpha!.id, "Save stash…");
      await menu.getByRole("textbox", { name: "Stash message", exact: true }).fill("Desktop saved work");
      await menu.getByRole("button", { name: "Save stash", exact: true }).click();
      await expect.poll(() => git("status", "--porcelain=v2")).toBe("");
      await closeWorkflowMenu(page, alpha!.id); menu = await openWorkflowMenu(page, alpha!.id, "Manage stashes…");
      await menu.getByRole("radio", { name: /stash@\{0\}:.*Desktop saved work/ }).click();
      await menu.getByRole("button", { name: "Restore", exact: true }).click();
      await expect.poll(() => readFile(join(alpha!.path, "content.txt"), "utf8")).toBe(stashContent);
      await closeWorkflowMenu(page, alpha!.id); menu = await openWorkflowMenu(page, alpha!.id, "Manage stashes…");
      await menu.getByRole("radio", { name: /stash@\{0\}:.*Desktop saved work/ }).click();
      await menu.getByRole("button", { name: "Drop…", exact: true }).click();
      await page.getByTestId(`gittree-workflow-review-${alpha!.id}`).getByRole("button", { name: "Confirm operation", exact: true }).click();
      await expect.poll(() => git("stash", "list")).toBe("");
      await closeWorkflowMenu(page, alpha!.id);
      await panel.screenshot({ path: join(output, "desktop-compact-scm-after-amend.png"), animations: "disabled" });
    });
    historyData = await createHistoryUiFixture(fixture);
    const history = page.getByTestId(`gittree-history-${historyData.repository.id}`), detail = page.getByTestId("gittree-history-detail");
    const originalHistoryState = await historyData.unchangedState();
    await step("paginates an actual 125-commit Desktop graph and reads the selected merge parent's historical blob", async () => {
      await selectUiRepository(page, historyData!.repository);
      await panel.getByRole("button", { name: `Collapse or expand repository: ${historyData!.repository.path}`, exact: true }).click();
      if (await panel.getByTestId("gittree-graph-toggle").getAttribute("aria-expanded") !== "true") await panel.getByTestId("gittree-graph-toggle").click();
      await expect(history).toBeVisible(); await expect(history.getByText("50", { exact: true })).toBeVisible();
      await history.screenshot({ path: join(output, "desktop-history-first-page.png"), animations: "disabled" });
      await history.getByTestId(`gittree-history-commit-${historyData!.merge}`).click();
      await expect(detail).toContainText("History merge fixture");
      await detail.getByRole("button", { name: `Compared with parent 2 · ${historyData!.side.slice(0, 8)}`, exact: true }).click();
      await detail.getByRole("button", { name: "Inspect history file: main.txt", exact: true }).click();
      const file = page.getByTestId("gittree-history-file");
      await expect(file).toContainText("Read-only commit comparison"); await expect(file).toContainText("+HISTORY_MAIN_CONTENT");
      await expect(file.getByRole("button", { name: /Stage|Unstage|Discard|Save/ })).toHaveCount(0);
      expect(await historyData!.unchangedState()).toEqual(originalHistoryState);
      const selectedParent = detail.getByRole("button", { name: `Compared with parent 2 · ${historyData!.side.slice(0, 8)}`, exact: true });
      await foreground(selectedParent); detailForeground.wide = ((await panel.boundingBox())?.width ?? 0) >= 920;
      if (await nativeWindowSize(page, 720, 900)) {
        await expect.poll(async () => (await panel.boundingBox())?.width ?? Infinity).toBeLessThan(920);
        await expect(selectedParent).toHaveAttribute("aria-pressed", "true"); await expect(file).toContainText("+HISTORY_MAIN_CONTENT");
        await foreground(selectedParent); detailForeground.narrow = true;
        await detail.screenshot({ path: join(output, "desktop-detail-foreground-narrow.png"), animations: "disabled" });
        if (await nativeWindowSize(page, 1600, 1000)) {
          await expect.poll(async () => (await panel.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(920);
          await expect(selectedParent).toHaveAttribute("aria-pressed", "true"); await expect(file).toContainText("+HISTORY_MAIN_CONTENT");
          await foreground(selectedParent); detailForeground.wideAgain = true; detailForeground.nativeWindowResize = true;
        }
      }
      await file.screenshot({ path: join(output, "desktop-history-readonly-parent-two.png"), animations: "disabled" });
      await page.keyboard.press("Escape"); await expect(detail).toHaveCount(0);
      for (const count of [100, 125]) {
        const more = history.getByRole("button", { name: "Load more commits", exact: true });
        await expect(async () => { if (!await more.isVisible()) { const bounds = await history.boundingBox(); if (!bounds) throw new Error("History viewport hidden"); await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 180); await page.mouse.wheel(0, 2200); } await expect(more).toBeVisible({ timeout: 600 }); }).toPass({ timeout: 20_000, intervals: [200, 500] });
        await more.click(); await expect(history.getByText(String(count), { exact: true })).toBeVisible();
      }
      expect(await historyData!.unchangedState()).toEqual(originalHistoryState);
      await history.screenshot({ path: join(output, "desktop-history-loaded.png"), animations: "disabled" });
    });
    await step("shows Chinese history and preserves its loaded graph in a real narrower Desktop pane", async () => {
      await panel.getByTestId("gittree-graph-toggle").click();
      await panel.getByRole("button", { name: "Source Control options", exact: true }).click();
      await page.getByRole("radio", { name: "简体中文", exact: true }).click(); await page.getByRole("button", { name: "Save", exact: true }).click();
      await panel.getByRole("button", { name: `折叠或展开仓库: ${historyData!.repository.path}`, exact: true }).click();
      if (await panel.getByTestId("gittree-graph-toggle").getAttribute("aria-expanded") !== "true") await panel.getByTestId("gittree-graph-toggle").click();
      await expect(history.getByText("125", { exact: true })).toBeVisible();
      await expect(history.getByText("所有分支与标签", { exact: true })).toBeVisible();
      await history.screenshot({ path: join(output, "desktop-history-chinese.png"), animations: "disabled" });
      await panel.getByTestId("gittree-graph-toggle").click();
      const more = page.getByRole("button", { name: "More actions", exact: true }).first();
      await more.click(); await page.getByRole("menuitem", { name: /^Split pane right/ }).click(); nativeNarrowPane = true;
      await panel.getByRole("button", { name: `折叠或展开仓库: ${historyData!.repository.path}`, exact: true }).click();
      const toggle = panel.getByTestId("gittree-graph-toggle");
      if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
      await expect(history).toBeVisible(); await expect(history.getByText("125", { exact: true })).toBeVisible();
      await expect(page.getByRole("dialog").filter({ has: history })).toHaveCount(0);
      await history.screenshot({ path: join(output, "desktop-narrow-split-history.png"), animations: "disabled" });
      await panel.getByTestId("gittree-graph-toggle").click();
      await panel.getByRole("button", { name: "源代码管理选项", exact: true }).click(); await page.getByRole("radio", { name: "English", exact: true }).click(); await page.getByRole("button", { name: "保存", exact: true }).click();
    });
    await step("delivers HTTPS username and masked password to an owner job in the actual Desktop client", async () => {
      const repository = await createUiRepository(fixture, "desktop-auth"); transport = await createAuthenticatedGitTransport(fixture);
      await writeFile(join(repository.path, "content.txt"), "DESKTOP_TLS_AUTHENTICATED_PUBLISH\n");
      await gitInFixture(fixture, repository.path, "add", "--", "content.txt"); await gitInFixture(fixture, repository.path, "commit", "--quiet", "--message", "Desktop authentication fixture");
      for (const [key, value] of [["http.sslCAInfo", transport.certificate], ["http.sslVerify", "true"], ["credential.helper", ""]]) await gitInFixture(fixture, repository.path, "config", key, value);
      await gitInFixture(fixture, repository.path, "remote", "add", "desktop-tls", transport.url);
      await selectUiRepository(page, repository);
      const menu = await openWorkflowMenu(page, repository.id, "Remote operations"); await menu.getByRole("radio", { name: "desktop-tls", exact: true }).click();
      await menu.getByRole("button", { name: "Publish branch…", exact: true }).click(); await page.getByTestId(`gittree-workflow-review-${repository.id}`).getByRole("button", { name: "Confirm operation", exact: true }).click();
      const auth = page.getByTestId("gittree-auth-prompt"), answer = auth.getByTestId("gittree-auth-answer"); await expect(auth).toBeVisible();
      const enter = async (value: string) => { await answer.focus(); const native = await page.context().newCDPSession(page); try { await native.send("Input.insertText", { text: value }); } finally { await native.detach(); } await auth.getByRole("button", { name: "Submit authentication answer", exact: true }).click(); };
      await expect(answer).toHaveJSProperty("type", "text"); await enter(transport.username());
      await expect(answer).toHaveAttribute("type", "password"); await enter(transport.password()); await expect(auth).toHaveCount(0);
      const expectedOid = (await gitInFixture(fixture, repository.path, "rev-parse", "HEAD")).trim();
      await expect.poll(async () => (await gitInFixture(fixture, transport!.remote, "for-each-ref", "--format=%(objectname)", "refs/heads/main")).trim()).toBe(expectedOid);
      await expectWorkflowCompleted(page, page.getByTestId(`gittree-workflow-${repository.id}`), repository.path);
      homeInspection = await transport.inspectHomeForCredentials(); expect(homeInspection.leaked).toBe(false); authCompleted = true;
    });
    } else {
      await selectUiRepository(page, alpha); await selectUiRepository(page, beta);
    }
    if (process.env.GITTREE_DESKTOP_SETUP) await step("automatically discovers a unique file written during a real daemon outage without Refresh or reload", async () => {
      const setup: { home: string; candidate: string; profile: string; listen: string; appDist: string } = JSON.parse(await readFile(process.env.GITTREE_DESKTOP_SETUP!, "utf8"));
      if (setup.home !== home || setup.candidate !== sourceRoot || setup.profile !== profile || setup.listen !== listen) throw new Error("Automatic reconnection scope differs from the owned Desktop host.");
      await transport?.close(); transportClosed = true;
      const beforeRequests = transport ? { ...transport.counts } : null;
      await expect(await showLogs(page)).toContainText("Watching local changes");
      await panel.getByTestId("gittree-log-toggle").click();
      const draft = workflow.getByRole("textbox", { name: "Commit message", exact: true });
      await draft.fill("DESKTOP_RECONNECT_DRAFT_MUST_STAY");
      const commit = workflow.getByTestId(`gittree-commit-controls-${alpha!.id}`).getByRole("button", { name: "Commit", exact: true });
      await expect(commit).toBeEnabled();
      const nonce = randomBytes(12).toString("hex"), path = `automatic-reconnect-${nonce}.txt`, content = `DESKTOP_OFFLINE_ONLY_${nonce}\n`;
      const target = panel.getByTestId(`gittree-file-${JSON.stringify([alpha!.id, "worktree", "file", path])}`);
      await expect(target).toHaveCount(0);
      automaticReconnection = { startedAt: new Date().toISOString(), passed: false, refreshClicked: false, reloadAfterOutage: false, marker: { path, content }, sourceBefore: await fingerprint() };
      const old = await command("status"); automaticReconnection.oldWorker = old.workerPid;
      await command("daemon", "stop"); const down = await command("status");
      expect(down.localDaemon).toBe("stopped"); expect(down.pid).toBe(null); automaticReconnection.stoppedAt = new Date().toISOString();
      await writeFile(join(alpha!.path, path), content, { mode: 0o600 }); automaticReconnection.offlineFileWrittenAt = new Date().toISOString();
      await expect(commit).toBeDisabled(); await expect(draft).toHaveValue("DESKTOP_RECONNECT_DRAFT_MUST_STAY");
      automaticReconnection.writesBlockedWhileDown = true;
      // Only original process.env plus this private home/endpoint. Observer
      // GIT_OPTIONAL_LOCKS settings must never alter the daemon under test.
      const daemon = spawn(cli, ["daemon", "run", "--home", home], { detached: true, stdio: "ignore", env: { ...process.env, PASEO_HOME: home, PASEO_LISTEN: listen, PASEO_WEB_UI_ENABLED: "true", PASEO_WEB_UI_DIST_DIR: setup.appDist, PASEO_RELAY_ENABLED: "false" } }); daemon.unref();
      automaticReconnection.restartRequestedAt = new Date().toISOString();
      let restored: { workerPid: number } | undefined;
      await expect.poll(async () => { try { const current = await command("status"); if (current.localDaemon === "running" && current.daemonVersion === "0.18.2" && current.listen === listen) { restored = current; return true; } } catch {} return false; }, { timeout: 45_000 }).toBe(true);
      automaticReconnection.readyAt = new Date().toISOString(); automaticReconnection.newWorker = restored!.workerPid;
      await expect(target).toBeVisible({ timeout: 45_000 }); automaticReconnection.automaticallyDiscoveredAt = new Date().toISOString();
      await target.getByRole("button", { name: /^Open diff:/ }).click();
      const diff = page.getByTestId("gittree-diff"); await expect(diff).toContainText(`DESKTOP_OFFLINE_ONLY_${nonce}`);
      await diff.screenshot({ path: join(output, "desktop-automatic-reconnect-fresh-diff.png"), animations: "disabled" });
      await diff.getByRole("button", { name: "Close diff", exact: true }).click();
      await expect(draft).toHaveValue("DESKTOP_RECONNECT_DRAFT_MUST_STAY"); await expect(commit).toBeEnabled(); automaticReconnection.draftPreserved = true;
      if (transport) expect(transport.counts).toEqual(beforeRequests);
      await expect(page.getByTestId("gittree-auth-prompt")).toHaveCount(0);
      automaticReconnection.sourceAfter = await fingerprint(); expect(automaticReconnection.sourceAfter).toBe(before);
      automaticReconnection.passed = true; automaticReconnection.finishedAt = new Date().toISOString();
    });
  } catch (error) { failures.push(error instanceof Error ? error.message : String(error)); throw error; }
  finally {
    if (!transportClosed) await transport?.close();
    if (originalChinese && await panel.isVisible()) { try { await panel.getByRole("button", { name: "Source Control options", exact: true }).click(); await page.getByRole("radio", { name: "简体中文", exact: true }).click(); await page.getByRole("button", { name: "Save", exact: true }).click(); } catch {} }
    const after = await fingerprint();
    const environment = { os: (await execute("sw_vers", ["-productVersion"])).stdout.trim(), arch: process.arch, shell: process.env.SHELL, electron: await page.context().newCDPSession(page).then(async c => { try { return await c.send("Browser.getVersion"); } finally { await c.detach(); } }), appProtocol: page.url().split(":")[0], daemonVersion: status.daemonVersion, daemonWorkerPid: status.workerPid, cliVersion: "0.18.2" };
    await writeFile(join(output, "desktop-summary.json"), JSON.stringify({ completed, failures, environment, sourceVerification: { before, after, unchanged: before === after }, nativeNarrowPane, themeObservation, detailForeground, nativeResizeAttempts, automaticReconnection, amendBranch, authCompleted, authentication: transport ? { tlsVerification: true, transport: "Node HTTPS with git-http-backend", counts: transport.counts, homeInspection, ownerClient: "native Paseo Electron", observerIsolation: "not repeated in this Desktop run" } : null, coverage: "Actual installed Paseo Electron Desktop 0.18.2 and isolated real daemon. No standalone plugin/Chrome substitute, physical phone or remote-daemon claim. Credentials stayed in memory; TLS private key removed.", workspace: { id: fixture.workspaceId, path: fixture.workspace }, cleanup: "Transport closed; resource cleanup is owned by scripts/desktop-host.mjs when invoked through that harness." }, null, 2), { mode: 0o600 });
    await browser.close();
    console.log(`Desktop evidence: ${output}`);
    if (before !== after) throw new Error("Runtime changed during Desktop acceptance; rerun a frozen candidate.");
  }
}
main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
