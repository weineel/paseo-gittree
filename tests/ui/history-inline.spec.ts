import { expect, test } from "@playwright/test";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadFixture } from "./fixture.ts";
import { createUiRepository, gitInFixture, openRealGitTree, selectUiRepository } from "./host-helpers.ts";

test("working and staged file icons match Graph in tree and list views", async ({ page }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "shared-file-icons");
  const git = (...args: string[]) => gitInFixture(fixture, repository.path, ...args);
  const codePath = "service.TS", textPath = "notes.txt";
  await writeFile(join(repository.path, codePath), "export const service = true;\n");
  await writeFile(join(repository.path, textPath), "Notes\n");
  await git("add", "--", codePath, textPath);
  await git("commit", "-qm", "Add service and notes");
  const oid = (await git("rev-parse", "HEAD")).trim();
  await unlink(join(repository.path, codePath));
  await writeFile(join(repository.path, textPath), "Updated notes\n");
  await git("add", "--", textPath);

  const panel = await openRealGitTree(page, fixture);
  const card = await selectUiRepository(page, repository);
  await card.getByTestId(`gittree-commit-message-${repository.id}`).click();
  const graph = panel.getByTestId(`gittree-history-${repository.id}`);
  await graph.getByTestId(`gittree-history-commit-${oid}`).click();
  const graphFile = (path: string) => graph.getByRole("button", { name: `Inspect history file: ${path} · Added`, exact: true });
  const changeFile = (group: "worktree" | "index", path: string) => card.getByTestId(`gittree-file-${JSON.stringify([repository.id, group, "file", path])}`);
  const deleted = changeFile("worktree", codePath);
  const staged = changeFile("index", textPath);
  const icon = (row: ReturnType<typeof graphFile>) => row.locator("svg").evaluate(svg => ({
    shape: svg.innerHTML,
    stroke: svg.getAttribute("stroke"),
    width: svg.getAttribute("width"),
    height: svg.getAttribute("height"),
  }));

  const codeIcon = await icon(graphFile(codePath));
  const textIcon = await icon(graphFile(textPath));
  expect(codeIcon.shape).not.toEqual(textIcon.shape);
  expect(await icon(deleted.getByTestId("gittree-row-content"))).toEqual(codeIcon);
  expect(await icon(staged.getByTestId("gittree-row-content"))).toEqual(textIcon);
  await expect(deleted.getByText("D", { exact: true })).toBeVisible();
  await expect(staged.getByText("M", { exact: true })).toBeVisible();

  await panel.getByRole("button", { name: "List", exact: true }).click();
  await expect(panel.getByRole("button", { name: "List", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(await icon(deleted.getByTestId("gittree-row-content"))).toEqual(codeIcon);
  expect(await icon(staged.getByTestId("gittree-row-content"))).toEqual(textIcon);
  await panel.getByRole("button", { name: "Tree", exact: true }).click();
});

test("Graph aligns tracks and inline file trees, restores expansions after filtering and shows the chosen commit's file", async ({ page }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "history-inline");
  const git = (...args: string[]) => gitInFixture(fixture, repository.path, ...args);
  await git("config", "user.name", "Graph Author");
  await git("config", "user.email", "author@graph.invalid");
  const relative = "core/ai_alert/issue_execution_service.py";
  const path = join(repository.path, relative);
  await mkdir(join(repository.path, "core", "ai_alert"), { recursive: true });
  const commit = async (message: string) => {
    await git("add", ".");
    await git("commit", "-qm", message);
    return (await git("rev-parse", "HEAD")).trim();
  };
  await writeFile(path, "state = 'queued'\n");
  const root = await commit("Create alert service");
  await git("switch", "-qc", "feature/issue-session");
  await writeFile(path, "state = 'running'\n");
  const first = await commit("Start alert session\n\nTrack [PBI-9935]");
  await writeFile(path, "state = 'resolved'\n");
  const second = await commit("Resolve alert session\n\nTrack [PBI-9935]");
  await git("switch", "-q", "main");
  await writeFile(join(repository.path, "README.md"), "Alerts\n");
  await commit("Document alerts");
  await git("merge", "-q", "--no-ff", "feature/issue-session", "-m", "Merge issue-session into main");
  const head = (await git("rev-parse", "HEAD")).trim();
  await git("update-ref", "refs/remotes/origin/main", head);
  await page.emulateMedia({ colorScheme: "dark" });
  const panel = await openRealGitTree(page, fixture);
  await selectUiRepository(page, repository);
  await panel.getByRole("button", { name: `Collapse or expand repository: ${repository.path}`, exact: true }).click();
  const graph = panel.getByTestId(`gittree-history-${repository.id}`);
  const row = (oid: string) => graph.getByTestId("gittree-history-commit-" + oid);
  const child = (oid: string) => graph.getByTestId("gittree-history-child-" + oid);
  const file = (oid: string) => child(oid).getByRole("button", { name: "Inspect history file: " + relative + " · Modified", exact: true });
  const info = graph.getByRole("button", { name: "Commit information", exact: true });
  await row(root).click();
  await info.click();
  await expect(child(root).getByText("Create alert service", { exact: true })).toHaveCount(1);
  await row(root).click();
  await row(first).click();
  await info.click();
  await expect(child(first).getByText("Start alert session Track [PBI-9935]", { exact: true })).toBeVisible();
  await expect(child(first).getByText("Start alert session", { exact: true })).toHaveCount(0);
  await info.click();
  await row(second).click();
  await expect(file(first)).toBeVisible();
  await expect(file(second)).toBeVisible();
  const folder = child(second).getByRole("button", { name: "Collapse folder: core/ai_alert", exact: true });
  await expect(folder.getByText("core/ai_alert", { exact: true })).toBeVisible();
  await expect(row(head).getByTestId("gittree-graph-head")).toBeVisible();
  const title = row(second).getByText("Resolve alert session", { exact: true });
  const author = row(second).getByText("Graph Author", { exact: true });
  const a = (await title.boundingBox())!, b = (await author.boundingBox())!;
  expect(Math.abs(a.y + a.height / 2 - b.y - b.height / 2)).toBeLessThan(3);
  expect(b.x - a.x - a.width).toBeLessThan(15);
  expect((await row(root).getByText("Create alert service", { exact: true }).boundingBox())!.x).toBeLessThan(a.x);
  await page.mouse.move(0, 0);
  const bounds = (await graph.boundingBox())!, last = (await row(root).boundingBox())!;
  await page.screenshot({ path: join(fixture.output, "graph-inline-tree.png"), animations: "disabled",
    clip: { ...bounds, height: Math.min(bounds.height, last.y + last.height + 6 - bounds.y) } });
  await folder.click();
  await expect(file(second)).toHaveCount(0);
  await expect(file(first)).toBeVisible();
  await panel.getByRole("button", { name: "List", exact: true }).click();
  await expect(file(second).getByText(relative, { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Tree", exact: true }).click();
  await expect(file(second)).toHaveCount(0);

  const edit = graph.getByRole("button", { name: "Filter history references", exact: true });
  const form = graph.getByTestId("gittree-history-filter");
  await edit.click();
  await form.getByRole("textbox", { name: "Commit message" }).fill("missing commit");
  await expect(row(root)).toBeVisible();
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await edit.click();
  await expect(form.getByRole("textbox", { name: "Commit message" })).toHaveValue("");
  await form.getByRole("textbox", { name: "Author name or email" }).fill("AUTHOR@GRAPH");
  await form.getByRole("textbox", { name: "Commit message" }).fill("[pbi-9935]");
  await form.getByRole("textbox", { name: "SHA prefix" }).fill(second.slice(0, 7));
  await form.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(row(first)).toHaveCount(0);
  await expect(row(second)).toHaveAttribute("aria-expanded", "true");
  await expect(graph.getByTestId("gittree-graph-node")).toHaveCount(0);
  await row(second).click();
  // Evict the original snapshot through the real filter UI (the daemon retains 20).
  // Restoring the graph now needs new file tokens, but keeps its old expansion choices.
  for (let i = 0; i < 20; i++) {
    await edit.click();
    await form.getByRole("textbox", { name: "Commit message" }).fill("unmatched " + i);
    await form.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(form).toBeHidden();
  }
  await edit.click();
  for (const box of await form.getByRole("textbox").all()) await box.fill("");
  await form.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(file(first)).toBeVisible();
  await expect(row(second)).toHaveAttribute("aria-expanded", "true");
  await child(second).getByRole("button", { name: "Expand folder: core/ai_alert" }).click();

  const diff = page.getByTestId("gittree-history-file");
  await file(first).click();
  await expect(diff).toContainText("state = 'running'");
  await expect(diff).not.toContainText("state = 'resolved'");
  await diff.getByRole("button", { name: "Close diff" }).click();
  await page.mouse.move(0, 0);
  await expect(file(first)).toHaveAttribute("aria-pressed", "true");
  await expect(file(second)).toHaveAttribute("aria-pressed", "false");
  const selectedFill = await file(first).evaluate(button => Array.from(button.children).some(child => {
    const style = getComputedStyle(child);
    return style.position === "absolute" && style.backgroundColor !== "rgba(0, 0, 0, 0)" &&
      child.getBoundingClientRect().width >= button.clientWidth - 2 && Number(style.opacity) > 0;
  }));
  expect(selectedFill).toBe(true);
  await expect(page.getByTestId("gittree-tooltip")).toBeHidden();
  await page.screenshot({ path: join(fixture.output, "graph-selected-file.png"), animations: "disabled",
    clip: { ...bounds, height: Math.min(bounds.height, last.y + last.height + 6 - bounds.y) } });
  await panel.getByRole("button", { name: "List", exact: true }).click();
  await expect(file(first)).toHaveAttribute("aria-pressed", "true");
  await file(second).click();
  await expect(diff).toContainText("state = 'resolved'");
  await expect(diff.getByTestId("gittree-diff-change-count")).toHaveText("1 / 1");
  await expect(diff.getByRole("button", { name: /Stage|Discard/ })).toHaveCount(0);
  await diff.getByRole("button", { name: "Close diff" }).click();
  await expect(file(first)).toHaveAttribute("aria-pressed", "false");
  await expect(file(second)).toHaveAttribute("aria-pressed", "true");
  const refresh = graph.getByRole("button", { name: "Refresh history", exact: true });
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(file(second)).toHaveAttribute("aria-pressed", "true");
  await panel.getByRole("button", { name: "Tree", exact: true }).click();
  await expect(file(second)).toHaveAttribute("aria-pressed", "true");
});
