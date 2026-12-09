import { expect, test } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadFixture, repositoryId } from "./fixture.ts";
import { createUiRepository, gitInFixture, openRealGitTree, openWorkflowMenu, selectUiRepository, waitForLayout } from "./host-helpers.ts";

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
  const toolbarBounds = await sidebar.getByRole("button", { name: "Refresh workspace", exact: true }).boundingBox();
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
  const dropdown = page.getByRole("menu", { name: "More Git actions" });
  await expect(dropdown.getByRole("menuitem", { name: "Branches", exact: true })).toBeVisible();
  await expect(menu).toHaveCount(0);
  await dropdown.screenshot({ path: join(fixture.output, "compact-workflow-menu.png") });
  await dropdown.getByRole("menuitem", { name: "Save stash…", exact: true }).click();
  await expect(dropdown).toHaveCount(0);
  await expect(menu.getByRole("textbox", { name: "Stash message", exact: true })).toBeFocused();
  await expect(menu.getByRole("textbox", { name: "New branch name", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("textbox", { name: "Remote branch name", exact: true })).toHaveCount(0);
  await menu.screenshot({ path: join(fixture.output, "compact-workflow-stash.png") });
  await writeFile(join(fixture.output, "compact-workflow-layout.json"), JSON.stringify({
    defaultHeight: bounds?.height, sidebarWidth: sidebarBounds?.width, toolbarInsideSidebar: true, hostVersion: fixture.daemonVersion, sourceFingerprint: fixture.sourceFingerprint,
    coverage: "Desktop browser layout against real Paseo host; no physical phone or visual approval claim",
  }, null, 2));
});

test("local commit keeps the change list still while Git is running", async ({ page }) => {
  const fixture = loadFixture();
  const repo = await createUiRepository(fixture, "local-commit-layout");
  const git = (...args: string[]) => gitInFixture(fixture, repo.path, ...args);
  const file = join(repo.path, "change.txt");
  const started = join(repo.path, ".git", "ui-commit-started");
  const release = join(repo.path, ".git", "ui-commit-release");
  await writeFile(file, "base\n");
  await git("add", "--", "change.txt");
  await git("commit", "-qm", "Local commit base");
  await writeFile(file, "staged\n");
  await git("add", "--", "change.txt");
  await writeFile(join(repo.path, ".git", "hooks", "pre-commit"), `#!/bin/sh
touch .git/ui-commit-started
attempt=0
while test "$attempt" -lt 150; do
  test ! -f .git/ui-commit-release || exit 0
  attempt=$((attempt + 1))
  sleep 0.1
done
exit 1
`, { mode: 0o755 });

  await openRealGitTree(page, fixture);
  const card = await selectUiRepository(page, repo);
  const controls = card.getByTestId(`gittree-commit-controls-${repo.id}`);
  const staged = card.getByTestId("gittree-change-tree-index");
  const commit = controls.getByRole("button", { name: "Commit", exact: true });
  const message = controls.getByRole("textbox", { name: "Commit message", exact: true });
  const stagedOffset = async () => (await staged.boundingBox())!.y - (await controls.boundingBox())!.y;
  const subject = "Local commit without a cancel button";
  await message.fill(subject);
  await expect(staged).toBeVisible();
  const before = await stagedOffset();
  try {
    await commit.click();
    await expect.poll(() => readFile(started).then(() => true, () => false)).toBe(true);
    await expect(commit).toBeDisabled();
    expect(await controls.getByRole("button", { name: "Cancel Git operation", exact: true }).count()).toBe(0);
    expect(await stagedOffset()).toBeCloseTo(before, 0);
  } finally {
    await writeFile(release, "");
  }
  await expect(message).toHaveValue("");
  expect((await git("log", "-1", "--format=%s")).trim()).toBe(subject);
});

test("stash selection, cancellation, duplicate OIDs and an empty list keep the dialog still", async ({ page }) => {
  const fixture = loadFixture();
  const repo = await createUiRepository(fixture, "stash-layout");
  const git = (...args: string[]) => gitInFixture(fixture, repo.path, ...args);
  const path = join(repo.path, "change.txt");
  await writeFile(path, "base\n");
  await git("add", ".");
  await git("commit", "-qm", "Stash layout base");
  const oids: string[] = [];
  for (const message of ["short", "long"]) {
    await writeFile(path, message + "\n");
    await git("stash", "push", "-qm", message);
    oids.push((await git("rev-parse", "stash@{0}")).trim());
  }
  for (let i = 0; i < 18; i++) await git("stash", "store", "-m", i % 2 ? "A long description ".repeat(42) : "Same description", oids[i % 2]);
  await openRealGitTree(page, fixture);
  await selectUiRepository(page, repo);
  const dialog = page.getByTestId(`gittree-workflow-menu-${repo.id}`);
  const list = dialog.getByTestId("gittree-stash-list");
  const detail = dialog.getByTestId("gittree-stash-detail");
  const restore = dialog.getByRole("button", { name: "Restore", exact: true });
  const drop = dialog.getByRole("button", { name: "Drop…", exact: true });
  const geometry = async () => ({
    boxes: await Promise.all([dialog, list, detail, restore, drop].map(locator => locator.boundingBox())),
    documentHeight: await page.evaluate(() => document.documentElement.scrollHeight),
  });
  const sampleFrames = () => dialog.evaluate(async element => {
    const surfaces = [element, element.querySelector('[data-testid="gittree-stash-list"]')!, element.querySelector('[data-testid="gittree-stash-detail"]')!, ...Array.from(element.querySelectorAll('button')).slice(-2)];
    const snapshot = () => [document.documentElement.scrollHeight, ...surfaces.flatMap(node => {
      const rect = node.getBoundingClientRect();
      return [rect.x, rect.y, rect.width, rect.height];
    })];
    const initial = snapshot();
    let maxShift = 0;
    for (let frame = 0; frame < 16; frame++) {
      await new Promise(requestAnimationFrame);
      snapshot().forEach((value, i) => { maxShift = Math.max(maxShift, Math.abs(value - initial[i]!)); });
    }
    return maxShift;
  });
  const offset = () => list.evaluate(element => element.scrollTop);
  const review = page.getByTestId(`gittree-workflow-review-${repo.id}`);
  for (const width of [960, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await waitForLayout(page, false);
    await openWorkflowMenu(page, repo.id, "Manage stashes…");
    await expect(list.getByRole("radio")).toHaveCount(20);
    await expect(dialog).toBeInViewport();
    const current = await geometry();
    await expect(restore).toBeDisabled();
    await expect(detail).toContainText("Select a stash");
    const [shift] = await Promise.all([sampleFrames(), list.getByRole("radio").nth(0).click()]);
    expect(shift).toBe(0);
    await expect(detail).toContainText(oids[1]!);
    const subject = detail.getByTestId("gittree-stash-subject");
    await subject.evaluate(node => { node.scrollTop = node.scrollHeight; });
    expect(await subject.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    await expect(detail.getByText("stash@{0}", { exact: true })).toBeInViewport();
    expect(await geometry()).toEqual(current);
    const entry = list.getByRole("radio").nth(13);
    await entry.click();
    await expect(detail).toContainText("stash@{13}");
    await expect(list.getByRole("radio", { checked: true })).toHaveCount(1);
    await expect.poll(offset).toBeGreaterThan(0);
    const scroll = await offset();
    expect(await geometry()).toEqual(current);
    await drop.click();
    await expect(review).toContainText("stash@{13}");
    await review.getByRole("button", { name: "Cancel" }).click();
    await expect(entry).toBeChecked();
    await expect.poll(offset).toBe(scroll);
    expect(await geometry()).toEqual(current);
    await page.keyboard.press("Escape");
  }
  await openWorkflowMenu(page, repo.id, "Manage stashes…");
  const current = await geometry();
  const beforeDrop = (await git("reflog", "show", "--format=%H %gs", "refs/stash")).trimEnd().split("\n");
  await list.getByRole("radio").nth(13).click();
  await drop.click();
  await review.getByRole("button", { name: "Confirm operation" }).click();
  await expect(list.getByRole("radio")).toHaveCount(19);
  expect((await git("reflog", "show", "--format=%H %gs", "refs/stash")).trimEnd().split("\n")).toEqual(beforeDrop.filter((_, index) => index !== 13));
  await expect(restore).toBeDisabled();
  // Git can store a reflog message with bytes the UTF-8 catalog cannot read.
  const logPath = join(repo.path, ".git", "logs", "refs", "stash");
  const reflog = await readFile(logPath);
  const unreadable = Buffer.from(reflog);
  unreadable[unreadable.length - 2] = 0xff;
  await writeFile(logPath, unreadable);
  try {
    await git("branch", "refresh-stash-catalog", "HEAD");
    await expect(detail.getByRole("alert")).toBeVisible();
    await expect(list.getByRole("radio")).toHaveCount(19);
    expect(await geometry()).toEqual(current);
  } finally { await writeFile(logPath, reflog); }
  await detail.getByRole("button", { name: "Retry" }).click();
  await expect(detail.getByRole("alert")).toHaveCount(0);
  await list.getByRole("radio").nth(1).click();
  await git("stash", "clear");
  await expect(list).toContainText("No stashes");
  await expect(restore).toBeDisabled();
  await expect(detail).toContainText("Select a stash");
  expect(await geometry()).toEqual(current);
  await git("stash", "store", "-m", "last stash", oids[0]!);
  await list.getByRole("radio", { name: /last stash/ }).click();
  await drop.click();
  await review.getByRole("button", { name: "Confirm operation" }).click();
  await expect(list).toContainText("No stashes");
  await expect(detail).toContainText("Select a stash");
  await expect(drop).toBeDisabled();
  expect(await geometry()).toEqual(current);
  expect(await git("stash", "list")).toBe("");
});
