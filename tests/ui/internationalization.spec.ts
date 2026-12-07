import { expect, test } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { loadFixture, repositoryId } from "./fixture.ts";
import { createUiRepository, gitInFixture, openRealGitTree, selectUiRepository, switchPaseoLanguage } from "./host-helpers.ts";

test("Paseo language updates open panels, existing logs and clipboard commands independently of another client", async ({ page, browser, context }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "paseo-language");
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: fixture.baseURL });
  const relative = "01/copy.txt";
  const file = join(repository.path, relative);
  const changedFileId = `gittree-file-${JSON.stringify([repository.id, "index", "file", relative])}`;
  const git = (...args: string[]) => gitInFixture(fixture, repository.path, ...args);
  await mkdir(dirname(file));
  await writeFile(file, "original\n");
  await git("add", "--", relative);
  await git("commit", "-qm", "Tracked fixture text");
  await git("branch", "-m", "01/ui/locale-check");
  const head = (await git("rev-parse", "HEAD")).trim();
  await writeFile(file, "staged text\n");

  const preferencesFile = join(fixture.home, "plugin-settings", "paseo-gittree", "preferences.json");
  const baseline = await readFile(preferencesFile, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return '{"version":1,"values":{"workspaces":{}}}';
  });
  const legacy = JSON.parse(baseline);
  const oldWorkspace = legacy.values.workspaces[fixture.workspaceId];
  legacy.values.language = "zh-TW";
  legacy.values.workspaces[fixture.workspaceId] = {
    ...oldWorkspace,
    view: "list",
    exclusions: ["legacy-excluded"],
    selectionInitialized: true,
    selectedRepositories: [repository.id, ...Object.values(fixture.repositories).map(repositoryId)],
  };
  await mkdir(dirname(preferencesFile), { recursive: true });
  await writeFile(preferencesFile, JSON.stringify(legacy), { mode: 0o600 });

  const peer = await browser.newContext();
  try {
    const panel = await openRealGitTree(page, fixture);
    const card = await selectUiRepository(page, repository);
    await card.getByRole("button", { name: `Stage: ${repository.path} · Changes (1 shown file)`, exact: true }).click();
    await expect.poll(() => git("show", `:${relative}`)).toBe("staged text\n");
    const logs = panel.getByTestId("gittree-log-toggle");
    if (await logs.getAttribute("aria-expanded") !== "true") await logs.click();
    const record = panel.getByTestId("gittree-log-record").filter({ hasText: relative });
    await expect(record).toContainText("File changes");
    await expect(record).toContainText("Operation completed");
    await card.getByRole("textbox", { name: "Commit message", exact: true }).click();

    const other = await peer.newPage();
    const otherPanel = await openRealGitTree(other, fixture);
    await expect(otherPanel.getByRole("button", { name: "Source Control options", exact: true })).toBeVisible();

    await panel.getByRole("button", { name: "Source Control options", exact: true }).click();
    const options = page.getByTestId("gittree-options");
    await expect(options.getByRole("radio")).toHaveCount(0);
    await expect(options.getByRole("textbox", { name: "Excluded paths", exact: true })).toHaveValue("legacy-excluded");
    await options.getByRole("switch").click();
    await options.getByRole("button", { name: "Save", exact: true }).click();
    await expect(options).toHaveCount(0);
    const saved = JSON.parse(await readFile(preferencesFile, "utf8")).values;
    expect(saved).not.toHaveProperty("language");
    expect(saved.workspaces[fixture.workspaceId]).toMatchObject({
      view: "list",
      exclusions: ["legacy-excluded"],
      selectedRepositories: expect.arrayContaining([repository.id]),
    });

    await switchPaseoLanguage(page, "System", /^简体中文/);
    await expect(card).toBeVisible();
    await expect(panel.getByRole("button", { name: "源代码管理选项", exact: true })).toBeVisible();
    await expect(record).toContainText("文件变更");
    await expect(record).not.toContainText("Operation completed");
    await expect(otherPanel.getByRole("button", { name: "Source Control options", exact: true })).toBeVisible();

    await card.getByTestId(changedFileId).getByRole("button", { name: /^查看差异:/ }).click();
    const diff = page.getByTestId("gittree-diff");
    await expect(diff).toContainText("staged text");
    await expect(diff.getByRole("button", { name: "关闭 diff", exact: true })).toBeVisible();
    await switchPaseoLanguage(page, "简体中文", /^العربية/);
    await expect(diff).toContainText("staged text");
    await expect(page.getByTestId(/^workspace-tab-.*file-diff$/)).toContainText("فروقات GitTree");
    await expect(diff.getByRole("button", { name: "إغلاق الفروقات", exact: true })).toBeVisible();
    await expect(diff).toHaveCSS("direction", "ltr");

    await page.getByTestId(/^workspace-tab-.*source-control$/).click();
    await expect(card).toBeVisible();
    await expect(record).toContainText("تغييرات الملفات");
    const changedFile = card.getByTestId(changedFileId).getByRole("button", { name: /^فتح الفروقات:/ });
    await expect(changedFile).toHaveCSS("direction", "ltr");
    await expect(card).toContainText("01/ui/locale-check");
    const commit = panel.getByTestId(`gittree-history-commit-${head}`);
    await expect(commit).toBeVisible();
    await expect(commit).toHaveAccessibleName(new RegExp(head));
    await expect(card.getByRole("button", { name: /ملف معروض/ }).first()).toBeVisible();
    await changedFile.click({ button: "right" });
    await page.getByRole("menuitem", { name: "نسخ المسار النسبي", exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(join("paseo-language", relative));

    const controls = card.getByTestId(`gittree-commit-controls-${repository.id}`);
    await controls.getByRole("button", { name: "خيارات الالتزام", exact: true }).click();
    await page.getByRole("menuitem", { name: "تعديل الإيداع (استخدام الرسالة السابقة)", exact: true }).click();
    const review = page.getByTestId(`gittree-workflow-review-${repository.id}`);
    for (const identifier of ["01/ui/locale-check", head]) {
      const item = review.getByText(identifier, { exact: true });
      await expect(item).toBeVisible();
      await item.evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
      });
      await page.keyboard.press(process.platform === "darwin" ? "Meta+c" : "Control+c");
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(identifier);
    }
    await page.keyboard.press("Escape");
    await expect(review).toHaveCount(0);
    expect((await git("rev-parse", "HEAD")).trim()).toBe(head);

    const untracked = ".env.local";
    await writeFile(join(repository.path, untracked), "UNTRACKED=fixture\n");
    const untrackedRow = card.getByTestId(`gittree-file-${JSON.stringify([repository.id, "worktree", "file", untracked])}`);
    await untrackedRow.getByRole("button", { name: /^تجاهل:/ }).click();
    const discard = page.getByTestId("gittree-discard-review");
    await expect(discard.getByText(untracked, { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(discard).toHaveCount(0);
    await expect(untrackedRow).toBeVisible();

    await switchPaseoLanguage(page, "العربية", /^نظام$/);
    await expect(panel.getByRole("button", { name: "Source Control options", exact: true })).toBeVisible();
  } finally {
    await peer.close();
    await page.close();
    await writeFile(preferencesFile, baseline, { mode: 0o600 });
  }
});
