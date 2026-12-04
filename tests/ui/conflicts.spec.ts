import { expectLog, showLogs, focusPluginPanel, expectWorkflowCompleted } from "./host-helpers.ts";
import { expect, test } from "@playwright/test";
import { access, chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadFixture } from "./fixture.ts";
import { closeWorkflowMenu, createUiRepository, gitInFixture, openRealGitTree, openWorkflowMenu, selectUiRepository } from "./host-helpers.ts";

test("real conflict editor preserves drafts and stale guards through save, resolution and continue", async ({ page }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "conflict-ui");
  const file = "conflict.txt";
  const path = join(repository.path, file);
  const git = (...args: string[]) => gitInFixture(fixture, repository.path, ...args);
  const commit = async (content: string, message: string) => {
    await writeFile(path, content);
    await git("add", "--", file);
    await git("commit", "--quiet", "--message", message);
  };
  await commit("UI_CONFLICT_BASE\n", "Conflict UI base");
  await git("switch", "--quiet", "--create", "ui/conflict-side");
  await commit("UI_CONFLICT_SIDE\n", "Conflict UI side");
  const side = (await git("rev-parse", "HEAD")).trim();
  await git("switch", "--quiet", "main");
  await commit("UI_CONFLICT_MAIN\n", "Conflict UI main");

  const completed: string[] = [];
  const editor = page.getByTestId("gittree-conflict-editor");
  const content = editor.getByTestId("gittree-conflict-content");
  const workflow = page.getByTestId(`gittree-workflow-${repository.id}`);
  const review = page.getByTestId(`gittree-workflow-review-${repository.id}`);
  const step = async (name: string, work: () => Promise<void>) => { console.log(`Conflict step: ${name}`); await test.step(name, work); completed.push(name); };
  const conflictRow = workflow.getByTestId("gittree-change-tree-conflict").getByRole("button", { name: /^Open diff:/ });
  const openEditor = async () => {
    const menu = await openWorkflowMenu(page, repository.id, "Merge, rebase and cherry-pick");
    await menu.getByRole("button", { name: `View or edit conflict: ${file}`, exact: true }).click();
    await expect(content).toBeEditable();
  };
  const marker = join(repository.path, ".git", "ui-read-started");
  const release = join(repository.path, ".git", "ui-read-release");
  const hold = join(repository.path, ".git", "ui-read-hold");
  let gateConfigured = false;
  let reloadDisabledObserved = false;

  try {
    await step("starts a real merge and opens the conflicted file in the plugin editor", async () => {
      await openRealGitTree(page, fixture);
      await selectUiRepository(page, repository);
      const menu = await openWorkflowMenu(page, repository.id, "Merge, rebase and cherry-pick");
      await expect(menu.getByRole("radio", { name: "ui/conflict-side", exact: true })).toContainText(side);
      await menu.getByRole("radio", { name: "ui/conflict-side", exact: true }).click();
      await menu.getByRole("button", { name: "Merge selected reference", exact: true }).click();
      await expect(workflow.getByRole("button", { name: "Continue operation", exact: true })).toBeDisabled();
      await conflictRow.click();
      await expect(content).toBeEditable();
      await expect(content).toHaveValue(/<<<<<<<[\s\S]*UI_CONFLICT_MAIN[\s\S]*UI_CONFLICT_SIDE/);
      expect(await git("ls-files", "--unmerged", "--", file)).not.toBe("");
    });

    await step("dirty close offers Keep editing and explicit draft discard without touching disk", async () => {
      const disk = await readFile(path, "utf8");
      await content.fill("UI_DRAFT_TO_KEEP\n");
      await editor.getByRole("button", { name: "Close conflict editor", exact: true }).click();
      await expect(page.getByText(/The editor draft is unsaved/)).toBeVisible();
      await page.getByRole("button", { name: "Keep editing", exact: true }).click();
      await expect(content).toHaveValue("UI_DRAFT_TO_KEEP\n");
      expect(await readFile(path, "utf8")).toBe(disk);
      await editor.getByRole("button", { name: "Close conflict editor", exact: true }).click();
      await page.getByRole("button", { name: "Discard editor draft", exact: true }).click();
      await expect(editor).toHaveCount(0);
      await expect(conflictRow).toHaveAttribute("aria-pressed", "true");
      expect(await readFile(path, "utf8")).toBe(disk);
      expect(await git("ls-files", "--unmerged", "--", file)).not.toBe("");
    });

    await step("a stale save keeps the new disk content and the unsaved editor draft", async () => {
      await openEditor();
      await content.fill("UI_STALE_DRAFT\n");
      await writeFile(path, "UI_EXTERNAL_BEFORE_SAVE\n");
      await editor.getByRole("button", { name: "Save conflict file", exact: true }).click();
      await expectLog(page, /changed.*Reload the file/);
      await openEditor();
      expect(await readFile(path, "utf8")).toBe("UI_EXTERNAL_BEFORE_SAVE\n");
      await expect(content).toHaveValue("UI_STALE_DRAFT\n");
      expect(await git("ls-files", "--unmerged", "--", file)).not.toBe("");
    });

    await step("real pending Git reads disable editing and queued typing survives the completed reload", async () => {
      // Delay real Git status via its repository-local fsmonitor hook. No RPC
      // response is mocked: release is controlled only after the UI is read-only.
      const script = join(repository.path, ".git", "ui-fsmonitor.cjs");
      await writeFile(script, `#!${process.execPath}\nconst fs=require('node:fs');const hold=${JSON.stringify(hold)},release=${JSON.stringify(release)},marker=${JSON.stringify(marker)};const deadline=Date.now()+12000;function finish(){process.stdout.write('gittree-ui-token\\0/\\0');}function check(){if(!fs.existsSync(hold)||fs.existsSync(release)||Date.now()>deadline){finish();return;}try{fs.writeFileSync(marker,'started',{flag:'wx'});}catch{}setTimeout(check,20);}check();\n`);
      await chmod(script, 0o755);
      await git("config", "core.fsmonitor", script);
      await git("config", "core.fsmonitorHookVersion", "2");
      gateConfigured = true;
      await writeFile(hold, "hold");
      await editor.getByRole("button", { name: "Reload conflict file", exact: true }).click();
      await page.getByRole("button", { name: "Discard editor draft", exact: true }).click();
      await expect(content).not.toBeEditable();
      await expect(editor.getByText("Reading conflict state…", { exact: true })).toHaveCount(0);
      await expect.poll(() => access(marker).then(() => true, () => false)).toBe(true);
      reloadDisabledObserved = true;
      const typing = content.fill("UI_DRAFT_AFTER_RELOAD\n");
      await writeFile(release, "release");
      await typing;
      await expect(editor.getByText("Reading conflict state…", { exact: true })).toHaveCount(0);
      await expect(content).toHaveValue("UI_DRAFT_AFTER_RELOAD\n");
      expect(await readFile(path, "utf8")).toBe("UI_EXTERNAL_BEFORE_SAVE\n");
    });

    await step("saving editor content still requires an explicit Mark resolved action", async () => {
      await content.fill("UI_SAVED_NOT_YET_RESOLVED\n");
      await editor.getByRole("button", { name: "Save conflict file", exact: true }).click();
      await expectLog(page, /Saved\. This does not mark the conflict resolved/);
      await openEditor();
      await expect(content).toBeEditable();
      expect(await readFile(path, "utf8")).toBe("UI_SAVED_NOT_YET_RESOLVED\n");
      expect(await git("ls-files", "--unmerged", "--", file)).not.toBe("");
      await expect(editor.getByRole("button", { name: "Mark resolved…", exact: true })).toBeEnabled();
      await editor.screenshot({ path: join(fixture.output, "conflict-editor-saved-unresolved.png") });
    });

    await step("stale Mark resolved and stale confirmed review refuse the changed file", async () => {
      await writeFile(path, "UI_EXTERNAL_BEFORE_MARK\n");
      await editor.getByRole("button", { name: "Mark resolved…", exact: true }).click();
      await expectLog(page, /changed.*Reload the file/);
      await openEditor();
      await expect(page.getByRole("button", { name: "Confirm mark resolved", exact: true })).toHaveCount(0);
      expect(await git("ls-files", "--unmerged", "--", file)).not.toBe("");
      await editor.getByRole("button", { name: "Reload conflict file", exact: true }).click();
      await expect(content).toHaveValue("UI_EXTERNAL_BEFORE_MARK\n");
      await editor.getByRole("button", { name: "Mark resolved…", exact: true }).click();
      await expect(page.getByRole("button", { name: "Confirm mark resolved", exact: true })).toBeEnabled();
      await writeFile(path, "UI_EXTERNAL_AFTER_REVIEW\n");
      await page.getByRole("button", { name: "Confirm mark resolved", exact: true }).click();
      await expectLog(page, /changed|stale|Refresh|Reload/i);
      await openEditor();
      expect(await readFile(path, "utf8")).toBe("UI_EXTERNAL_AFTER_REVIEW\n");
      expect(await git("ls-files", "--unmerged", "--", file)).not.toBe("");
    });

    await step("fresh Save and explicit resolution stage the edited file before Continue", async () => {
      await editor.getByRole("button", { name: "Reload conflict file", exact: true }).click();
      await expect(content).toHaveValue("UI_EXTERNAL_AFTER_REVIEW\n");
      await content.fill("UI_FINAL_EDITOR_RESOLUTION\n");
      await expect(content).toHaveValue("UI_FINAL_EDITOR_RESOLUTION\n");
      await editor.getByRole("button", { name: "Save conflict file", exact: true }).click();
      await expect(editor.getByRole("button", { name: "Mark resolved…", exact: true })).toBeEnabled();
      expect(await git("ls-files", "--unmerged", "--", file)).not.toBe("");
      await editor.getByRole("button", { name: "Mark resolved…", exact: true }).click();
      await page.getByRole("button", { name: "Confirm mark resolved", exact: true }).click();
      await expect(editor).toHaveCount(0);
      expect(await git("ls-files", "--unmerged", "--", file)).toBe("");
      expect(await git("show", `:${file}`)).toBe("UI_FINAL_EDITOR_RESOLUTION\n");
      await workflow.getByRole("button", { name: "Continue operation", exact: true }).click();
      await expect.poll(() => git("status", "--porcelain=v2")).toBe("");
      await expectWorkflowCompleted(page, workflow, repository.path);
      expect(await git("show", `HEAD:${file}`)).toBe("UI_FINAL_EDITOR_RESOLUTION\n");
      expect((await git("show", "-s", "--format=%P", "HEAD")).trim().split(" ")).toHaveLength(2);
      const finalHead = (await git("rev-parse", "HEAD")).trim();
      await expect(workflow.getByRole("button", { name: "Continue operation", exact: true })).toHaveCount(0);
      const menu = await openWorkflowMenu(page, repository.id, "Branches");
      await expect(menu.getByRole("radio", { name: "main", exact: true })).toContainText(finalHead);
      await closeWorkflowMenu(page, repository.id);
      await expect(workflow.getByRole("button", { name: "More Git actions", exact: true })).toBeEnabled();
      await workflow.screenshot({ path: join(fixture.output, "conflict-ui-completed.png") });
    });
  } finally {
    if (gateConfigured) {
      await writeFile(release, "release");
      await git("config", "--unset", "core.fsmonitor").catch(() => {});
      await git("config", "--unset", "core.fsmonitorHookVersion").catch(() => {});
    }
    await writeFile(join(fixture.output, "conflicts-ui-summary.json"), JSON.stringify({
      completed, repository: repository.path, reloadDisabledObserved, sourceFingerprint: fixture.sourceFingerprint,
      hostVersion: fixture.daemonVersion, browser: page.context().browser()?.version(),
      readLatencyCoverage: "A controlled repository-local real Git fsmonitor hook held actual reads; no mocked RPC or physical-device claim",
      diagnostics: {
        alerts: await editor.getByRole("alert").allTextContents().catch(() => []),
        draft: await content.inputValue().catch(() => null),
        editable: await content.isEditable().catch(() => false),
        buttons: await editor.getByRole("button").evaluateAll(buttons => buttons.map(button => ({ label: button.getAttribute("aria-label") ?? button.textContent, disabled: button.getAttribute("aria-disabled") }))).catch(() => []),
      },
    }, null, 2), { mode: 0o600 });
  }
});
