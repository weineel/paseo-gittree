import { expect, type Page, type Locator } from "@playwright/test";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import type { loadFixture } from "./fixture.ts";

export type UiHostFixture = ReturnType<typeof loadFixture>;
const execute = promisify(execFile);

export function fixtureGitEnvironment() {
  // Observers must not refresh/write the index while the real UI is mutating it.
  const environment: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_INTERNAL_SUPER_PREFIX"]) delete environment[key];
  return environment;
}

export async function gitInFixture(fixture: UiHostFixture, directory: string, ...args: string[]) {
  const suffix = relative(await realpath(fixture.root), await realpath(directory));
  if (isAbsolute(suffix) || suffix === ".." || suffix.startsWith(`..${sep}`)) throw new Error("The UI Git command escaped its private fixture root.");
  return (await execute("git", ["-C", directory, ...args], { env: fixtureGitEnvironment(), timeout: 20_000, maxBuffer: 4 * 1024 * 1024 })).stdout;
}

export async function createUiRepository(fixture: UiHostFixture, name: string) {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error("A UI fixture repository needs a literal simple name.");
  const path = join(fixture.workspace, name);
  await mkdir(path);
  await gitInFixture(fixture, path, "init", "--quiet", "--initial-branch=main", "--template=");
  await mkdir(join(path, ".git", "hooks"), { recursive: true });
  await writeFile(join(path, ".git", "ui-empty-rules"), "");
  for (const [key, value] of [
    ["user.name", "GitTree UI Fixture"], ["user.email", "gittree-ui@example.invalid"], ["commit.gpgsign", "false"],
    ["core.hooksPath", join(path, ".git", "hooks")], ["core.attributesFile", join(path, ".git", "ui-empty-rules")],
    ["core.excludesFile", join(path, ".git", "ui-empty-rules")], ["merge.ff", "true"], ["merge.autoStash", "false"], ["rebase.autoStash", "false"],
  ]) await gitInFixture(fixture, path, "config", key, value);
  const canonical = await realpath(path);
  return { path: canonical, id: createHash("sha256").update(canonical).digest("hex") };
}

export async function openRealGitTree(page: Page, fixture: UiHostFixture) {
  await page.goto(fixture.baseURL, { waitUntil: "domcontentloaded" });
  const workspace = page.getByRole("button", { name: fixture.title, exact: true });
  const skip = page.getByRole("button", { name: "Skip setup", exact: true });
  const allow = page.getByRole("button", { name: "Allow", exact: true });
  await Promise.race([workspace.waitFor({ state: "visible" }), skip.waitFor({ state: "visible" }), allow.waitFor({ state: "visible" })]);
  if (await allow.isVisible()) await allow.click();
  if (await skip.isVisible()) await skip.click();
  await Promise.race([workspace.click({ trial: true }), allow.waitFor({ state: "visible" })]);
  if (await allow.isVisible()) await allow.click();
  await workspace.click();
  await page.waitForURL(url => url.href === fixture.workspaceURL || url.pathname === "/open-project");
  // Paseo's first-run project menu can take the workspace click during onboarding.
  if (new URL(page.url()).pathname === "/open-project") {
    await page.goto(fixture.workspaceURL, { waitUntil: "domcontentloaded" });
  }
  await expect(page).toHaveURL(fixture.workspaceURL);
  if (await allow.isVisible()) await allow.click();
  const panel = page.getByTestId("gittree-panel");
  if (!(await panel.isVisible())) {
    const startTab = page.getByTestId("workspace-new-tab-plugin:paseo-gittree:source-control");
    if (await startTab.isVisible()) await startTab.click();
    else {
      await page.getByTestId("workspace-new-tab-button").first().click();
      await page.getByRole("menuitem", { name: "GitTree", exact: true }).click();
    }
  }
  await expect(panel).toBeVisible();
  return panel;
}

export async function switchPaseoLanguage(page: Page, current: string | RegExp, next: string | RegExp) {
  const workspaceUrl = page.url();
  await page.getByTestId("sidebar-settings").filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/settings\/general$/);
  const control = page.getByRole("button", { name: current, exact: true });
  const previous = (await control.innerText()).trim();
  await control.click();
  await page.getByRole("menuitem", { name: next, exact: true }).click();
  await page.goBack();
  await expect(page).toHaveURL(workspaceUrl);
  return previous;
}

export async function selectUiRepository(page: Page, repository: { path: string; id: string }) {
  const panel = page.getByTestId("gittree-panel");
  const checkbox = panel.getByRole("checkbox", { name: repository.path, exact: true });
  const picker = panel.getByRole("button", { name: "Repositories", exact: true });
  const opened = !await checkbox.isVisible();
  if (opened) await picker.click();
  await expect(checkbox).toBeVisible();
  if (await checkbox.getAttribute("aria-checked") !== "true") await checkbox.click();
  if (opened) await picker.click();
  const card = panel.getByTestId(`gittree-repository-${repository.id}`);
  await expect(card).toBeVisible();
  return card;
}

export async function closeWorkflowMenu(page: Page, repositoryId: string) {
  const menu = page.getByTestId(`gittree-workflow-menu-${repositoryId}`);
  if (await menu.isVisible()) {
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  }
}

export async function openWorkflowMenu(page: Page, repositoryId: string, category: "Branches" | "Save stash…" | "Manage stashes…" | "Merge, rebase and cherry-pick" | "Remote operations" | "Commit options") {
  await closeWorkflowMenu(page, repositoryId);
  const workflow = page.getByTestId(`gittree-workflow-${repositoryId}`);
  await expect(workflow.getByRole("button", { name: "More Git actions", exact: true })).toBeEnabled();
  await workflow.getByRole("button", { name: "More Git actions", exact: true }).click();
  const menu = page.getByTestId(`gittree-workflow-menu-${repositoryId}`);
  await page.getByRole("menuitem", { name: category, exact: true }).click();
  await expect(menu).toBeVisible();
  await expect(workflow.getByRole("button", { name: "More Git actions", exact: true, includeHidden: true })).toBeEnabled();
  await expect.poll(() => menu.evaluate(element => {
    let opacity = 1;
    for (let node: Element | null = element; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
    return opacity;
  })).toBeGreaterThanOrEqual(0.999);
  return menu;
}

export async function focusPluginPanel(page: Page, panelId: "source-control" | "file-diff") {
  const plugin = "paseo-gittree";
  const target = `plugin_workspace_${plugin.length}_${plugin}_${panelId.length}_${panelId}`;
  const tab = page.getByTestId(`workspace-tab-${target}`);
  if (await tab.isVisible()) await tab.click();
  else if (await page.getByTestId("workspace-tab-switcher-trigger").isVisible()) {
    await page.getByTestId("workspace-tab-switcher-trigger").click();
    await page.locator("[data-combobox-option-index]").getByText(panelId === "source-control" ? "GitTree" : "GitTree Diff", { exact: true }).click();
  }
  else {
    await page.getByTestId("workspace-new-tab-button").first().click();
    await page.getByRole("menuitem", { name: panelId === "source-control" ? "GitTree" : "GitTree Diff", exact: true }).click();
  }
}

export async function showLogs(page: Page) {
  const panel = page.getByTestId("gittree-panel");
  const link = page.getByRole("button", { name: "View log", exact: true });
  const modal = page.locator('[data-testid="gittree-conflict-editor"], [data-testid="gittree-resolution-review"], [data-testid="gittree-history-detail"]');
  const modalLink = modal.getByRole("button", { name: "View log", exact: true });
  if (await modal.count()) { await expect(modalLink.first()).toBeVisible(); await modalLink.first().click(); }
  else if (await link.count() && !await panel.isVisible()) await link.first().click();
  else if (!await panel.isVisible()) await focusPluginPanel(page, "source-control");
  const toggle = panel.getByTestId("gittree-log-toggle");
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  const content = panel.getByTestId("gittree-log-content");
  await expect(content).toBeVisible();
  return content;
}
export async function expectLog(page: Page, expected: string | RegExp) { const logs = await showLogs(page); await expect(logs).toContainText(expected); return logs; }
export async function expectWorkflowCompleted(page: Page, workflow: Locator, repositoryPath: string) {
  await expect(workflow.getByRole("button", { name: "Cancel Git operation", exact: true })).toHaveCount(0);
  const logs = await showLogs(page);
  await expect(logs.getByTestId("gittree-log-record").filter({ hasText: repositoryPath }).filter({ hasText: "Git workflow" }).first()).toContainText("Operation completed");
}

export async function waitForLayout(page: Page, wide: boolean) {
  await expect.poll(async () => {
    const source = await page.getByTestId("gittree-source-control").boundingBox();
    const graph = await page.getByTestId("gittree-section-graph").boundingBox();
    if (!source || !graph) return false;
    return wide ? graph.x >= source.x + source.width - 1 : Math.abs(graph.x - source.x) <= 1 && graph.y > source.y + 36;
  }).toBe(true);
}
