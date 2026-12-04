import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadFixture } from "./fixture.ts";
import { createUiRepository, gitInFixture, openRealGitTree, selectUiRepository } from "./host-helpers.ts";

test("Traditional Chinese updates the workspace, an open Diff, and existing operation records", async ({ page, browser }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "traditional-chinese");
  const relative = "copy.txt";
  const file = join(repository.path, relative);
  const git = (...args: string[]) => gitInFixture(fixture, repository.path, ...args);
  await writeFile(file, "original\n");
  await git("add", "--", relative);
  await git("commit", "-qm", "Tracked fixture text");
  await writeFile(file, "staged text\n");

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

  const peer = await browser.newContext();
  const options = page.getByTestId("gittree-options");
  const compact = options.getByRole("switch");
  let originalCompact: string | null = null;
  try {
    const other = await peer.newPage();
    await openRealGitTree(other, fixture);
    const otherCard = await selectUiRepository(other, repository);
    await otherCard.getByTestId("gittree-change-tree-index").getByRole("button", { name: /Open diff:.*copy\.txt/ }).click();
    const diff = other.getByTestId("gittree-diff");
    await expect(diff).toContainText("staged text");

    await panel.getByRole("button", { name: "Source Control options", exact: true }).click();
    originalCompact = await compact.getAttribute("aria-checked");
    await compact.click();
    await options.getByRole("radio", { name: "繁體中文", exact: true }).click();
    await options.getByRole("button", { name: "Save", exact: true }).click();
    await expect(panel.getByRole("button", { name: "原始碼控制選項", exact: true })).toBeVisible();
    await expect(panel.getByTestId(`gittree-history-${repository.id}`).getByRole("button", { name: /檢視提交: Tracked fixture text/ })).toBeVisible();
    await expect(record).toContainText("檔案變更");
    await expect(record).not.toContainText("Operation completed");
    await expect(diff.getByRole("button", { name: "關閉 diff", exact: true })).toBeVisible();
    await expect(other.getByTestId(/^workspace-tab-.*file-diff$/)).toContainText("GitTree Diff");
    await expect(diff).toContainText("staged text");

    await page.reload();
    await panel.getByRole("button", { name: "原始碼控制選項", exact: true }).click();
    await expect(options.getByRole("radio", { name: "繁體中文", exact: true })).toBeChecked();
    await expect(compact).toHaveAttribute("aria-checked", originalCompact === "true" ? "false" : "true");
  } finally {
    await peer.close();
    const translatedOptions = panel.getByRole("button", { name: "原始碼控制選項", exact: true });
    if (await translatedOptions.isVisible()) {
      if (!(await options.isVisible())) await translatedOptions.click();
      if (originalCompact !== null && await compact.getAttribute("aria-checked") !== originalCompact) await compact.click();
      await options.getByRole("radio", { name: "English", exact: true }).click();
      await options.getByRole("button", { name: "儲存", exact: true }).click();
      await expect(panel.getByRole("button", { name: "Source Control options", exact: true })).toBeVisible();
    }
  }
});
