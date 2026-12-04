import { waitForLayout } from "./host-helpers.ts";
import { expectLog, showLogs, focusPluginPanel, expectWorkflowCompleted } from "./host-helpers.ts";
import { expect, test, type Locator } from "@playwright/test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileId, folderId, loadFixture, repositoryId } from "./fixture.ts";
import { createUiRepository, gitInFixture, openRealGitTree, selectUiRepository } from "./host-helpers.ts";

function hasRowFill(row: Locator) {
  return row.evaluate(element => [element, ...Array.from(element.children)].some(child =>
    child.getBoundingClientRect().width >= element.clientWidth - 2 &&
    getComputedStyle(child).backgroundColor !== "rgba(0, 0, 0, 0)"));
}

test("repository path stays visible under a stationary pointer and can be selected", async ({ page }) => {
  const fixture = loadFixture();
  const { alpha } = fixture.repositories;
  const panel = await openRealGitTree(page, fixture);
  const collapse = panel.getByRole("button", { name: `Collapse or expand repository: ${alpha.path}`, exact: true });
  const title = panel.getByRole("button", { name: `Open history: ${alpha.path}`, exact: true });
  const tip = page.getByTestId("gittree-tooltip");
  await collapse.focus();
  const pointer = await title.evaluateHandle(element => {
    const state = { leftTitle: false };
    element.addEventListener("pointerleave", () => { state.leftTitle = true; }, { once: true });
    return state;
  });
  await title.hover({ position: { x: 22, y: 12 } });
  await expect(tip).toHaveText(alpha.path);
  await expect(tip).toHaveCSS("opacity", "1");
  const card = await tip.elementHandle();
  if (!card) throw new Error("The repository path disappeared before it could be read");
  const staysVisible = () => card.evaluate(async element => {
    for (let frame = 0; frame < 24; frame++) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (!element.isConnected || getComputedStyle(element).opacity !== "1") return false;
    }
    return true;
  });
  // Focusing the same title while the pointer is stationary must keep the card visible.
  await page.keyboard.press("Tab");
  await expect(title).toBeFocused();
  expect(await staysVisible()).toBe(true);
  expect(await pointer.evaluate(state => state.leftTitle)).toBe(false);
  const path = tip.getByText(alpha.path, { exact: true });
  await path.click({ clickCount: 3 });
  expect(await staysVisible()).toBe(true);
  expect(await page.evaluate(() => window.getSelection()?.toString().trim())).toBe(alpha.path);
  await page.mouse.move(1, 1);
  await expect(tip).toHaveCount(0);
});

test("repository, directory and file names use a pointer while inline actions highlight", async ({ page }) => {
  const fixture = loadFixture();
  const { alpha } = fixture.repositories;
  const panel = await openRealGitTree(page, fixture);
  const id = repositoryId(alpha);
  const card = panel.getByTestId(`gittree-repository-${id}`);
  const title = card.getByRole("button", { name: `Open history: ${alpha.path}`, exact: true });
  const group = card.getByTestId("gittree-change-tree-worktree");
  const directory = group.getByRole("button", { name: `Collapse folder: ${alpha.path} · Changes · src/deep`, exact: true });
  const file = group.getByTestId(fileId(alpha, "worktree", alpha.partial));
  const openFile = file.getByRole("button", { name: /^Open diff:/ });
  await title.click();
  await expect(title).toHaveAttribute("aria-pressed", "true");
  await expect(card.getByTestId(`gittree-repository-header-${id}`)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(title.getByText(/^\d+$/)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  for (const row of [title, directory, openFile]) {
    await row.hover();
    await expect(row).toHaveCSS("cursor", "pointer");
    await expect.poll(() => hasRowFill(row)).toBe(false);
  }
  const stage = file.getByRole("button", { name: /^Stage:/ });
  await stage.hover();
  await expect(stage.getByTestId("gittree-button-feedback")).toBeVisible();
  await openFile.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(openFile).toBeFocused();
  await expect(openFile.getByTestId("gittree-focus-ring")).toBeVisible();
  await expect.poll(() => hasRowFill(openFile)).toBe(false);
  const repositories = panel.getByRole("button", { name: "Repositories", exact: true });
  const wasExpanded = await repositories.getAttribute("aria-expanded") === "true";
  if (!wasExpanded) await repositories.click();
  const checked = panel.getByRole("checkbox", { name: alpha.path, exact: true });
  await expect(checked).toBeChecked();
  await expect.poll(() => hasRowFill(checked)).toBe(false);
  await checked.hover();
  await expect(checked.getByTestId("gittree-button-feedback")).toBeVisible();
  if (!wasExpanded) await repositories.click();
});

test("SCM hierarchy, hover information, compact confirmations and commit split button", async ({ page }) => {
  const fixture = loadFixture();
  const { alpha } = fixture.repositories;
  const id = repositoryId(alpha);
  const panel = await openRealGitTree(page, fixture);
  const card = panel.getByTestId(`gittree-repository-${id}`);
  const workflow = card.getByTestId(`gittree-workflow-${id}`);
  const title = card.getByRole("button", { name: `Open history: ${alpha.path}`, exact: true });
  await expect(workflow.getByRole("button", { name: "More Git actions", exact: true })).toBeEnabled();
  const group = card.getByTestId("gittree-change-tree-worktree");
  const groupToggle = group.getByRole("button", { name: `Collapse folder: ${alpha.path} · Changes`, exact: true });
  const folderToggle = group.getByRole("button", { name: `Collapse folder: ${alpha.path} · Changes · src/deep`, exact: true });
  const repositoryToggle = card.getByRole("button", { name: `Collapse or expand repository: ${alpha.path}`, exact: true });
  const bounds = await Promise.all([repositoryToggle, groupToggle, folderToggle].map(locator => locator.boundingBox()));
  expect(bounds[1]!.x).toBeGreaterThan(bounds[0]!.x + 8);
  expect(bounds[2]!.x).toBeGreaterThan(bounds[1]!.x + 8);
  const stageXs = await Promise.all([
    group.getByRole("button", { name: `Stage: ${alpha.path} · Changes (4 shown files)`, exact: true }),
    group.getByRole("button", { name: `Stage: ${alpha.path} · Changes · src/deep (2 shown files)`, exact: true }),
    group.getByTestId(fileId(alpha, "worktree", alpha.partial)).getByRole("button", { name: /^Stage:/ }),
  ].map(async button => (await button.boundingBox())!.x));
  expect(Math.max(...stageXs) - Math.min(...stageXs)).toBeLessThanOrEqual(1);
  await title.hover();
  await expect(page.getByTestId("gittree-tooltip")).toContainText(alpha.path);
  await expect(page.getByTestId("gittree-tooltip")).toHaveCSS("opacity", "1");
  await expect.poll(() => page.getByTestId("gittree-tooltip").evaluate(element => { const rect = element.getBoundingClientRect(); const front = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2); return front !== null && element.contains(front); })).toBe(true);
  await panel.getByTestId("gittree-source-control").screenshot({ path: join(fixture.output, "scm-refined-tooltip.png") });
  await page.mouse.move(1, 1);
  await expect(page.getByTestId("gittree-tooltip")).toHaveCount(0);
  const list = panel.getByRole("button", { name: "List", exact: true });
  const tree = panel.getByRole("button", { name: "Tree", exact: true });
  await tree.hover();
  await expect(tree.getByTestId("gittree-button-feedback")).toBeVisible();
  expect((await tree.boundingBox())?.width).toBe(24);
  expect((await tree.getByTestId("gittree-button-feedback").boundingBox())?.width).toBe(22);
  const tip = page.getByTestId("gittree-tooltip");
  await expect(tip).toHaveText("Tree");
  await expect(tip).toHaveCSS("opacity", "1");
  expect((await tip.boundingBox())!.width).toBeLessThan(64);
  // Top toolbar has no clearance above; the tooltip flips below the trigger.
  expect((await tip.boundingBox())!.y).toBeGreaterThanOrEqual((await tree.boundingBox())!.y + 24);
  await repositoryToggle.hover();
  await workflow.getByRole("button", { name: "More Git actions", exact: true }).hover();
  await expect(tip).toHaveText("More Git actions");
  await expect(tip).toHaveCSS("opacity", "1");
  const repoMore = await workflow.getByRole("button", { name: "More Git actions", exact: true }).boundingBox();
  expect((await tip.boundingBox())!.y + (await tip.boundingBox())!.height).toBeLessThanOrEqual(repoMore!.y);
  await list.click();
  await expect(list).toHaveAttribute("aria-pressed", "true");
  await expect(tree).toHaveAttribute("aria-pressed", "false");
  await expect(group.getByTestId(folderId(alpha, "worktree", "src/deep"))).toHaveCount(0);
  await expect(tree).toBeEnabled();
  await tree.click();
  await expect(tree).toHaveAttribute("aria-pressed", "true");
  await expect(list).toHaveAttribute("aria-pressed", "false");
  await expect(group.getByTestId(folderId(alpha, "worktree", "src/deep"))).toBeVisible();
  await workflow.getByRole("textbox", { name: "Commit message", exact: true }).fill("only inspect commit actions");
  const controls = workflow.getByTestId(`gittree-commit-controls-${id}`);
  const input = await controls.getByRole("textbox").boundingBox();
  const mainCommit = await controls.getByRole("button", { name: "Commit", exact: true }).boundingBox();
  const dropdown = await controls.getByRole("button", { name: "Commit options", exact: true }).boundingBox();
  expect(Math.abs(input!.width - mainCommit!.width - dropdown!.width)).toBeLessThanOrEqual(2);
  const commitButton = controls.getByRole("button", { name: "Commit", exact: true });
  const arrowButton = controls.getByRole("button", { name: "Commit options", exact: true });
  expect(dropdown!.width).toBe(28);
  await arrowButton.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(commitButton).toBeFocused();
  const focusRing = commitButton.getByTestId("gittree-focus-ring");
  await expect(focusRing).toHaveCSS("border-top-width", "2px");
  expect(await focusRing.evaluate(node => getComputedStyle(node).borderTopColor)).not.toBe(await commitButton.evaluate(node => getComputedStyle(node.parentElement!).backgroundColor));
  await commitButton.hover();
  await expect(commitButton.getByTestId("gittree-button-feedback")).toBeVisible();
  await arrowButton.hover();
  await expect(commitButton.getByTestId("gittree-button-feedback")).toHaveCount(0);
  await expect(arrowButton.getByTestId("gittree-button-feedback")).toBeVisible();
  await arrowButton.click();
  for (const name of ["Commit", "Commit (Amend)", "Commit & Push", "Commit & Sync"]) await expect(page.getByRole("menuitem", { name, exact: true })).toBeVisible();
  const amend = page.getByRole("menuitem", { name: "Commit (Amend)", exact: true });
  await amend.hover();
  expect((await amend.getByTestId("gittree-button-feedback").boundingBox())!.width).toBeCloseTo((await amend.boundingBox())!.width, 0);
  await amend.click();
  const review = page.getByTestId(`gittree-workflow-review-${id}`);
  await expect(review).toBeVisible();
  const reviewBounds = await review.boundingBox();
  expect(reviewBounds!.width).toBeLessThanOrEqual(480);
  expect(reviewBounds!.height).toBeLessThan(1000);
  await review.screenshot({ path: join(fixture.output, "scm-compact-confirmation.png"), animations: "disabled" });
  await review.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(workflow.getByRole("textbox", { name: "Commit message", exact: true })).toHaveValue("only inspect commit actions");
  const untracked = group.getByTestId(fileId(alpha, "worktree", alpha.untracked));
  const discard = untracked.getByRole("button", { name: /^Discard:/ });
  await discard.click();
  await page.getByTestId("gittree-discard-review").getByRole("button", { name: "Cancel", exact: true }).click();
  await page.mouse.move(1, 1);
  await expect(discard.getByTestId("gittree-focus-ring")).toHaveCount(0);
  await untracked.getByRole("button", { name: /^Stage:/ }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(discard).toBeFocused();
  await expect(discard.getByTestId("gittree-focus-ring")).toHaveCSS("border-top-width", "2px");
  await expect(tree).toHaveAttribute("aria-pressed", "true");
  await expect(tree.getByTestId("gittree-focus-ring")).toHaveCount(0);
  // Collapse and graph selection share settings; a second click must survive
  // the first write instead of being silently ignored while it is pending.
  for (let attempt = 0; attempt < 3; attempt++) {
    await repositoryToggle.click();
    await expect(controls).toBeHidden();
    await repositoryToggle.click();
    await expect(controls).toBeVisible();
  }
  await expect(repositoryToggle).toHaveAttribute("aria-busy", "false");
  await page.reload();
  await expect(repositoryToggle).toHaveAttribute("aria-expanded", "true");
  await expect(controls).toBeVisible();
});

test("narrow graph is a persistent bottom group selected by titles and commit inputs", async ({ page }) => {
  const fixture = loadFixture();
  const { alpha, beta } = fixture.repositories;
  const panel = await openRealGitTree(page, fixture);
  await page.setViewportSize({ width: 600, height: 900 });
      await waitForLayout(page, false);
  const graph = panel.getByTestId("gittree-graph-toggle");
  if (await graph.getAttribute("aria-expanded") === "true") await graph.click();
  await expect(graph).toHaveAttribute("aria-expanded", "false");
  const alphaCard = panel.getByTestId(`gittree-repository-${repositoryId(alpha)}`);
  const betaCard = panel.getByTestId(`gittree-repository-${repositoryId(beta)}`);
  await betaCard.getByRole("button", { name: `Open history: ${beta.path}`, exact: true }).click();
  await expect(graph).toContainText("beta");
  await expect(graph).toHaveAttribute("aria-expanded", "false");
  await alphaCard.getByRole("textbox", { name: "Commit message", exact: true }).focus();
  await expect(graph).toContainText("alpha");
  await expect(graph).toHaveAttribute("aria-expanded", "false");
  await graph.click();
  await expect(graph).toHaveAttribute("aria-expanded", "true");
  await expect(panel.getByTestId(`gittree-history-${repositoryId(alpha)}`)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await betaCard.getByRole("button", { name: `Open history: ${beta.path}`, exact: true }).click();
  await expect(graph).toContainText("beta");
  await expect(panel.getByTestId(`gittree-history-${repositoryId(beta)}`)).toBeVisible();
  await expect(graph).toHaveAttribute("aria-busy", "false");
  await page.reload();
  await expect(graph).toHaveAttribute("aria-expanded", "true");
  await expect(graph).toContainText("beta");
  await betaCard.getByTestId("gittree-change-tree-worktree").getByTestId(fileId(beta, "worktree", beta.partial)).getByRole("button", { name: /^Open diff:/ }).click();
  await expect(page.getByTestId("gittree-diff").getByText("BETA_WORKTREE_ONE", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close diff", exact: true }).click();
  await expect(graph).toContainText("beta");
  await expect(graph).toHaveAttribute("aria-expanded", "true");
  await page.mouse.move(1, 1);
  await expect(page.getByTestId("gittree-tooltip")).toHaveCount(0);
  await panel.screenshot({ path: join(fixture.output, "scm-narrow-graph-group.png"), animations: "disabled" });
});

test("Commit & Push keeps a successful commit after rejection and retries only the remote step", async ({ page }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "compound-ui");
  const git = (...args: string[]) => gitInFixture(fixture, repository.path, ...args);
  const remote = join(fixture.root, "compound-remote.git");
  await gitInFixture(fixture, fixture.root, "init", "--bare", "--quiet", remote);
  await writeFile(join(repository.path, "change.txt"), "COMPOUND_BASE\n");
  await git("add", "change.txt");
  await git("commit", "--quiet", "-m", "Compound UI base");
  await git("remote", "add", "origin", remote);
  await git("push", "--set-upstream", "origin", "main");
  await writeFile(join(repository.path, "change.txt"), "COMPOUND_EDIT\n");
  const hook = join(remote, "hooks", "pre-receive");
  await writeFile(hook, "#!/bin/sh\necho controlled-ui-rejection >&2\nexit 1\n", { mode: 0o755 });
  await openRealGitTree(page, fixture);
  const card = await selectUiRepository(page, repository);
  const workflow = card.getByTestId(`gittree-workflow-${repository.id}`);
  const message = workflow.getByRole("textbox", { name: "Commit message", exact: true });
  await expect(workflow.getByRole("button", { name: "More Git actions", exact: true })).toBeEnabled();
  await message.fill("one commit despite a rejected push");
  await workflow.getByRole("button", { name: "Commit options", exact: true }).click();
  await page.getByRole("menuitem", { name: "Commit & Push", exact: true }).click();
  await page.getByTestId(`gittree-workflow-review-${repository.id}`).getByRole("button", { name: "Confirm operation", exact: true }).click();
  await expectLog(page, /Commit .*succeeded; remote step incomplete/);
  await expect(message).toHaveValue("");
  const committed = (await git("rev-parse", "HEAD")).trim();
  expect((await git("rev-list", "--count", "HEAD")).trim()).toBe("2");
  await rm(hook);
  await workflow.getByRole("button", { name: "Retry remote steps only", exact: true }).click();
  await expectWorkflowCompleted(page, workflow, repository.path);
  expect((await git("rev-parse", "HEAD")).trim()).toBe(committed);
  expect((await gitInFixture(fixture, remote, "rev-parse", "main")).trim()).toBe(committed);
  expect((await git("rev-list", "--count", "HEAD")).trim()).toBe("2");
});

test.describe("wide touch browser", () => {
  test.use({ hasTouch: true });
  test("adjacent toolbar buttons have independent 44px hit targets", async ({ page }) => {
    const panel = await openRealGitTree(page, loadFixture());
    expect(await page.evaluate(() => matchMedia("(any-pointer: coarse)").matches)).toBe(true);
    const tree = await panel.getByRole("button", { name: "Tree", exact: true }).boundingBox();
    const list = await panel.getByRole("button", { name: "List", exact: true }).boundingBox();
    expect(tree!.width).toBe(44);
    expect(tree!.height).toBe(44);
    expect(list!.x).toBeGreaterThanOrEqual(tree!.x + tree!.width);
  });
});
