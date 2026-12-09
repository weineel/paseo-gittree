import { waitForLayout } from "./host-helpers.ts";
import { expectLog, showLogs, focusPluginPanel, expectWorkflowCompleted } from "./host-helpers.ts";
import { expect, test, type Locator } from "@playwright/test";
import { mkdir, rm, writeFile } from "node:fs/promises";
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
  const title = panel.getByRole("button", { name: `Collapse or expand repository: ${alpha.path}`, exact: true });
  const tip = page.getByTestId("gittree-tooltip");
  await panel.getByRole("button", { name: "Repository changes", exact: true }).focus();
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

test("Changes draws continuous indent guides for expanded tree levels", async ({ page }) => {
  const fixture = loadFixture();
  const { alpha } = fixture.repositories;
  const panel = await openRealGitTree(page, fixture);
  const group = panel.getByTestId(`gittree-repository-${repositoryId(alpha)}`).getByTestId("gittree-change-tree-worktree");
  const folder = group.getByTestId(folderId(alpha, "worktree", "src/deep"));
  const folderButton = folder.getByRole("button", { name: /folder: .+ · Changes · src\/deep$/ });
  const guides = group.getByTestId("gittree-indent-guide");
  const file = group.getByTestId(fileId(alpha, "worktree", alpha.partial));
  await expect(file).toBeVisible();
  await expect(guides).toHaveCount(2);
  const [groupLine, folderLine] = await Promise.all([guides.first().boundingBox(), guides.last().boundingBox()]);
  const arrow = (await folder.getByTestId("gittree-row-content").first().locator("svg").first().boundingBox())!;
  const row = (await folderButton.boundingBox())!;
  const leaf = (await file.boundingBox())!;
  expect(folderLine!.x - groupLine!.x).toBe(12);
  expect(Math.abs(folderLine!.x + folderLine!.width / 2 - arrow.x - arrow.width / 2)).toBeLessThan(1);
  expect(folderLine!.y).toBe(row.y + row.height);
  expect(folderLine!.y + folderLine!.height).toBeGreaterThanOrEqual(leaf.y + leaf.height);
  await group.screenshot({ path: join(fixture.output, "changes-indent-guides.png"), animations: "disabled" });
  await folderButton.click();
  await expect(guides).toHaveCount(1);
  await panel.getByRole("button", { name: "List", exact: true }).click();
  await expect(guides).toHaveCount(0);
  await panel.getByRole("button", { name: "Tree", exact: true }).click();
  await expect(guides).toHaveCount(1);
  await folderButton.click();
  await expect(guides).toHaveCount(2);
});

test("compact tree rows highlight the full width and reveal independent actions", async ({ page }) => {
  const fixture = loadFixture();
  const { alpha } = fixture.repositories;
  const panel = await openRealGitTree(page, fixture);
  const card = panel.getByTestId(`gittree-repository-${repositoryId(alpha)}`);
  const group = card.getByTestId("gittree-change-tree-worktree");
  const file = group.getByTestId(fileId(alpha, "worktree", alpha.partial));
  const openFile = file.getByRole("button", { name: /^Open diff:/ });
  const stage = file.getByRole("button", { name: /^Stage:/ });
  const discard = file.getByRole("button", { name: /^Discard:/ });
  const highlight = file.getByTestId("gittree-row-highlight");
  await expect(openFile).toBeVisible();
  await page.mouse.move(1, 1);
  const bounds = (await file.boundingBox())!;
  const groupBounds = (await group.boundingBox())!;
  expect(bounds.height).toBe(24);
  expect(bounds.x).toBe(groupBounds.x);
  await expect(highlight).toHaveCount(0);
  const actionOpacity = () => stage.evaluate(el => {
    for (let node: Element | null = el; node; node = node.parentElement) {
      if (getComputedStyle(node).opacity === "0") return 0;
    }
    return 1;
  });
  await expect.poll(actionOpacity).toBe(0);
  // The indentation at the left and the status column at the right both belong to the file.
  for (const x of [bounds.x + 2, bounds.x + bounds.width - 2]) {
    await page.mouse.move(x, bounds.y + bounds.height / 2);
    await expect(highlight).toBeVisible();
    const face = (await highlight.boundingBox())!;
    expect(face).toEqual({ x: bounds.x, y: bounds.y + 1, width: bounds.width, height: 22 });
    await expect.poll(actionOpacity).toBe(1);
  }
  await stage.hover();
  await expect(highlight).toHaveCount(0);
  await expect(stage.getByTestId("gittree-button-feedback")).toBeVisible();
  await page.mouse.move(1, 1);
  await expect.poll(actionOpacity).toBe(0);
  await openFile.focus();
  await page.keyboard.press("Tab");
  await expect(discard).toBeFocused();
  await expect.poll(actionOpacity).toBe(1);
  await expect(discard.getByTestId("gittree-focus-ring")).toBeVisible();
});

test("one selected row follows repository, folder and file clicks across the diff tab", async ({ page }) => {
  const fixture = loadFixture();
  const { alpha, beta } = fixture.repositories;
  const panel = await openRealGitTree(page, fixture);
  const changes = panel.getByTestId("gittree-changes");
  const selected = changes.getByRole("button", { pressed: true });
  const header = changes.getByRole("button", { name: `Collapse or expand repository: ${beta.path}`, exact: true });
  const alphaCard = changes.getByTestId(`gittree-repository-${repositoryId(alpha)}`);
  await expect(header).toBeVisible();
  await expect(selected).toHaveCount(0);
  const wasOpen = await header.getAttribute("aria-expanded") === "true";
  await header.click({ position: { x: 34, y: 12 } });
  await expect(header).toHaveAttribute("aria-expanded", String(!wasOpen));
  await expect(header).toHaveAttribute("aria-pressed", "true");
  await expect(selected).toHaveCount(1);
  await expect(panel.getByTestId(`gittree-history-${repositoryId(beta)}`)).toBeVisible();
  const more = changes.getByTestId(`gittree-repository-header-${repositoryId(beta)}`).getByRole("button", { name: "More Git actions" });
  await more.click();
  await expect(header).toHaveAttribute("aria-expanded", String(!wasOpen));
  await expect(header.getByTestId("gittree-row-highlight")).toBeVisible();
  await expect(page.getByRole("menu", { name: "More Git actions" })).toBeVisible();
  await page.mouse.click(2, 2);
  await expect(page.getByRole("menu", { name: "More Git actions" })).toHaveCount(0);
  await header.click({ position: { x: 6, y: 12 } });
  await expect(header).toHaveAttribute("aria-expanded", String(wasOpen));
  await alphaCard.getByRole("textbox", { name: "Commit message" }).focus();
  await expect(panel.getByTestId(`gittree-history-${repositoryId(alpha)}`)).toBeVisible();
  await expect(header).toHaveAttribute("aria-pressed", "true");
  const group = alphaCard.getByTestId("gittree-change-tree-worktree");
  const groupButton = group.getByRole("button", { name: /folder: .+ · Changes$/ });
  const folder = group.getByTestId(folderId(alpha, "worktree", "src/deep"));
  const folderButton = folder.getByRole("button", { name: /folder: .+ · Changes · src\/deep$/ });
  for (const row of [groupButton, folderButton]) {
    await row.click({ position: { x: 1, y: 12 } });
    await expect(row).toHaveAttribute("aria-expanded", "false");
    await expect(row).toHaveAttribute("aria-pressed", "true");
    await expect(header).toHaveAttribute("aria-pressed", "false");
    await row.click({ position: { x: 1, y: 12 } });
    await expect(row).toHaveAttribute("aria-expanded", "true");
  }
  const file = group.getByTestId(fileId(alpha, "worktree", alpha.partial)).getByRole("button", { name: /^Open diff:/ });
  await file.click({ position: { x: 1, y: 12 } });
  await expect(page.getByTestId("gittree-diff")).toBeVisible();
  await focusPluginPanel(page, "source-control");
  await expect(file).toHaveAttribute("aria-pressed", "true");
  await expect(selected).toHaveCount(1);
  const twin = alphaCard.getByTestId(fileId(alpha, "index", alpha.partial)).getByRole("button", { name: /^Open diff:/ });
  await expect(twin).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Alt+Shift+w");
  await expect(panel).toBeHidden();
  await focusPluginPanel(page, "source-control");
  await expect(file).toBeVisible();
  await expect(selected).toHaveCount(0);
  await file.click();
  await expect(page.getByTestId("gittree-diff")).toBeVisible();
  await focusPluginPanel(page, "source-control");
  await expect(file).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await focusPluginPanel(page, "source-control");
  await expect(file).toBeVisible();
  await expect(selected).toHaveCount(0);
});

test("selection survives refresh and filters, and clears when its Git entry or repository disappears", async ({ page }) => {
  const fixture = loadFixture();
  const repo = await createUiRepository(fixture, "selected-row");
  const name = "both-groups.txt";
  const path = join(repo.path, name);
  try {
    await writeFile(path, "base\n");
    await gitInFixture(fixture, repo.path, "add", "--", name);
    await gitInFixture(fixture, repo.path, "commit", "-qm", "Initial file");
    await writeFile(path, "staged\n");
    await gitInFixture(fixture, repo.path, "add", "--", name);
    await writeFile(path, "worktree\n");
    const panel = await openRealGitTree(page, fixture);
    const card = await selectUiRepository(page, repo);
    const entry = (group: string) => card.getByTestId("gittree-change-tree-" + group).getByRole("button", { name: /^Open diff: .+ · both-groups\.txt · / });
    const file = entry("worktree"), twin = entry("index");
    await file.click();
    await expect(page.getByTestId("gittree-diff")).toBeVisible();
    await focusPluginPanel(page, "source-control");
    await expect(file).toHaveAttribute("aria-pressed", "true");
    await panel.getByRole("button", { name: "Filter changes" }).click();
    const filter = panel.getByRole("textbox", { name: "Search changes" });
    await filter.fill("no-such-file");
    await expect(file).toHaveCount(0);
    await expect.poll(() => card.getByTestId("gittree-change-tree-worktree").ariaSnapshot()).toContain("0/1");
    await writeFile(join(repo.path, "refresh-proof.txt"), "visible after refresh\n");
    await panel.getByRole("button", { name: "Refresh workspace", exact: true }).click();
    await filter.fill("refresh-proof");
    await expect(card.getByRole("button", { name: /^Open diff: .+ · refresh-proof\.txt · / })).toBeVisible();
    await filter.fill("");
    await expect(file).toHaveAttribute("aria-pressed", "true");
    const stage = card.getByTestId("gittree-change-tree-worktree").getByRole("button", { name: /^Stage: .+ · Changes · both-groups\.txt/ });
    await stage.click();
    await expect(file).toHaveCount(0);
    await expect(twin).toHaveAttribute("aria-pressed", "false");
    await writeFile(path, "another change\n");
    await expect(file).toHaveAttribute("aria-pressed", "false");
    await file.click();
    await focusPluginPanel(page, "source-control");
    await expect(file).toHaveAttribute("aria-pressed", "true");
    const picker = panel.getByRole("button", { name: "Repositories", exact: true });
    if (await picker.getAttribute("aria-expanded") !== "true") await picker.click();
    const checkbox = panel.getByRole("checkbox", { name: repo.path, exact: true });
    await checkbox.click();
    await expect(card).toBeHidden();
    await checkbox.click();
    await expect(file).toHaveAttribute("aria-pressed", "false");
    await picker.click();
    await file.click();
    await focusPluginPanel(page, "source-control");
    await expect(file).toHaveAttribute("aria-pressed", "true");
    await card.getByTestId("gittree-change-tree-worktree").getByRole("button", { name: /^Discard: .+ · Changes · both-groups\.txt/ }).click();
    await page.getByTestId("gittree-discard-review").getByRole("button", { name: /Confirm discard/ }).click();
    await expect(file).toHaveCount(0);
    await writeFile(path, "after discard\n");
    await expect(file).toHaveAttribute("aria-pressed", "false");
  } finally { await rm(repo.path, { recursive: true, force: true }); }
});

test("discarding a file clears the directory row removed by compact folders", async ({ page }) => {
  const fixture = loadFixture();
  const repo = await createUiRepository(fixture, "compact-row");
  const top = join(repo.path, "src/top.txt");
  try {
    await mkdir(join(repo.path, "src/nested"), { recursive: true });
    await writeFile(join(repo.path, "src/nested/leaf.txt"), "leaf\n");
    await writeFile(top, "top\n");
    await openRealGitTree(page, fixture);
    const card = await selectUiRepository(page, repo);
    const folder = card.getByRole("button", { name: /folder: .+ · Changes · src$/ });
    await folder.click();
    await folder.click();
    await expect(folder).toHaveAttribute("aria-pressed", "true");
    await card.getByRole("button", { name: /^Discard: .+ · Changes · src\/top\.txt / }).click();
    await page.getByTestId("gittree-discard-review").getByRole("button", { name: /Confirm discard/ }).click();
    await expect(folder).toHaveCount(0);
    await expect(card.getByRole("button", { name: /folder: .+ · Changes · src\/nested$/ })).toBeVisible();
    await writeFile(top, "new file\n");
    await expect(folder).toHaveAttribute("aria-pressed", "false");
  } finally { await rm(repo.path, { recursive: true, force: true }); }
});

test("hovering a checked repository highlights its label alone", async ({ page }) => {
  const fixture = loadFixture();
  const panel = await openRealGitTree(page, fixture);
  const repositories = panel.getByRole("button", { name: "Repositories", exact: true });
  if (await repositories.getAttribute("aria-expanded") !== "true") await repositories.click();
  const checked = panel.getByRole("checkbox", { name: fixture.repositories.alpha.path, exact: true });
  const label = checked.getByText("alpha", { exact: true });
  await expect(checked).toBeChecked();
  await page.mouse.move(1, 1);
  const resting = await label.evaluate(element => getComputedStyle(element).color);
  await checked.hover();
  await expect(label).not.toHaveCSS("color", resting, { timeout: 2500 });
  expect(await hasRowFill(checked)).toBe(false);
  await page.mouse.move(1, 1);
  await expect(label).toHaveCSS("color", resting);
});

test("SCM hierarchy, hover information, compact confirmations and commit split button", async ({ page }) => {
  const fixture = loadFixture();
  const { alpha } = fixture.repositories;
  const id = repositoryId(alpha);
  const panel = await openRealGitTree(page, fixture);
  const card = panel.getByTestId(`gittree-repository-${id}`);
  const workflow = card.getByTestId(`gittree-workflow-${id}`);
  const title = card.getByRole("button", { name: `Collapse or expand repository: ${alpha.path}`, exact: true });
  await expect(workflow.getByRole("button", { name: "More Git actions", exact: true })).toBeEnabled();
  const group = card.getByTestId("gittree-change-tree-worktree");
  const repositoryToggle = card.getByRole("button", { name: `Collapse or expand repository: ${alpha.path}`, exact: true });
  const section = panel.getByRole("button", { name: "Repository changes", exact: true });
  const header = card.getByTestId(`gittree-repository-header-${id}`);
  const folder = group.getByTestId(folderId(alpha, "worktree", "src/deep"));
  const [sectionX, repositoryX, groupX, folderX] = await Promise.all([
    section, ...[header, group, folder].map(row => row.getByTestId("gittree-row-content").first()),
  ].map(row => row.locator("svg").first().evaluate(icon => icon.getBoundingClientRect().x)));
  expect(repositoryX - sectionX).toBe(12);
  expect(groupX).toBe(repositoryX);
  expect(folderX - groupX).toBe(12);
  expect((await workflow.getByRole("textbox", { name: "Commit message" }).boundingBox())!.x).toBe(repositoryX);
  expect((await header.boundingBox())!.x).toBe((await group.boundingBox())!.x);
  const stageXs = await Promise.all([
    group.getByRole("button", { name: `Stage: ${alpha.path} · Changes (4 shown files)`, exact: true }),
    group.getByRole("button", { name: `Stage: ${alpha.path} · Changes · src/deep (2 shown files)`, exact: true }),
    group.getByTestId(fileId(alpha, "worktree", alpha.partial)).getByRole("button", { name: /^Stage:/ }),
  ].map(async button => (await button.boundingBox())!.x));
  expect(Math.max(...stageXs) - Math.min(...stageXs)).toBeLessThanOrEqual(1);
  await title.hover({ position: { x: 24, y: 12 } });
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
  await repositoryToggle.hover({ position: { x: 6, y: 12 } });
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
  expect(mainCommit!.x).toBe(input!.x);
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
  await betaCard.getByRole("button", { name: `Collapse or expand repository: ${beta.path}`, exact: true }).click();
  await expect(graph).toContainText("beta");
  await expect(graph).toHaveAttribute("aria-expanded", "false");
  await alphaCard.getByRole("textbox", { name: "Commit message", exact: true }).focus();
  await expect(graph).toContainText("alpha");
  await expect(graph).toHaveAttribute("aria-expanded", "false");
  await graph.click();
  await expect(graph).toHaveAttribute("aria-expanded", "true");
  await expect(panel.getByTestId(`gittree-history-${repositoryId(alpha)}`)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await betaCard.getByRole("button", { name: `Collapse or expand repository: ${beta.path}`, exact: true }).click();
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
  test("touch rows and actions keep independent 44px targets and compact selection", async ({ page }) => {
    const fixture = loadFixture();
    const panel = await openRealGitTree(page, fixture);
    expect(await page.evaluate(() => matchMedia("(any-pointer: coarse)").matches)).toBe(true);
    const tree = await panel.getByRole("button", { name: "Tree", exact: true }).boundingBox();
    const list = await panel.getByRole("button", { name: "List", exact: true }).boundingBox();
    expect(tree!.width).toBe(44);
    expect(tree!.height).toBe(44);
    expect(list!.x).toBeGreaterThanOrEqual(tree!.x + tree!.width);
    const card = panel.getByTestId(`gittree-repository-${repositoryId(fixture.repositories.alpha)}`);
    const group = card.getByTestId("gittree-change-tree-worktree");
    const folder = group.getByRole("button", { name: /folder: .+ · Changes$/ });
    const stage = group.getByRole("button", { name: /^Stage:.+ · Changes \(/ });
    const actionBox = (await stage.boundingBox())!;
    expect(actionBox.height).toBe(44);
    expect(actionBox.width).toBe(44);
    expect(await stage.evaluate(el => {
      for (let n: Element | null = el; n; n = n.parentElement) if (getComputedStyle(n).opacity === "0") return false;
      return true;
    })).toBe(true);
    await folder.hover({ position: { x: 3, y: 22 } });
    await expect(folder.getByTestId("gittree-row-highlight")).toBeVisible();
    await expect(folder).toHaveAttribute("aria-pressed", "false");
    await page.mouse.move(1, 1);
    await expect(folder.getByTestId("gittree-row-highlight")).toHaveCount(0);
    await folder.tap({ position: { x: 3, y: 22 } });
    await expect(folder).toHaveAttribute("aria-expanded", "false");
    await expect(folder).toHaveAttribute("aria-pressed", "true");
    expect((await folder.boundingBox())!.height).toBe(44);
    expect((await folder.getByTestId("gittree-row-highlight").boundingBox())!.height).toBe(22);
    await folder.tap({ position: { x: 3, y: 22 } });
    await expect(folder).toHaveAttribute("aria-expanded", "true");
  });
});
