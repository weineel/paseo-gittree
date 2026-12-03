import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadFixture, repositoryId } from "./fixture.ts";
import { openRealGitTree } from "./host-helpers.ts";

test("compact workflow keeps the tree visible and reveals one action category at a time", async ({ page }) => {
  const fixture = loadFixture();
  const panel = await openRealGitTree(page, fixture);
  const id = repositoryId(fixture.repositories.alpha);
  const workflow = panel.getByTestId(`gittree-workflow-${id}`);
  const menu = page.getByTestId(`gittree-workflow-menu-${id}`);
  const sidebar = panel.getByTestId("gittree-source-control");
  const sidebarBounds = await sidebar.boundingBox();
  expect(sidebarBounds?.width ?? 0).toBeGreaterThanOrEqual(378);
  expect(sidebarBounds?.width ?? 1000).toBeLessThanOrEqual(382);
  const toolbarBounds = await sidebar.getByRole("button", { name: "Refresh", exact: true }).boundingBox();
  expect(toolbarBounds!.x + toolbarBounds!.width).toBeLessThanOrEqual(sidebarBounds!.x + sidebarBounds!.width);
  await expect(workflow.getByRole("button", { name: "More Git actions", exact: true })).toBeEnabled();
  const bounds = await workflow.getByTestId(`gittree-commit-controls-${id}`).boundingBox();
  expect(bounds?.height ?? 1000).toBeLessThanOrEqual(120);
  await expect(workflow.getByRole("textbox", { name: "Commit message", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "New branch name", exact: true })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Stash message", exact: true })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Remote branch name", exact: true })).toHaveCount(0);
  await panel.screenshot({ path: join(fixture.output, "compact-workflow-default.png") });
  await workflow.getByRole("button", { name: "More Git actions", exact: true }).click();
  await expect(menu.getByRole("button", { name: "Branches", exact: true })).toBeVisible();
  await expect(menu.getByRole("textbox")).toHaveCount(0);
  await menu.screenshot({ path: join(fixture.output, "compact-workflow-menu.png") });
  await menu.getByRole("button", { name: "Stash", exact: true }).click();
  await expect(menu.getByRole("textbox", { name: "Stash message", exact: true })).toBeVisible();
  await expect(menu.getByRole("textbox", { name: "New branch name", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("textbox", { name: "Remote branch name", exact: true })).toHaveCount(0);
  await menu.screenshot({ path: join(fixture.output, "compact-workflow-stash.png") });
  await writeFile(join(fixture.output, "compact-workflow-layout.json"), JSON.stringify({
    defaultHeight: bounds?.height, sidebarWidth: sidebarBounds?.width, toolbarInsideSidebar: true, hostVersion: fixture.daemonVersion, sourceFingerprint: fixture.sourceFingerprint,
    coverage: "Desktop browser layout against real Paseo host; no physical phone or visual approval claim",
  }, null, 2));
});
