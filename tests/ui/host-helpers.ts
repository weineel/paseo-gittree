import { expect, type Page } from "@playwright/test";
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
  await Promise.race([workspace.waitFor({ state: "visible" }), skip.waitFor({ state: "visible" })]);
  if (await skip.isVisible()) await skip.click();
  await workspace.click();
  await expect(page).toHaveURL(fixture.workspaceURL);
  const panel = page.getByTestId("gittree-panel");
  if (!(await panel.isVisible())) {
    await expect(page.getByRole("button", { name: "GitTree", exact: true })).toBeVisible();
    await page.getByTestId("workspace-new-tab-button").first().click();
    await page.getByRole("menuitem", { name: "GitTree", exact: true }).click();
  }
  await expect(panel).toBeVisible();
  return panel;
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

export async function openWorkflowMenu(page: Page, repositoryId: string, category: "Branches" | "Stash" | "Merge, rebase and cherry-pick" | "Remote operations" | "Commit options") {
  await closeWorkflowMenu(page, repositoryId);
  const workflow = page.getByTestId(`gittree-workflow-${repositoryId}`);
  await expect(workflow.getByRole("button", { name: "Refresh Git controls", exact: true })).toBeEnabled();
  await workflow.getByRole("button", { name: "More Git actions", exact: true }).click();
  const menu = page.getByTestId(`gittree-workflow-menu-${repositoryId}`);
  await menu.getByRole("button", { name: category, exact: true }).click();
  await expect(menu).toBeVisible();
  await expect(workflow.getByRole("button", { name: "Refresh Git controls", exact: true, includeHidden: true })).toBeEnabled();
  await expect.poll(() => menu.evaluate(element => {
    let opacity = 1;
    for (let node: Element | null = element; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
    return opacity;
  })).toBeGreaterThanOrEqual(0.999);
  return menu;
}
