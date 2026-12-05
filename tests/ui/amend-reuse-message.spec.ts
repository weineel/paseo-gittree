import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadFixture } from "./fixture.ts";
import { createUiRepository, expectWorkflowCompleted, gitInFixture, openRealGitTree, selectUiRepository } from "./host-helpers.ts";

test("amend reuses HEAD message and author, respects the index, and preserves a draft through smart staging", async ({ page }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "amend-reuse-ui");
  const git = (...args: string[]) => gitInFixture(fixture, repository.path, ...args);
  const stagedPath = "partially-staged.txt";
  const outsidePath = "unstaged.txt";
  const originalMessage = "Original multiline subject\n\nFirst paragraph of the original body.\nSecond body line.\n\nOriginal trailer: preserved\n";
  for (const path of [stagedPath, outsidePath]) await writeFile(join(repository.path, path), "base\n");
  await git("add", "--", stagedPath, outsidePath);
  await git("commit", "--quiet", "--author=Original UI Author <original-author@example.invalid>", "--date=2001-02-03T04:05:06+07:00", "--message", originalMessage);
  const metadata = async () => {
    const commit = await git("cat-file", "commit", "HEAD");
    return { author: commit.match(/^author (.+)$/m)?.[1], message: commit.slice(commit.indexOf("\n\n") + 2) };
  };
  const original = await metadata();
  expect(original.author).toContain("Original UI Author <original-author@example.invalid>");
  expect(original.message).toBe(originalMessage);
  const originalCount = await git("rev-list", "--count", "HEAD");
  await writeFile(join(repository.path, stagedPath), "staged version\n");
  await git("add", "--", stagedPath);
  await writeFile(join(repository.path, stagedPath), "staged version\nunstaged tail\n");
  await writeFile(join(repository.path, outsidePath), "outside unstaged version\n");

  // Observe the real host transport in memory; never replace RPC or persist frames.
  const previewActions: unknown[] = [];
  page.on("websocket", socket => socket.on("framesent", frame => {
    const visit = (value: unknown, depth = 0): void => {
      if (!value || depth > 12) return;
      if (typeof value === "string" && /^[\[{]/.test(value)) { try { visit(JSON.parse(value), depth + 1); } catch {} }
      else if (Array.isArray(value)) value.forEach(item => visit(item, depth + 1));
      else if (typeof value === "object") {
        const item = value as Record<string, unknown>;
        const input = item.input as { repositoryId?: string; action?: unknown } | undefined;
        if (item.type === "plugin.rpc.invoke.request" && item.method === "workflows.preview" && input?.repositoryId === repository.id) previewActions.push(input.action);
        Object.values(item).forEach(child => visit(child, depth + 1));
      }
    };
    try { visit(JSON.parse(typeof frame.payload === "string" ? frame.payload : frame.payload.toString())); } catch {}
  }));

  const panel = await openRealGitTree(page, fixture);
  const card = await selectUiRepository(page, repository);
  const workflow = card.getByTestId(`gittree-workflow-${repository.id}`);
  const controls = workflow.getByTestId(`gittree-commit-controls-${repository.id}`);
  const message = controls.getByRole("textbox", { name: "Commit message", exact: true });
  const dropdown = controls.getByRole("button", { name: "Commit options", exact: true });
  const menu = page.getByRole("menu", { name: "Commit options", exact: true });
  const reuse = menu.getByRole("menuitem", { name: "Amend (Reuse Last Message)", exact: true });
  const review = page.getByTestId(`gittree-workflow-review-${repository.id}`);
  const openReuse = async () => {
    await expect(dropdown).toBeEnabled();
    await dropdown.click();
    await expect(reuse).toBeEnabled();
    await reuse.click();
    await expect(review).toContainText("This rewrites the current HEAD commit.");
    await expect(review).toContainText("Reuse the current HEAD commit message.");
    expect(previewActions.at(-1)).toEqual({ kind: "amend", reuseMessage: true });
  };
  const confirm = async (before: string) => {
    await review.getByRole("button", { name: "Confirm operation", exact: true }).click();
    await expect(review).toHaveCount(0);
    await expect.poll(() => git("rev-parse", "HEAD")).not.toBe(before);
    await expectWorkflowCompleted(page, workflow, repository.path);
    await expect(dropdown).toBeEnabled();
    expect(await metadata()).toEqual(original);
    expect(await git("rev-list", "--count", "HEAD")).toBe(originalCount);
  };

  await test.step("an empty input opens the dropdown with only reuse-message amend enabled", async () => {
    await expect(message).toHaveValue("");
    await expect(controls.getByRole("button", { name: "Commit", exact: true })).toBeDisabled();
    await expect(dropdown).toBeEnabled();
    await dropdown.click();
    for (const name of ["Commit", "Commit (Amend)", "Commit & Push", "Commit & Sync"]) await expect(menu.getByRole("menuitem", { name, exact: true })).toBeDisabled();
    await expect(reuse).toBeEnabled();
    await reuse.click();
    await expect(review).toBeVisible();
    const before = await git("rev-parse", "HEAD");
    await expect(review).toContainText(before.trim());
    await review.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(review).toHaveCount(0);
    expect(await git("rev-parse", "HEAD")).toBe(before);
    expect(await git("diff", "--cached", "--name-only")).toBe(`${stagedPath}\n`);
    await expect(message).toHaveValue("");
  });

  await test.step("confirmed empty-message amend commits only the staged version", async () => {
    const before = await git("rev-parse", "HEAD");
    await openReuse();
    await expect(review.getByText(stagedPath, { exact: true })).toBeVisible();
    await expect(review.getByText(outsidePath, { exact: true })).toHaveCount(0);
    await confirm(before);
    expect(await git("show", `HEAD:${stagedPath}`)).toBe("staged version\n");
    expect(await git("show", `HEAD:${outsidePath}`)).toBe("base\n");
    expect(await git("diff", "--cached", "--name-only")).toBe("");
    expect(await git("diff", "--name-only")).toBe(`${stagedPath}\n${outsidePath}\n`);
    await expect(message).toHaveValue("");
  });

  await test.step("smart staging reviews all remaining paths and retains an ignored draft", async () => {
    const draft = "DO NOT USE THIS DRAFT\n\nKeep it after the amend.";
    await message.fill(draft);
    const before = await git("rev-parse", "HEAD");
    await openReuse();
    await expect(review).toContainText("No changes are staged. Stage all the listed changes and commit?");
    for (const path of [stagedPath, outsidePath]) await expect(review.getByText(path, { exact: true })).toBeVisible();
    await expect(review).not.toContainText(draft);
    await review.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(review).toHaveCount(0);
    expect(await git("rev-parse", "HEAD")).toBe(before);
    expect(await git("diff", "--cached", "--name-only")).toBe("");
    await expect(message).toHaveValue(draft);
    await openReuse();
    await confirm(before);
    expect(await git("show", `HEAD:${stagedPath}`)).toBe("staged version\nunstaged tail\n");
    expect(await git("show", `HEAD:${outsidePath}`)).toBe("outside unstaged version\n");
    expect(await git("status", "--porcelain=v2")).toBe("");
    await expect(message).toHaveValue(draft);
  });

  await writeFile(join(fixture.output, "amend-reuse-message-ui-summary.json"), JSON.stringify({
    hostVersion: fixture.daemonVersion, sourceFingerprint: fixture.sourceFingerprint,
    emptyMessageMenu: true, requiredMessageItemsDisabled: true, exactReuseAction: true,
    originalMultilineMessageAndAuthorPreserved: true, stagedOnly: true,
    smartStageAll: true, cancellationPreservesIndex: true, ignoredDraftPreserved: true,
    previewRequests: previewActions.length,
    coverage: "Real Paseo Web host and actual Git commits; transport observed in memory without mocked RPC",
  }, null, 2));
});
