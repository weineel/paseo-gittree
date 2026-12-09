import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadFixture } from "./fixture.ts";
import { createUiRepository, focusPluginPanel, gitInFixture, openRealGitTree, selectUiRepository } from "./host-helpers.ts";

test("Graph copies the right-clicked commit ID and full message without changing the open diff", async ({ page, context }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "commit-menu-copy");
  const git = (...args: string[]) => gitInFixture(fixture, repository.path, ...args);
  await writeFile(join(repository.path, "old.txt"), "content from the first commit\n");
  await git("add", "old.txt");
  await git("commit", "-qm", "First commit");
  const first = (await git("rev-parse", "HEAD")).trim();
  await git("commit", "-q", "--allow-empty", "--cleanup=verbatim", "-m", "Second commit\n\nFull body with a trailing space \nFinal line\n\n");
  const second = (await git("rev-parse", "HEAD")).trim();
  const object = await git("cat-file", "commit", second);
  const message = object.slice(object.indexOf("\n\n") + 2);
  await git("-c", "i18n.commitEncoding=git-encoding-unavailable", "commit", "-qm", "Unrecognized encoding", "--allow-empty");
  const unavailable = (await git("rev-parse", "HEAD")).trim();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: fixture.baseURL });

  const panel = await openRealGitTree(page, fixture);
  const card = await selectUiRepository(page, repository);
  await card.getByTestId(`gittree-commit-message-${repository.id}`).click();
  const graph = panel.getByTestId(`gittree-history-${repository.id}`);
  await graph.getByTestId(`gittree-history-commit-${first}`).click();
  const selected = graph.getByRole("button", { name: /^Inspect history file: old\.txt/ });
  await selected.click();
  const diff = page.getByTestId("gittree-history-file");
  await expect(diff).toContainText("content from the first commit");
  await focusPluginPanel(page, "source-control");

  const target = graph.getByTestId(`gittree-history-commit-${second}`);
  const menu = page.getByRole("menu", { name: "Commit actions" });
  await target.click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "Add to Session" })).toBeDisabled();
  await expect(menu.getByRole("menuitem", { name: "Explain Changes in Session" })).toBeDisabled();
  await expect(menu).toContainText("Open a session in this workspace first.");
  await page.keyboard.press("Escape");
  const copy = async (label: string, value: string) => {
    await target.getByText("Second commit", { exact: true }).click({ button: "right" });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: label }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(value);
  };
  await copy("Copy Commit ID", second);
  await copy("Copy Commit Message", message);
  await graph.getByTestId(`gittree-history-commit-${unavailable}`).click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Copy Commit Message" }).click();
  await expect(page.getByText(/Could not read the full commit message\./)).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(message);
  await expect(target).toHaveAttribute("aria-expanded", "false");
  await expect(selected).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
  await focusPluginPanel(page, "file-diff");
  await expect(diff).toContainText("content from the first commit");
});

test("Graph creates and refreshes historical branch and tag references across search and pagination", async ({ page }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "commit-menu-refs");
  const git = (...args: string[]) => gitInFixture(fixture, repository.path, ...args);
  for (let index = 0; index < 51; index++) await git("commit", "-qm", `Graph history entry ${index}`, "--allow-empty");
  await Promise.all(Array.from({ length: 106 }, (_, index) => writeFile(join(repository.path, `file-${String(index).padStart(3, "0")}.txt`), "history file\n")));
  await git("add", ".");
  await git("commit", "-qm", "Graph history entry 51");
  const head = (await git("rev-parse", "HEAD")).trim();
  const historical = (await git("rev-parse", "HEAD~50")).trim();
  const panel = await openRealGitTree(page, fixture);
  const card = await selectUiRepository(page, repository);
  await card.getByTestId(`gittree-commit-message-${repository.id}`).click();
  const graph = panel.getByTestId(`gittree-history-${repository.id}`);
  await expect(graph.getByTestId(`gittree-history-commit-${head}`)).toBeVisible();
  const filter = graph.getByTestId("gittree-history-filter");
  const filterButton = graph.getByRole("button", { name: "Filter history references" });
  const applyMessage = async (value: string) => {
    await filterButton.click();
    await filter.getByRole("button", { name: "Current branch", exact: true }).click();
    await filter.getByRole("textbox", { name: "Commit message" }).fill(value);
    await filter.getByRole("button", { name: "Apply", exact: true }).click();
  };
  await applyMessage("Graph history");
  const more = graph.getByRole("button", { name: "Load more commits", exact: true });
  const viewport = graph.getByTestId("gittree-history-rows");
  const scrollTo = async (target: typeof more) => {
    const bounds = await viewport.boundingBox();
    expect(bounds).not.toBeNull();
    await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
    await expect(async () => {
      if (!await target.isVisible()) await page.mouse.wheel(0, 650);
      await expect(target).toBeVisible({ timeout: 600 });
    }).toPass();
    await target.scrollIntoViewIfNeeded();
  };
  await expect(filter).toHaveCount(0);
  await graph.getByTestId(`gittree-history-commit-${head}`).click();
  const moreFiles = graph.getByRole("button", { name: "Load more files", exact: true });
  await scrollTo(moreFiles);
  await moreFiles.click();
  await expect(moreFiles).toHaveCount(0);
  await scrollTo(more);
  await more.click();
  const row = graph.getByTestId(`gittree-history-commit-${historical}`);
  await expect(row).toBeVisible();
  await row.scrollIntoViewIfNeeded();
  expect(await viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(100);

  const menu = page.getByRole("menu", { name: "Commit actions" });
  const dialog = page.getByTestId("gittree-history-create-ref");
  const create = async (action: "Create branch" | "Create tag", name: string, checkout = false) => {
    await row.click({ button: "right" });
    await menu.getByRole("menuitem", { name: action }).click();
    await expect(dialog).toContainText(historical);
    await dialog.getByRole("textbox", { name: action === "Create branch" ? "New branch name" : "Tag name" }).fill(name);
    if (action === "Create branch") {
      const switchToBranch = dialog.getByRole("checkbox", { name: "Switch to the new branch" });
      await expect(switchToBranch).not.toBeChecked();
      if (checkout) await switchToBranch.click();
    }
    const before = await viewport.evaluate(element => ({ top: element.scrollTop, limit: element.scrollHeight - element.clientHeight }));
    await dialog.getByRole("button", { name: action, exact: true }).click();
    return before;
  };
  const before = await create("Create branch", "from-graph");
  await expect(row.getByText("from-graph", { exact: true })).toBeVisible();
  expect((await git("rev-parse", "refs/heads/from-graph")).trim()).toBe(historical);
  expect((await git("rev-parse", "HEAD")).trim()).toBe(head);
  await expect.poll(() => viewport.evaluate(element => ({ top: element.scrollTop, limit: element.scrollHeight - element.clientHeight }))).toEqual(before);
  await create("Create tag", "v-history");
  await expect(row.getByText("v-history", { exact: true })).toBeVisible();
  expect((await git("cat-file", "-t", "refs/tags/v-history")).trim()).toBe("commit");
  expect((await git("rev-parse", "refs/tags/v-history")).trim()).toBe(historical);

  await create("Create tag", "v-history");
  await expect(dialog.getByRole("alert")).toContainText("A local tag already has this name.");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await create("Create branch", "switch-to-history", true);
  await expect(dialog).toHaveCount(0);
  expect((await git("symbolic-ref", "--short", "HEAD")).trim()).toBe("switch-to-history");
  expect((await git("rev-parse", "HEAD")).trim()).toBe(historical);
  await expect(graph.getByTestId(`gittree-history-commit-${head}`)).toHaveCount(0);
  await expect(row).toBeVisible();
  await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBe(0);
});
