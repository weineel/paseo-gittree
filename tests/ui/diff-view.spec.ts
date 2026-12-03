import { expect, test } from "@playwright/test";
import { editWorkingFile, fileId, loadFixture, readWorkingFile, repositoryId } from "./fixture.ts";
import { openRealGitTree } from "./host-helpers.ts";

test("file diff opens a workspace view with visible changed lines in a narrow panel", async ({ page }) => {
  const fixture = loadFixture();
  const { alpha } = fixture.repositories;
  const panel = await openRealGitTree(page, fixture);
  await page.setViewportSize({ width: 600, height: 900 });
  await expect(panel.getByTestId("gittree-graph-toggle")).toHaveAttribute("aria-expanded", "false");
  const card = panel.getByTestId(`gittree-repository-${repositoryId(alpha)}`);
  await card.getByTestId("gittree-change-tree-worktree").getByTestId(fileId(alpha, "worktree", alpha.partial))
    .getByRole("button", { name: /^Open diff:/ }).click();
  const diff = page.getByTestId("gittree-diff");
  await expect(diff).toBeVisible();
  await expect(diff.getByText("ALPHA_WORKTREE_ONE", { exact: true })).toBeVisible();
  const bounds = await diff.getByText("ALPHA_WORKTREE_ONE", { exact: true }).boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.width).toBeGreaterThan(20);
  expect(bounds!.height).toBeGreaterThan(10);
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.y).toBeLessThan(900);
  await expect(page.getByRole("dialog").filter({ has: diff })).toHaveCount(0);
  await expect(panel).not.toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1100 });
  await expect(page.getByText("GitTree Diff", { exact: true }).first()).toBeVisible();
  await page.reload();
  try {
    await expect(page.getByTestId("gittree-diff").getByText("ALPHA_WORKTREE_ONE", { exact: true })).toBeVisible();
  } catch (reason) {
    console.log("Restored diff content:", await page.getByTestId("gittree-diff").allTextContents());
    throw reason;
  }
  await expect(page.getByRole("dialog").filter({ has: page.getByTestId("gittree-diff") })).toHaveCount(0);
  const original = await readWorkingFile(fixture, alpha, alpha.partial);
  try {
  await editWorkingFile(fixture, alpha, alpha.partial, "SAME_FILE_REOPENED_WITH_NEW_CONTENT\n");
  await diff.getByRole("button", { name: "Close diff", exact: true }).click();
  await card.getByTestId("gittree-change-tree-worktree").getByTestId(fileId(alpha, "worktree", alpha.partial)).getByRole("button", { name: /^Open diff:/ }).click();
  await expect(diff.getByText("SAME_FILE_REOPENED_WITH_NEW_CONTENT", { exact: true })).toBeVisible();
  await diff.getByRole("button", { name: "Close diff", exact: true }).click();
  await card.getByTestId("gittree-change-tree-index").getByTestId(fileId(alpha, "index", alpha.partial)).getByRole("button", { name: /^Open diff:/ }).click();
  await expect(diff.getByText("ALPHA_STAGED", { exact: true })).toBeVisible();
  await expect(diff.getByText("SAME_FILE_REOPENED_WITH_NEW_CONTENT", { exact: true })).toHaveCount(0);
  } finally { await editWorkingFile(fixture, alpha, alpha.partial, original); }
  // These IDs follow the installed host's public UI, inspected in its fixed
  // workspace-desktop-tabs-row / workspace-tab-menu implementation.
  const pluginId = "paseo-gittree", panelId = "source-control";
  const target = `plugin_workspace_${pluginId.length}_${pluginId}_${panelId.length}_${panelId}`;
  await page.getByTestId(`workspace-tab-${target}`).hover();
  await page.getByTestId(`workspace-plugin-close-${Buffer.from(target).toString("base64url")}`).click();
  await expect(panel).toHaveCount(0);
  await expect(diff.getByRole("button", { name: "Refresh diff", exact: true })).toBeEnabled();
  await expect(diff.getByText("ALPHA_STAGED", { exact: true })).toBeVisible();
  await page.reload();
  await expect(diff.getByText("ALPHA_STAGED", { exact: true })).toBeVisible();
  await expect(page.getByTestId("gittree-diff-view").getByText(alpha.path, { exact: true })).toBeVisible();
});
