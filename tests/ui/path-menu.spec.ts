import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileId, folderId, loadFixture, repositoryId } from "./fixture.ts";
import { createUiRepository, fixtureGitEnvironment, focusPluginPanel, gitInFixture, openRealGitTree, selectUiRepository } from "./host-helpers.ts";

test("Changes copies the right-clicked file and compact directory relative to the Paseo workspace", async ({ page, context }) => {
  const fixture = loadFixture();
  const { alpha } = fixture.repositories;
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: fixture.baseURL });
  const panel = await openRealGitTree(page, fixture);
  const file = panel.getByTestId(fileId(alpha, "worktree", alpha.partial));
  await file.getByRole("button", { name: /^Open diff:/ }).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Copy path" });
  const commands = menu.getByRole("menuitem");
  await expect(commands).toHaveText(["Copy absolute path", "Copy relative path"]);
  await commands.nth(1).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(join("alpha", "src", "deep", "partial.txt"));
  const folder = panel.getByTestId(folderId(alpha, "worktree", "src/deep")).getByRole("button", { name: /^Collapse folder:/ });
  // While the file menu is open, the next secondary click must retarget the command.
  await file.getByRole("button", { name: /^Open diff:/ }).click({ button: "right" });
  await folder.click({ button: "right" });
  await commands.first().click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(join(alpha.path, "src", "deep"));
  await expect(folder).toHaveAttribute("aria-expanded", "true");
  await panel.getByRole("button", { name: "List", exact: true }).click();
  await file.click({ button: "right" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  const input = panel.getByTestId(`gittree-commit-message-${repositoryId(alpha)}`);
  expect(await input.evaluate(element => element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })))).toBe(true);
  await expect(menu).toHaveCount(0);
  await panel.getByRole("button", { name: "Tree", exact: true }).click();
});

test("Graph copies renamed and deleted paths without selecting a word or changing the open diff", async ({ page, context }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "path-menu-history");
  const git = (...args: string[]) => gitInFixture(fixture, repository.path, ...args);
  await mkdir(join(repository.path, "src", "deep"), { recursive: true });
  await writeFile(join(repository.path, "old.ts"), "renamed content\n");
  await writeFile(join(repository.path, "src", "deep", "removed.ts"), "deleted content\n");
  await git("add", ".");
  await git("commit", "-qm", "Add both paths");
  await git("mv", "old.ts", "src/deep/new-name.ts");
  await git("rm", "src/deep/removed.ts");
  await writeFile(join(repository.path, "src", "deep", "literal�.txt"), "valid name");
  await git("add", "--", "src/deep/literal�.txt");
  const blob = (await git("rev-parse", ":src/deep/literal�.txt")).trim();
  // Git trees can contain filename bytes the local macOS filesystem cannot store.
  execFileSync("git", ["-C", repository.path, "update-index", "-z", "--index-info"], { env: fixtureGitEnvironment(), input: Buffer.concat([
    Buffer.from(`100644 ${blob}\tsrc/deep/bad`), Buffer.from([0xff]), Buffer.from(".txt\0"),
  ]) });
  await git("commit", "-qm", "Rename and delete");
  const oid = (await git("rev-parse", "HEAD")).trim();
  await git("add", "-u");
  await git("commit", "-qm", "Remove the byte-only path from the checkout");
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: fixture.baseURL });

  const panel = await openRealGitTree(page, fixture);
  const card = await selectUiRepository(page, repository);
  await card.getByTestId(`gittree-commit-message-${repository.id}`).click();
  const graph = panel.getByTestId(`gittree-history-${repository.id}`);
  await graph.getByTestId(`gittree-history-commit-${oid}`).click();
  const folder = graph.getByRole("button", { name: "Collapse folder: src/deep", exact: true });
  const menu = page.getByRole("menu", { name: "Copy path" });
  await folder.getByText("src/deep", { exact: true }).click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Copy absolute path" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(join(repository.path, "src", "deep"));
  await expect(folder).toHaveAttribute("aria-expanded", "true");

  await panel.getByRole("button", { name: "List", exact: true }).click();
  const deleted = graph.getByRole("button", { name: /Inspect history file: src\/deep\/removed.ts/ });
  const renamed = graph.getByRole("button", { name: /Inspect history file: src\/deep\/new-name.ts/ });
  await deleted.click();
  const diff = page.getByTestId("gittree-history-file");
  await expect(diff).toContainText("deleted content");
  await focusPluginPanel(page, "source-control");
  await renamed.getByText(/old.ts → /).click({ button: "right" });
  await expect(menu).toBeVisible();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
  await menu.getByRole("menuitem", { name: "Copy relative path" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(join("path-menu-history", "src", "deep", "new-name.ts"));
  await expect(deleted).toHaveAttribute("aria-pressed", "true");
  await deleted.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Copy absolute path" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(join(repository.path, "src", "deep", "removed.ts"));
  const literal = graph.getByRole("button", { name: /Inspect history file: src\/deep\/literal�.txt/ });
  await literal.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Copy relative path" }).click();
  const expected = join("path-menu-history", "src", "deep", "literal�.txt");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
  await graph.getByRole("button", { name: /Inspect history file: src\/deep\/bad�.txt/ }).click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Copy relative path" }).click();
  await expect(page.getByText("This Git path cannot be copied exactly as text.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
  await panel.getByRole("button", { name: "Tree", exact: true }).click();
  await focusPluginPanel(page, "file-diff");
  await expect(diff).toContainText("deleted content");
});
