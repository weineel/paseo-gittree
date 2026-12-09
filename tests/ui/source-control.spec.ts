import { createUiRepository, gitInFixture, openRealGitTree, expectLog, showLogs, focusPluginPanel, expectWorkflowCompleted, selectUiRepository, waitForLayout } from "./host-helpers.ts";
import { expect, test, type Locator } from "@playwright/test";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createSlowCleanFixture, editWorkingFile, fileId, folderId, git, loadFixture, readWorkingFile, repositoryId } from "./fixture.ts";

test("compact folders has an aligned static label and a separate switch", async ({ page }) => {
  const panel = await openRealGitTree(page, loadFixture());
  await panel.getByRole("button", { name: "Source Control options", exact: true }).click();
  const options = page.getByTestId("gittree-options");
  const label = options.getByText("Compact folders", { exact: true });
  const toggle = options.getByRole("switch", { name: "Compact folders", exact: true });
  const workspaceLabel = options.getByText("Current workspace", { exact: true });

  const labelBox = await label.boundingBox();
  const workspaceBox = await workspaceLabel.boundingBox();
  if (!labelBox || !workspaceBox) throw new Error("Expected both settings labels to be visible");
  expect(labelBox.x).toBeCloseTo(workspaceBox.x);
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await label.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
});

test("SCM icons distinguish remote sync, refresh scopes, and the collapsed commit shortcut", async ({ page }) => {
  const fixture = loadFixture();
  const repo = await createUiRepository(fixture, "scm-action-icons");
  const git = (...args: string[]) => gitInFixture(fixture, repo.path, ...args);
  const remote = join(fixture.root, "scm-action-icons.git");
  await git("init", "--bare", "--quiet", "--initial-branch=main", remote);
  await git("commit", "--allow-empty", "-qm", "Initial commit");
  await git("remote", "add", "origin", remote);
  await git("push", "--quiet", "--set-upstream", "origin", "main");
  const upstream = await git("rev-parse", "origin/main");
  await writeFile(join(repo.path, "staged.txt"), "staged\n");
  await git("add", "--", "staged.txt");

  const panel = await openRealGitTree(page, fixture);
  await page.setViewportSize({ width: 890, height: 900 });
  await waitForLayout(page, false);
  const card = await selectUiRepository(page, repo);
  const header = card.getByTestId(`gittree-repository-header-${repo.id}`);
  const toggle = header.getByRole("button", { name: `Collapse or expand repository: ${repo.path}`, exact: true });
  const workspaceRefresh = panel.getByRole("button", { name: "Refresh workspace", exact: true });
  const repositoryRefresh = header.getByRole("button", { name: "Refresh repository status", exact: true });
  const sync = header.getByRole("button", { name: "Sync with remote", exact: true });
  const fetch = header.getByRole("button", { name: "Fetch", exact: true });
  const settings = panel.getByRole("button", { name: "Source Control options", exact: true });
  const more = header.getByRole("button", { name: "More Git actions", exact: true });
  const branches = header.getByRole("button", { name: "Switch or manage branches", exact: true });
  const repositoryIcon = header.getByTestId("gittree-row-content").first().locator("svg").nth(1);
  await expect(repositoryRefresh).toBeVisible();
  await expect(fetch).toBeVisible();
  const shape = (icon: Locator) => icon.evaluate(svg => {
    const copy = svg.cloneNode(true) as Element;
    copy.querySelectorAll("[stroke]").forEach(part => part.removeAttribute("stroke"));
    return copy.innerHTML;
  });
  const [workspaceShape, repositoryShape, syncShape, fetchShape, settingsShape, moreShape, branchShape, repoIconShape] = await Promise.all([
    ...[workspaceRefresh, repositoryRefresh, sync, fetch, settings, more, branches].map(button => shape(button.locator("svg"))),
    shape(repositoryIcon),
  ]);
  expect([workspaceShape, repositoryShape, syncShape, fetchShape, settingsShape, moreShape, branchShape, repoIconShape].every(Boolean)).toBe(true);
  expect(repositoryShape).toBe(workspaceShape);
  expect(new Set([repositoryShape, syncShape, fetchShape]).size).toBe(3);
  expect(settingsShape).not.toBe(moreShape);
  expect(repoIconShape).not.toBe(branchShape);
  await expect(panel.getByTestId(`gittree-repository-${repositoryId(fixture.repositories.beta)}`)
    .getByRole("button", { name: "Publish", exact: true })).toBeVisible();

  const mainCommit = card.getByTestId(`gittree-commit-controls-${repo.id}`).getByRole("button", { name: "Commit", exact: true });
  const headerCommit = header.getByRole("button", { name: "Commit", exact: true });
  const message = card.getByRole("textbox", { name: "Commit message", exact: true });
  await expect(mainCommit).toBeDisabled();
  await toggle.click();
  await expect(message).toBeHidden();
  await expect(headerCommit).toHaveCount(0);
  await toggle.click();
  await message.fill("Commit from the collapsed repository");
  await expect(mainCommit).toBeEnabled();
  await expect(headerCommit).toHaveCount(0);
  const commitShape = await shape(mainCommit.locator("svg"));
  await toggle.click();
  await expect(mainCommit).toBeHidden();
  await expect(headerCommit).toBeEnabled();
  expect(await shape(headerCommit.locator("svg"))).toBe(commitShape);
  await panel.getByTestId("gittree-source-control").screenshot({ path: join(fixture.output, "scm-action-icons.png") });
  await headerCommit.click();
  await expect.poll(() => git("log", "-1", "--format=%s")).toBe("Commit from the collapsed repository\n");
  await expect(headerCommit).toHaveCount(0);
  expect(await gitInFixture(fixture, remote, "rev-parse", "main")).toBe(upstream);

  await page.setViewportSize({ width: 1440, height: 1100 });
  await waitForLayout(page, true);
  await expect(repositoryRefresh).toHaveCount(0);
  await more.click();
  await expect(page.getByRole("menuitem", { name: "Refresh repository status", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Sync with remote", exact: true })).toBeVisible();
});

test("real Paseo workspace tree, preferences and safe Git interactions", async ({ page }) => {
  const fixture = loadFixture();
  const { alpha, beta } = fixture.repositories;
  const completed: string[] = [];
  const panel = page.getByTestId("gittree-panel");
  const alphaCard = panel.getByTestId(`gittree-repository-${repositoryId(alpha)}`);
  const betaCard = panel.getByTestId(`gittree-repository-${repositoryId(beta)}`);
  const alphaWorktree = alphaCard.getByTestId("gittree-change-tree-worktree");
  const alphaIndex = alphaCard.getByTestId("gittree-change-tree-index");
  const step = async (name: string, work: () => Promise<void>) => {
    console.log(`UI step: ${name}`);
    await test.step(name, work);
    completed.push(name);
    console.log(`UI passed: ${name}`);
  };
  const openFile = async (group: Locator, groupName: "index" | "worktree", path: string) => {
    const picker = panel.getByRole("button", { name: "Repositories", exact: true });
    if (await picker.getAttribute("aria-expanded") === "true") await picker.click();
    await group.getByTestId(fileId(alpha, groupName, path)).getByRole("button", { name: /^Open diff:/ }).click();
    await expect(page.getByTestId("gittree-diff")).toBeVisible();
    await expect(page.getByTestId("gittree-diff").getByRole("button", { name: "Refresh diff", exact: true })).toBeEnabled();
  };
  const showRepositories = async () => {
    const toggle = panel.getByRole("button", { name: "Repositories", exact: true });
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  };
  const toggleCompactFolders = async () => {
    await panel.getByRole("button", { name: "Source Control options", exact: true }).click();
    await page.getByRole("switch", { name: "Compact folders", exact: true }).click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("switch", { name: "Compact folders", exact: true })).toHaveCount(0);
  };

  try {
    await step("opens GitTree through the real non-Git workspace menu", async () => {
      await page.goto(fixture.baseURL, { waitUntil: "domcontentloaded" });
      const workspaceButton = page.getByRole("button", { name: fixture.title, exact: true });
      const skip = page.getByRole("button", { name: "Skip setup", exact: true });
      await Promise.race([workspaceButton.waitFor({ state: "visible" }), skip.waitFor({ state: "visible" })]);
      if (await skip.isVisible()) await skip.click();
      await workspaceButton.click();
      await expect(page).toHaveURL(fixture.workspaceURL);
      // Client contributions load asynchronously after the real workspace.
      // Wait for its quick-add entry, then exercise the actual tab menu.
      await expect(page.getByRole("button", { name: "GitTree", exact: true })).toBeVisible();
      // The blank tab itself is also named "New tab"; target the host's
      // observed menu-button test ID rather than that selected tab.
      await page.getByTestId("workspace-new-tab-button").first().click();
      await page.getByRole("menuitem", { name: "GitTree", exact: true }).click();
      await expect(panel).toBeVisible();
      await expect(alphaCard).toBeVisible();
      await expect(betaCard).toBeVisible();
      await showRepositories();
      await page.mouse.move(1, 1);
      await panel.getByRole("button", { name: "Repositories", exact: true }).hover();
      await expect(page.getByTestId("gittree-tooltip")).toContainText(fixture.workspace);
      await page.mouse.move(1, 1);
      await panel.getByRole("button", { name: "Repositories", exact: true }).click();
      const sidebarToggle = page.getByTestId("menu-button");
      if (await sidebarToggle.getAttribute("aria-expanded") === "true") await sidebarToggle.click();
    });

    await step("defaults to a compact tree and keeps the MM file in both groups", async () => {
      await expect(panel.getByRole("button", { name: "Tree", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(alphaWorktree.getByTestId(folderId(alpha, "worktree", "src/deep"))).toBeVisible();
      await expect(alphaIndex.getByTestId(fileId(alpha, "index", alpha.partial))).toBeVisible();
      await expect(alphaWorktree.getByTestId(fileId(alpha, "worktree", alpha.partial))).toBeVisible();
      await expect(betaCard.getByTestId(fileId(beta, "worktree", beta.partial))).toBeVisible();
      await panel.screenshot({ path: join(fixture.output, "tree-default.png") });
    });

    await step("switches flat and compact views and persists folder collapse after reload", async () => {
      await panel.getByRole("button", { name: "List", exact: true }).click();
      await expect(alphaWorktree.getByTestId(folderId(alpha, "worktree", "src/deep"))).toHaveCount(0);
      await expect(alphaWorktree.getByText(alpha.partial, { exact: true })).toBeVisible();
      await panel.getByRole("button", { name: "Tree", exact: true }).click();
      await toggleCompactFolders();
      await expect(alphaWorktree.getByTestId(folderId(alpha, "worktree", "src"))).toBeVisible();
      await toggleCompactFolders();
      const collapse = () => alphaWorktree.getByRole("button", { name: `Collapse folder: ${alpha.path} · Changes · src/deep`, exact: true });
      await collapse().click();
      await expect(alphaWorktree.getByTestId(fileId(alpha, "worktree", alpha.partial))).toHaveCount(0);
      await page.reload();
      await expect(panel).toBeVisible();
      const expand = alphaWorktree.getByRole("button", { name: `Expand folder: ${alpha.path} · Changes · src/deep`, exact: true });
      await expect(expand).toHaveAttribute("aria-expanded", "false");
      await expand.click();
      await expect(alphaWorktree.getByTestId(fileId(alpha, "worktree", alpha.partial))).toBeVisible();
    });

    await step("searches visible files and selects repositories independently", async () => {
      await panel.getByRole("button", { name: "Filter changes", exact: true }).click();
      const search = panel.getByRole("textbox", { name: "Search changes", exact: true });
      await search.fill("sibling");
      await expect(alphaWorktree.getByTestId(fileId(alpha, "worktree", alpha.sibling))).toBeVisible();
      await expect(alphaWorktree.getByTestId(fileId(alpha, "worktree", alpha.partial))).toHaveCount(0);
      await expect(betaCard.getByTestId(fileId(beta, "worktree", beta.sibling))).toBeVisible();
      await search.clear();
      await showRepositories();
      const checkbox = panel.getByRole("checkbox", { name: beta.path, exact: true });
      await expect(checkbox).toBeChecked();
      await checkbox.click();
      await expect(betaCard).toBeHidden();
      await expect(alphaCard).toBeVisible();
      await page.reload();
      await expect(panel).toBeVisible();
      await showRepositories();
      await expect(panel.getByRole("checkbox", { name: beta.path, exact: true })).not.toBeChecked();
      await panel.getByRole("checkbox", { name: beta.path, exact: true }).click();
      await expect(betaCard).toBeVisible();
    });

    await step("stages and unstages the displayed hunk without modifying other files", async () => {
      await openFile(alphaWorktree, "worktree", alpha.partial);
      const diff = page.getByTestId("gittree-diff");
      await expect(diff.getByRole("button", { name: "Stage file", exact: true })).toBeEnabled();
      await diff.screenshot({ path: join(fixture.output, "source-control-diff-view.png") });
      await expect(diff.getByRole("checkbox")).toHaveCount(0);
      await expect(diff.getByRole("tab", { name: "Full file", exact: true })).toHaveAttribute("aria-selected", "true");
      const siblingBefore = await git(fixture, alpha, "show", `:${alpha.sibling}`);
      await diff.getByRole("button", { name: "Stage hunk", exact: true }).click();
      await expect.poll(() => git(fixture, alpha, "show", `:${alpha.partial}`)).toContain("ALPHA_WORKTREE_ONE\n");
      const indexAfterStage = await git(fixture, alpha, "show", `:${alpha.partial}`);
      expect(indexAfterStage).toContain("ALPHA_STAGED\n");
      expect(indexAfterStage).toContain("ALPHA_WORKTREE_TWO\n");
      expect(await git(fixture, alpha, "show", `:${alpha.sibling}`)).toBe(siblingBefore);
      await diff.getByRole("button", { name: "Close diff", exact: true }).click();
      await expect(alphaWorktree.getByTestId(fileId(alpha, "worktree", alpha.partial))).toHaveCount(0);
      await expect(alphaIndex.getByTestId(fileId(alpha, "index", alpha.partial)).getByRole("button", { name: /^Open diff:/ })).toHaveAttribute("aria-pressed", "false");
      await openFile(alphaIndex, "index", alpha.partial);
      await diff.getByRole("button", { name: "Unstage hunk", exact: true }).click();
      await expect.poll(() => git(fixture, alpha, "show", `:${alpha.partial}`)).not.toContain("ALPHA_WORKTREE_ONE\n");
      expect(await git(fixture, alpha, "show", `:${alpha.partial}`)).not.toContain("ALPHA_STAGED\n");
      expect(await readWorkingFile(fixture, alpha, alpha.partial)).toContain("ALPHA_WORKTREE_TWO\n");
      await expect(diff.getByRole("button", { name: "Unstage hunk", exact: true })).toHaveCount(0);
      await expect(diff.getByRole("button", { name: "Refresh diff", exact: true })).toBeEnabled();
      await expect(diff.getByRole("checkbox")).toHaveCount(0);
      await expect(diff.getByText("No text changes.", { exact: true })).toBeVisible();
      await diff.screenshot({ path: join(fixture.output, "full-file-diff-after-unstage.png") });
      await diff.getByRole("button", { name: "Close diff", exact: true }).click();
    });

    await step("directory staging stays within the selected repository, directory and group", async () => {
      const betaBefore = await git(fixture, beta, "diff", "--cached", "--binary");
      const folder = alphaWorktree.getByTestId(folderId(alpha, "worktree", "src/deep"));
      await folder.getByRole("button", { name: `Stage: ${alpha.path} · Changes · src/deep (2 shown files)`, exact: true }).click();
      await expect.poll(() => git(fixture, alpha, "diff", "--name-only", "--", "src/deep")).toBe("");
      expect(await git(fixture, alpha, "diff", "--cached", "--name-only")).toContain(alpha.sibling);
      expect(await git(fixture, alpha, "diff", "--name-only")).toContain(alpha.outside);
      expect(await git(fixture, beta, "diff", "--cached", "--binary")).toBe(betaBefore);
      expect(await git(fixture, beta, "diff", "--name-only")).toContain(beta.partial);
    });

    await step("rejects a stale diff after an external file edit", async () => {
      await openFile(alphaWorktree, "worktree", alpha.outside);
      const diff = page.getByTestId("gittree-diff");
      const indexBefore = await git(fixture, alpha, "show", `:${alpha.outside}`);
      await editWorkingFile(fixture, alpha, alpha.outside, "ALPHA_EXTERNAL_AFTER_DIFF\n");
      await diff.getByRole("button", { name: "Stage hunk", exact: true }).click();
      await expectLog(page, /changed.*[Rr]efresh the diff/);
      await focusPluginPanel(page, "file-diff");
      expect(await git(fixture, alpha, "show", `:${alpha.outside}`)).toBe(indexBefore);
      expect(await readWorkingFile(fixture, alpha, alpha.outside)).toBe("ALPHA_EXTERNAL_AFTER_DIFF\n");
      await diff.getByRole("button", { name: "Close diff", exact: true }).click();
    });

    await step("whole-file diff buttons reject the displayed stale fingerprint without opening review", async () => {
      const indexBefore = await git(fixture, alpha, "show", `:${alpha.outside}`);
      for (const [index, button] of ["Stage file", "Discard file…"].entries()) {
        await openFile(alphaWorktree, "worktree", alpha.outside);
        const diff = page.getByTestId("gittree-diff");
        await expect(diff.getByRole("button", { name: button, exact: true })).toBeEnabled();
        await expect(diff.getByText((await readWorkingFile(fixture, alpha, alpha.outside)).trimEnd(), { exact: true })).toBeVisible();
        const external = `ALPHA_EXTERNAL_AFTER_FILE_BUTTON_${index}\n`;
        await editWorkingFile(fixture, alpha, alpha.outside, external);
        await diff.getByRole("button", { name: button, exact: true }).click();
        await expect(diff).toBeVisible();
        await expectLog(page, /The file, index or displayed diff changed\. Refresh the diff/);
        await focusPluginPanel(page, "file-diff");
        await expect(page.getByTestId("gittree-discard-review")).toHaveCount(0);
        expect(await git(fixture, alpha, "show", `:${alpha.outside}`)).toBe(indexBefore);
        expect(await readWorkingFile(fixture, alpha, alpha.outside)).toBe(external);
        await diff.getByRole("button", { name: "Close diff", exact: true }).click();
      }
    });

    await step("discarding the entire untracked hunk explicitly warns of deletion and cancellation preserves it", async () => {
      const original = await readWorkingFile(fixture, alpha, alpha.untracked);
      const indexBefore = await git(fixture, alpha, "diff", "--cached", "--binary");
      await openFile(alphaWorktree, "worktree", alpha.untracked);
      const diff = page.getByTestId("gittree-diff");
      await diff.getByRole("button", { name: "Discard hunk…", exact: true }).click();
      const selectionReview = page.getByTestId("gittree-selection-review");
      await expect(selectionReview.getByText("This untracked file will be deleted:", { exact: true })).toBeVisible();
      await expect(selectionReview.getByText(alpha.untracked, { exact: true }).last()).toBeVisible();
      await selectionReview.screenshot({ path: join(fixture.output, "untracked-discard-warning.png") });
      await selectionReview.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(selectionReview).toHaveCount(0);
      expect(await readWorkingFile(fixture, alpha, alpha.untracked)).toBe(original);
      expect(await git(fixture, alpha, "diff", "--cached", "--binary")).toBe(indexBefore);
      await diff.getByRole("button", { name: "Close diff", exact: true }).click();
    });

    await step("directory unstage rejects a rename whose original path is outside its scope", async () => {
      const moved = "src/deep/moved-outside.txt";
      // Preserve 100% similarity so this is a real Git rename, rather than a
      // deletion/addition pair that merely happens to use these filenames.
      await editWorkingFile(fixture, alpha, alpha.outside, await git(fixture, alpha, "show", `HEAD:${alpha.outside}`));
      await git(fixture, alpha, "mv", "--", alpha.outside, moved);
      expect(await git(fixture, alpha, "diff", "--cached", "--name-status", "--find-renames")).toContain(`R100\t${alpha.outside}\t${moved}\n`);
      await expect(alphaIndex.getByTestId(fileId(alpha, "index", moved))).toBeVisible();
      const betaBefore = await git(fixture, beta, "diff", "--cached", "--binary");
      const folder = alphaIndex.getByTestId(folderId(alpha, "index", "src/deep"));
      await folder.getByRole("button", { name: `Unstage: ${alpha.path} · Staged Changes · src/deep (3 shown files)`, exact: true }).click();
      await expect(panel.getByText(/This rename crosses the selected directory boundary/)).toBeVisible();
      await expect.poll(() => git(fixture, alpha, "diff", "--cached", "--name-status", "--find-renames")).toBe(`R100\t${alpha.outside}\t${moved}\n`);
      const indexed = (await git(fixture, alpha, "ls-files", "-z")).split("\0");
      expect(indexed).not.toContain(alpha.outside);
      expect(indexed).toContain(moved);
      expect(await git(fixture, alpha, "diff", "--name-only")).toContain(alpha.partial);
      expect(await git(fixture, alpha, "diff", "--name-only")).toContain(alpha.sibling);
      expect(await git(fixture, beta, "diff", "--cached", "--binary")).toBe(betaBefore);
    });

    await step("discard cancellation preserves files and confirmation deletes only the reviewed untracked file", async () => {
      const original = await readWorkingFile(fixture, alpha, alpha.untracked);
      const discard = () => alphaWorktree.getByTestId(fileId(alpha, "worktree", alpha.untracked)).getByRole("button", { name: /^Discard:/ });
      await discard().click();
      const review = page.getByTestId("gittree-discard-review");
      await expect(review.getByText("Delete untracked file:", { exact: true })).toBeVisible();
      await expect(review.getByText(alpha.untracked, { exact: true })).toBeVisible();
      await review.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(review).toHaveCount(0);
      expect(await readWorkingFile(fixture, alpha, alpha.untracked)).toBe(original);
      const indexBefore = await git(fixture, alpha, "diff", "--cached", "--binary");
      await discard().click();
      await review.getByRole("button", { name: "Confirm discard these files", exact: true }).click();
      await expect(review).toHaveCount(0);
      await expect.poll(async () => access(join(alpha.path, alpha.untracked)).then(() => true, () => false)).toBe(false);
      expect(await git(fixture, alpha, "diff", "--cached", "--binary")).toBe(indexBefore);
      expect(await readWorkingFile(fixture, beta, beta.untracked)).toContain("BETA_UNTRACKED_DELETE");
    });

    await step("reload restores the real plugin and its saved tree preferences", async () => {
      await page.reload();
      await expect(panel).toBeVisible();
      await expect(alphaCard).toBeVisible();
      await expect(betaCard).toBeVisible();
      await expect(panel.getByRole("button", { name: "Tree", exact: true })).toHaveAttribute("aria-pressed", "true");
      await panel.screenshot({ path: join(fixture.output, "tree-after-actions.png") });
    });
  } finally {
    await writeFile(join(fixture.output, "acceptance-summary.json"), JSON.stringify({
      host: { cliVersion: fixture.cliVersion, daemonVersion: fixture.daemonVersion, workspaceId: fixture.workspaceId, workspaceURL: fixture.workspaceURL },
      sourceFingerprint: fixture.sourceFingerprint,
      completed, platform: process.platform, architecture: process.arch, browser: page.context().browser()?.version(), device: "Chromium desktop browser against real installed Paseo; no physical mobile coverage",
      sources: "Installed Paseo app-dist and current plugin source; no mocked RPC or plugin standalone app",
      diagnostics: { logs: await panel.getByTestId("gittree-log-record").allTextContents().catch(() => []) },
    }, null, 2), { mode: 0o600 });
    // No raw page DOM, ARIA snapshots, storage state or host-wide screenshots.
  }
});

test("real Paseo long Git filter job outlives the client RPC timeout", async ({ page }) => {
  const fixture = loadFixture();
  const { alpha } = fixture.repositories;
  const slow = await createSlowCleanFixture(fixture, alpha);
  const panel = page.getByTestId("gittree-panel");
  await page.goto(fixture.baseURL, { waitUntil: "domcontentloaded" });
  const workspaceButton = page.getByRole("button", { name: fixture.title, exact: true });
  const skip = page.getByRole("button", { name: "Skip setup", exact: true });
  await Promise.race([workspaceButton.waitFor({ state: "visible" }), skip.waitFor({ state: "visible" })]);
  if (await skip.isVisible()) await skip.click();
  await workspaceButton.click();
  await expect(page).toHaveURL(fixture.workspaceURL);
  if (!(await panel.isVisible())) {
    await expect(page.getByRole("button", { name: "GitTree", exact: true })).toBeVisible();
    await page.getByTestId("workspace-new-tab-button").first().click();
    await page.getByRole("menuitem", { name: "GitTree", exact: true }).click();
  }
  await expect(panel).toBeVisible();
  const alphaCard = panel.getByTestId(`gittree-repository-${repositoryId(alpha)}`);
  const folder = alphaCard.getByTestId("gittree-change-tree-worktree").getByTestId(folderId(alpha, "worktree", slow.directory));
  const start = performance.now();
  const samples: Array<{ elapsedMs: number; indexed: number; busy: boolean }> = [];
  let completed = false;
  try {
    await folder.getByRole("button", { name: `Stage: ${alpha.path} · Changes · ${slow.directory} (4 shown files)`, exact: true }).click();
    const cancel = panel.getByRole("button", { name: "Cancel Git operation", exact: true });
    await expect(cancel).toBeVisible();
    const beta = fixture.repositories.beta;
    const betaCard = panel.getByTestId(`gittree-repository-${repositoryId(beta)}`);
    const draft = betaCard.getByRole("textbox", { name: "Commit message", exact: true });
    await draft.fill("Draft while another worktree is staging");
    await betaCard.getByTestId(fileId(beta, "worktree", beta.partial)).getByRole("button", { name: /^Open diff:/ }).click();
    const otherDiff = page.getByTestId("gittree-diff");
    await expect(otherDiff).toContainText("BETA_WORKTREE_ONE");
    const scmTab = "plugin_workspace_13_paseo-gittree_14_source-control";
    await page.getByTestId(`workspace-tab-${scmTab}`).hover();
    await page.getByTestId(`workspace-plugin-close-${Buffer.from(scmTab).toString("base64url")}`).click();
    await expect(panel).toHaveCount(0);
    await focusPluginPanel(page, "source-control");
    // Another worktree's Diff was the sole consumer while the slow job continued.
    const pendingButtons = alphaCard.getByTestId("gittree-change-tree-worktree").locator('button[aria-busy="true"]');
    await expect(pendingButtons.first()).toBeVisible();
    await expect(draft).toHaveValue("Draft while another worktree is staging");
    await draft.fill("");
    await expect.poll(async () => {
      const indexed = (await git(fixture, alpha, "diff", "--cached", "--name-only", "--", slow.directory)).split("\n").filter(Boolean);
      samples.push({ elapsedMs: performance.now() - start, indexed: indexed.length, busy: await cancel.isVisible() });
      return indexed.length;
    }, { timeout: 90_000, intervals: [500] }).toBe(4);
    await expect(cancel).toHaveCount(0, { timeout: 30_000 });
    for (const path of slow.paths) {
      await expectLog(page, `✓ ${path}`);
      expect(await git(fixture, alpha, "show", `:${path}`)).toBe(`REAL_SLOW_GIT_FILTER ${path}\n`);
    }
    expect(performance.now() - start).toBeGreaterThan(30_000);
    const beyondRpcTimeout = samples.filter((sample) => sample.elapsedMs >= 30_000 && sample.indexed < 4);
    expect(beyondRpcTimeout.length).toBeGreaterThan(0);
    expect(beyondRpcTimeout.every((sample) => sample.busy)).toBe(true);
    completed = true;
    await panel.screenshot({ path: join(fixture.output, "long-job-success.png") });
  } finally {
    await writeFile(join(fixture.output, "long-job-summary.json"), JSON.stringify({
      completed, elapsedMs: performance.now() - start, files: slow.paths, cleanFilterDelayMsPerFile: 8_000,
      sourceFingerprint: fixture.sourceFingerprint, hostVersion: fixture.daemonVersion, samples,
      device: "Desktop Chromium and real installed Paseo daemon; controlled real Git clean filters, no mock RPC",
    }, null, 2), { mode: 0o600 });
  }
});

test("Source Control options discard the entire draft and save both settings together", async ({ page }) => {
  const fixture = loadFixture();
  const panel = await openRealGitTree(page, fixture);
  const open = () => panel.getByRole("button", { name: /^(Source Control options|源代码管理选项)$/ }).click();
  const dialog = page.getByTestId("gittree-options");
  const compact = dialog.getByRole("switch");
  const paths = dialog.getByRole("textbox");
  await open();
  const original = await compact.getAttribute("aria-checked");
  const originalPaths = await paths.inputValue();
  for (const dismiss of ["Escape", "Close", "Cancel"]) {
    await expect(compact).toHaveAttribute("aria-checked", original!);
    await expect(paths).toHaveValue(originalPaths);
    await compact.click();
    await paths.fill("local-draft");
    if (dismiss === "Escape") await page.keyboard.press(dismiss);
    else await dialog.getByRole("button", { name: dismiss, exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await open();
  }
  await compact.click();
  await paths.fill("ignored-options-fixture");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await page.reload();
  await open();
  await expect(compact).toHaveAttribute("aria-checked", original === "true" ? "false" : "true");
  await expect(paths).toHaveValue("ignored-options-fixture");
  await paths.fill(originalPaths);
  await compact.click();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Source Control options" })).toBeVisible();
});

test("a settings draft merges another window's compact-folder preference and reports conflicting excluded paths", async ({ page, browser }) => {
  const fixture = loadFixture();
  const peer = await browser.newContext();
  try {
    const other = await peer.newPage();
    const [a, b] = await Promise.all([openRealGitTree(page, fixture), openRealGitTree(other, fixture)]);
    const options = /^(Source Control options|源代码管理选项)$/;
    await a.getByRole("button", { name: options }).click();
    const draft = page.getByTestId("gittree-options");
    const original = await draft.getByRole("textbox").inputValue();
    await draft.getByRole("textbox").fill("my-changes");
    await b.getByRole("button", { name: options }).click();
    const theirs = other.getByTestId("gittree-options");
    const peerCompact = theirs.getByRole("switch");
    const enabled = await peerCompact.getAttribute("aria-checked");
    await peerCompact.click();
    await theirs.getByRole("button", { name: "Save", exact: true }).click();
    await draft.getByRole("button", { name: "Save" }).click();
    await expect(a.getByRole("button", { name: "Source Control options" })).toBeVisible();

    await a.getByRole("button", { name: options }).click();
    await expect(draft.getByRole("textbox")).toHaveValue("my-changes");
    await expect(draft.getByRole("switch")).toHaveAttribute("aria-checked", enabled === "true" ? "false" : "true");
    await draft.getByRole("textbox").fill("draft-path");
    await b.getByRole("button", { name: options }).click();
    await theirs.getByRole("textbox").fill("concurrent-path");
    await theirs.getByRole("button", { name: "Save" }).click();
    await expect(theirs).toHaveCount(0);
    await draft.getByRole("button", { name: "Save" }).click();
    await expect(draft.getByRole("alert")).toBeVisible();
    await expect(draft.getByRole("textbox")).toHaveValue("draft-path");
    await draft.getByRole("button", { name: "Cancel" }).click();
    await a.getByRole("button", { name: options }).click();
    await expect(draft.getByRole("textbox")).toHaveValue("concurrent-path");
    await draft.getByRole("textbox").fill(original);
    await draft.getByRole("switch").click();
    await draft.getByRole("button", { name: "Save" }).click();
    await expect(a.getByRole("button", { name: "Source Control options" })).toBeVisible();
  } finally { await peer.close(); }
});
