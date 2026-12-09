import { expectLog, showLogs, focusPluginPanel, expectWorkflowCompleted } from "./host-helpers.ts";
import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { access, chmod, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { editWorkingFile, git, loadFixture, readWorkingFile, repositoryId } from "./fixture.ts";
import { closeWorkflowMenu, openWorkflowMenu } from "./host-helpers.ts";
import { catalogSchema, previewSchema } from "../../shared/workflow-data.ts";
import { jobSnapshotSchema } from "../../shared/jobs.ts";

const execute = promisify(execFile);

test("real Paseo per-repository commit, branches, stash, integration and remotes", async ({ page }) => {
  // This case performs nine complete workflows against all repositories left by
  // the shared real-host suite. Keep each operation assertion bounded as before;
  // allow the aggregate catalog reads and UI journeys to finish as a whole.
  test.setTimeout(300_000);
  const fixture = loadFixture();
  const { alpha, beta } = fixture.repositories;
  const panel = page.getByTestId("gittree-panel");
  const workflow = panel.getByTestId(`gittree-workflow-${repositoryId(beta)}`);
  const alphaMessage = panel.getByTestId(`gittree-commit-message-${repositoryId(alpha)}`);
  const betaMessage = workflow.getByRole("textbox", { name: "Commit message", exact: true });
  const review = page.getByTestId(`gittree-workflow-review-${repositoryId(beta)}`);
  const menu = page.getByTestId(`gittree-workflow-menu-${repositoryId(beta)}`);
  const open = async (category: "Branches" | "Save stash…" | "Manage stashes…" | "Merge, rebase and cherry-pick" | "Remote operations" | "Commit options") => {
    record({ type: "menu-before-open", category, refreshDisabled: await workflow.getByRole("button", { name: "More Git actions", exact: true, includeHidden: true }).isDisabled() });
    const opened = await openWorkflowMenu(page, repositoryId(beta), category);
    record({ type: "menu-after-open", category, refreshDisabled: await workflow.getByRole("button", { name: "More Git actions", exact: true, includeHidden: true }).isDisabled() });
    return opened;
  };
  const completed: string[] = [];
  const stepDurations: Array<{ name: string; elapsedMs: number; completed: boolean }> = [];
  const trace: Array<Record<string, unknown>> = [];
  const requests = new Map<string, { method: string; kind?: string }>();
  const previewKinds = new Map<string, string>();
  const ownedJobs = new Set<string>();
  const startedAt = performance.now();
  let activeStep = "";
  const record = (value: Record<string, unknown>) => trace.push({ elapsedMs: Math.round(performance.now() - startedAt), step: activeStep, ...value });
  page.on("websocket", socket => {
    const inspect = (payload: string | Buffer, direction: "sent" | "received") => {
      const visit = (value: unknown, depth: number) => {
        if (!value || depth > 12) return;
        if (typeof value === "string" && /^[\[{]/.test(value)) { try { visit(JSON.parse(value), depth + 1); } catch {} }
        else if (Array.isArray(value)) value.forEach(item => visit(item, depth + 1));
        else if (typeof value === "object") {
          const item = value as Record<string, unknown>;
          if (direction === "sent" && item.type === "plugin.rpc.invoke.request" && ["workflows.catalog", "workflows.preview", "workflows.run"].includes(String(item.method))) {
            const input = item.input as { repositoryId?: string; action?: { kind?: string; startOid?: string; expectedOid?: string; oid?: string }; previewId?: string } | undefined;
            if (input?.repositoryId === repositoryId(beta) && typeof item.requestId === "string") {
              const kind = input.action?.kind ?? previewKinds.get(input.previewId ?? "");
              requests.set(item.requestId, { method: String(item.method), kind });
              record({ type: "request", method: item.method, action: kind, targetOid: input.action?.startOid ?? input.action?.expectedOid ?? input.action?.oid });
            }
          }
          if (direction === "received" && item.type === "plugin.rpc.invoke.response") {
            const response = item.payload as { requestId?: string; output?: unknown } | undefined;
            const request = requests.get(response?.requestId ?? "");
            if (request) {
              const plan = previewSchema.safeParse(response?.output);
              if (plan.success) {
                const previewId = (response?.output as { previewId?: string }).previewId;
                if (previewId) previewKinds.set(previewId, plan.data.action.kind);
                record({ type: "preview", action: plan.data.action.kind, head: plan.data.head, blockers: plan.data.blockers, confirmations: plan.data.confirmations, warnings: plan.data.warnings });
              } else if (request.method === "workflows.run") {
                const id = (response?.output as { id?: string } | undefined)?.id;
                if (id) ownedJobs.add(id);
                record({ type: "run-response", action: request.kind, gotJob: !!id });
              } else if (request.method === "workflows.catalog") {
                const catalog = catalogSchema.safeParse(response?.output);
                if (catalog.success) record({ type: "catalog", head: catalog.data.head, branch: catalog.data.branch, stashes: catalog.data.stashes.map(value => value.oid) });
              }
            }
          }
          if (direction === "received") {
            const job = jobSnapshotSchema.safeParse(value);
            if (job.success && ownedJobs.has(job.data.id)) record({ type: "job", status: job.data.status, phase: job.data.progress?.phase, result: job.data.result?.type === "workflow" ? job.data.result.result.state : undefined });
          }
          Object.values(item).forEach(child => visit(child, depth + 1));
        }
      };
      try { visit(JSON.parse(typeof payload === "string" ? payload : payload.toString()), 0); } catch {}
    };
    socket.on("framesent", frame => inspect(frame.payload, "sent"));
    socket.on("framereceived", frame => inspect(frame.payload, "received"));
  });
  const step = async (name: string, work: () => Promise<void>) => {
    activeStep = name;
    const begin = performance.now();
    let finished = false;
    console.log(`Workflow step: ${name}`);
    try {
      await test.step(name, work);
      completed.push(name); finished = true;
      console.log(`Workflow passed: ${name}`);
    } finally { stepDurations.push({ name, elapsedMs: Math.round(performance.now() - begin), completed: finished }); }
  };

  const gitAt = async (directory: string, ...args: string[]) => {
    const suffix = relative(await realpath(fixture.root), await realpath(directory));
    if (isAbsolute(suffix) || suffix === ".." || suffix.startsWith(`..${sep}`)) throw new Error("Git workflow fixtures must stay inside their private temporary root.");
    const environment = { ...process.env };
    for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_INTERNAL_SUPER_PREFIX"]) delete environment[key];
    return (await execute("git", ["-C", directory, ...args], { env: environment, timeout: 20_000 })).stdout;
  };
  const refresh = async () => {
    await closeWorkflowMenu(page, repositoryId(beta));
    await workflow.getByRole("button", { name: "More Git actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Refresh repository status", exact: true }).click();
    await expect(workflow.getByRole("button", { name: "More Git actions", exact: true })).toBeEnabled();
  };
  const confirm = async () => {
    await expect(review).toBeVisible();
    await review.getByRole("button", { name: "Confirm operation", exact: true }).click();
    await expect(review).toHaveCount(0);
  };
  const success = async () => {
    await expectWorkflowCompleted(page, workflow, beta.path);
    await expect(workflow.getByRole("button", { name: "Cancel Git operation", exact: true })).toHaveCount(0);
  };
  const commitFile = async (path: string, content: string, message: string) => {
    await writeFile(join(beta.path, path), content);
    await git(fixture, beta, "add", "--", path);
    await git(fixture, beta, "commit", "--quiet", "--message", message);
    return (await git(fixture, beta, "rev-parse", "HEAD")).trim();
  };

  try {
    await step("opens actual workflow controls and commits only the selected repository index", async () => {
      await page.goto(fixture.baseURL, { waitUntil: "domcontentloaded" });
      const workspaceButton = page.getByRole("button", { name: fixture.title, exact: true });
      const skip = page.getByRole("button", { name: "Skip setup", exact: true });
      await Promise.race([workspaceButton.waitFor({ state: "visible" }), skip.waitFor({ state: "visible" })]);
      if (await skip.isVisible()) await skip.click();
      await workspaceButton.click();
      await expect(page).toHaveURL(fixture.workspaceURL);
      await expect(page.getByRole("button", { name: "GitTree", exact: true })).toBeVisible();
      await page.getByTestId("workspace-new-tab-button").first().click();
      await page.getByRole("menuitem", { name: "GitTree", exact: true }).click();
      await expect(workflow).toBeVisible();
      await expect(workflow.getByRole("button", { name: "More Git actions", exact: true })).toBeEnabled();
      await alphaMessage.fill("ALPHA_DRAFT_MUST_STAY");
      const alphaHead = await git(fixture, alpha, "rev-parse", "HEAD");
      await betaMessage.fill("UI staged-only commit");
      await workflow.getByRole("button", { name: "Commit", exact: true }).click();
      await expect.poll(() => git(fixture, beta, "log", "-1", "--format=%s")).toBe("UI staged-only commit\n");
      await success();
      const content = await git(fixture, beta, "show", `HEAD:${beta.partial}`);
      expect(content).toContain("BETA_STAGED\n");
      expect(content).not.toContain("BETA_WORKTREE_ONE\n");
      expect(await git(fixture, beta, "show", `HEAD:${beta.outside}`)).toBe("BETA_OUTSIDE_BASE\n");
      expect(await readWorkingFile(fixture, beta, beta.partial)).toContain("BETA_WORKTREE_TWO\n");
      expect(await git(fixture, alpha, "rev-parse", "HEAD")).toBe(alphaHead);
      await expect(alphaMessage).toHaveValue("ALPHA_DRAFT_MUST_STAY");
      await expect(betaMessage).toHaveValue("");
      await panel.getByRole("button", { name: "Refresh workspace", exact: true }).click();
      await expectLog(page, /Watching local changes/);
      await expect(alphaMessage).toHaveValue("ALPHA_DRAFT_MUST_STAY");
      await panel.getByRole("button", { name: "Repositories", exact: true }).click();
      const alphaCheckbox = panel.getByRole("checkbox", { name: alpha.path, exact: true });
      await alphaCheckbox.click();
      await expect(alphaCheckbox).not.toBeChecked();
      await alphaCheckbox.click();
      await expect(alphaMessage).toBeVisible();
      await expect(alphaMessage).toHaveValue("ALPHA_DRAFT_MUST_STAY");
      await panel.getByRole("button", { name: "Repositories", exact: true }).click();
      const alphaCollapse = panel.getByRole("button", { name: `Collapse or expand repository: ${alpha.path}`, exact: true });
      await alphaCollapse.click();
      await expect(alphaMessage).toBeHidden();
      await alphaCollapse.click();
      await expect(alphaMessage).toBeVisible();
      await expect(alphaMessage).toHaveValue("ALPHA_DRAFT_MUST_STAY");
    });

    await step("smart commit reviews exact paths and cancellation preserves the draft", async () => {
      const head = await git(fixture, beta, "rev-parse", "HEAD");
      await betaMessage.fill("UI smart all commit");
      await workflow.getByRole("button", { name: "Commit", exact: true }).click();
      await expect(review).toContainText("No changes are staged. Stage all the listed changes and commit?");
      for (const path of [beta.partial, beta.sibling, beta.outside, beta.untracked]) await expect(review.getByText(path, { exact: true })).toBeVisible();
      await review.getByRole("button", { name: "Cancel", exact: true }).click();
      expect(await git(fixture, beta, "rev-parse", "HEAD")).toBe(head);
      await expect(betaMessage).toHaveValue("UI smart all commit");
      await workflow.getByRole("button", { name: "Commit", exact: true }).click();
      await confirm();
      await expect.poll(() => git(fixture, beta, "log", "-1", "--format=%s")).toBe("UI smart all commit\n");
      await success();
      expect(await git(fixture, beta, "status", "--porcelain=v2")).toBe("");
      expect(await git(fixture, beta, "show", `HEAD:${beta.partial}`)).toContain("BETA_WORKTREE_TWO\n");
      await expect(alphaMessage).toHaveValue("ALPHA_DRAFT_MUST_STAY");
    });

    await step("hook failure keeps message and index, then amend explicitly reviews HEAD rewriting", async () => {
      const hook = join(beta.path, ".git", "hooks", "commit-msg");
      await writeFile(hook, "#!/bin/sh\nprintf 'CONTROLLED_UI_HOOK_REJECT\\n' >&2\nexit 1\n");
      await chmod(hook, 0o755);
      await editWorkingFile(fixture, beta, beta.sibling, "BETA_HOOK_RECOVERY_EDIT\n");
      await git(fixture, beta, "add", "--", beta.sibling);
      const before = await git(fixture, beta, "rev-parse", "HEAD");
      await betaMessage.fill("UI rejected commit");
      const logs = panel.getByTestId("gittree-log-toggle");
      const badge = logs.getByTestId("gittree-log-count");
      const normalColor = await badge.evaluate(element => getComputedStyle(element).color);
      if (await logs.getAttribute("aria-expanded") === "true") await logs.click();
      await workflow.getByRole("button", { name: "Commit", exact: true }).click();
      const logContent = panel.getByTestId("gittree-log-content");
      await expect(logContent).toContainText("CONTROLLED_UI_HOOK_REJECT");
      await expect(logs).toHaveAttribute("aria-expanded", "false");
      await expect(logContent).toBeHidden();
      const failure = logContent.getByTestId("gittree-log-record").filter({ hasText: "CONTROLLED_UI_HOOK_REJECT" });
      const errorColor = await failure.getByText(/Operation failed/).evaluate(element => getComputedStyle(element).color);
      await expect(badge).not.toHaveCSS("color", normalColor);
      await expect(badge).toHaveCSS("color", errorColor);
      await workflow.getByRole("button", { name: "View log", exact: true }).click();
      await expect(logs).toHaveAttribute("aria-expanded", "true");
      await expect(logContent).toBeVisible();
      await expect(betaMessage).toHaveValue("UI rejected commit");
      expect(await git(fixture, beta, "rev-parse", "HEAD")).toBe(before);
      expect(await git(fixture, beta, "diff", "--cached", "--name-only")).toBe(`${beta.sibling}\n`);
      await rm(hook);
      await betaMessage.fill("UI commit after hook recovery");
      await workflow.getByRole("button", { name: "Commit", exact: true }).click();
      await expect.poll(() => git(fixture, beta, "log", "-1", "--format=%s")).toBe("UI commit after hook recovery\n");
      await success();
      const beforeAmend = (await git(fixture, beta, "rev-parse", "HEAD")).trim();
      const count = await git(fixture, beta, "rev-list", "--count", "HEAD");
      await betaMessage.fill("UI amended message");
      await open("Commit options");
      await menu.getByRole("button", { name: "Amend…", exact: true }).click();
      await expect(review).toContainText("This rewrites the current HEAD commit.");
      await expect(review).toContainText(beforeAmend);
      expect((await git(fixture, beta, "rev-parse", "HEAD")).trim()).toBe(beforeAmend);
      await confirm();
      await expect.poll(() => git(fixture, beta, "log", "-1", "--format=%s")).toBe("UI amended message\n");
      await success();
      expect((await git(fixture, beta, "rev-parse", "HEAD")).trim()).not.toBe(beforeAmend);
      expect(await git(fixture, beta, "rev-list", "--count", "HEAD")).toBe(count);
      await expect(betaMessage).toHaveValue("");
    });

    await step("creates, renames, switches and safely deletes the actual selected branch", async () => {
      await open("Branches");
      const createFrom = (await git(fixture, beta, "rev-parse", "HEAD")).trim();
      await menu.getByRole("button", { name: "New branch…", exact: true }).click();
      await expect(menu.getByText("Create from the current HEAD", { exact: true })).toBeVisible();
      await expect(menu.getByText(createFrom, { exact: true })).toBeVisible();
      await menu.getByRole("textbox", { name: "New branch name", exact: true }).fill("ui/feature");
      await menu.getByRole("button", { name: "Create branch", exact: true }).click();
      await expect.poll(() => git(fixture, beta, "branch", "--show-current")).toBe("ui/feature\n");
      await success();
      await open("Branches");
      await menu.getByRole("radio", { name: "ui/feature", exact: true }).click();
      await menu.getByRole("button", { name: "Rename…", exact: true }).click();
      await menu.getByRole("textbox", { name: "New name for selected branch", exact: true }).fill("ui/renamed");
      await menu.getByRole("button", { name: "Rename branch", exact: true }).click();
      await expect.poll(() => git(fixture, beta, "branch", "--show-current")).toBe("ui/renamed\n");
      await success();
      await open("Branches");
      await menu.getByRole("radio", { name: "main", exact: true }).click();
      await menu.getByRole("button", { name: "Switch branch", exact: true }).click();
      await expect.poll(() => git(fixture, beta, "branch", "--show-current")).toBe("main\n");
      await success();
      await open("Branches");
      await menu.getByRole("radio", { name: "ui/renamed", exact: true }).click();
      await menu.getByRole("button", { name: "Delete branch…", exact: true }).click();
      await expect(review).toContainText("Unmerged branches are rejected");
      await expect(review).toContainText("ui/renamed");
      await confirm();
      await expect.poll(() => git(fixture, beta, "branch", "--list", "ui/renamed")).toBe("");
      await success();
    });

    await step("stash save, restore and reviewed drop use the exact saved entry", async () => {
      const extra = join(beta.path, "ui-stash-extra.txt");
      await editWorkingFile(fixture, beta, beta.outside, "STASHED_UI_EDIT\n");
      await writeFile(extra, "STASHED_UI_UNTRACKED\n");
      await open("Save stash…");
      await menu.getByRole("textbox", { name: "Stash message", exact: true }).fill("UI stash entry");
      await menu.getByRole("checkbox", { name: /Include untracked files/ }).click();
      await menu.getByRole("button", { name: "Save stash", exact: true }).click();
      await expect.poll(() => git(fixture, beta, "status", "--porcelain=v2")).toBe("");
      await success();
      expect(await access(extra).then(() => true, () => false)).toBe(false);
      await open("Manage stashes…");
      await menu.getByRole("radio", { name: /stash@\{0\}:.*UI stash entry/ }).click();
      const stash = (await git(fixture, beta, "rev-parse", "stash@{0}")).trim();
      record({ type: "stash-restore-ui-before-click", disabled: await menu.getByRole("button", { name: "Restore", exact: true }).isDisabled(), opacity: await menu.evaluate(element => {
        let value = 1;
        for (let node: Element | null = element; node; node = node.parentElement) value *= Number(getComputedStyle(node).opacity);
        return value;
      }), refreshDisabled: await workflow.getByRole("button", { name: "More Git actions", exact: true, includeHidden: true }).isDisabled(), radioChecked: await menu.getByRole("radio", { name: /stash@\{0\}:.*UI stash entry/ }).getAttribute("aria-checked") });
      await menu.getByRole("button", { name: "Restore", exact: true }).click();
      record({ type: "stash-restore-ui-after-click", menuVisible: await menu.isVisible() });
      await expect.poll(() => readWorkingFile(fixture, beta, beta.outside)).toBe("STASHED_UI_EDIT\n");
      await success();
      expect(await readFile(extra, "utf8")).toBe("STASHED_UI_UNTRACKED\n");
      expect((await git(fixture, beta, "rev-parse", "stash@{0}")).trim()).toBe(stash);
      await open("Manage stashes…");
      await menu.getByRole("radio", { name: /UI stash entry/ }).click();
      await menu.getByRole("button", { name: "Drop…", exact: true }).click();
      await expect(review).toContainText(stash);
      await confirm();
      await expect.poll(() => git(fixture, beta, "stash", "list")).toBe("");
      await expect(menu.getByText("No stashes in this repository.")).toBeVisible();
      await closeWorkflowMenu(page, repositoryId(beta));
      await success();
      expect(await readWorkingFile(fixture, beta, beta.outside)).toBe("STASHED_UI_EDIT\n");
      await betaMessage.fill("UI stash recovery commit");
      await workflow.getByRole("button", { name: "Commit", exact: true }).click();
      await confirm();
      await expect.poll(() => git(fixture, beta, "log", "-1", "--format=%s")).toBe("UI stash recovery commit\n");
      await success();
    });

    await step("external branch-ref changes refresh automatically without a HEAD or status change", async () => {
      await open("Branches");
      const name = "ui/external-observed";
      const ref = `refs/heads/${name}`;
      const before = await git(fixture, beta, "status", "--porcelain=v2", "--branch");
      const head = (await git(fixture, beta, "rev-parse", "HEAD")).trim();
      await git(fixture, beta, "branch", name, head);
      const branch = menu.getByRole("radio", { name, exact: true });
      await branch.click();
      const detail = menu.getByTestId("gittree-branch-detail");
      await expect(detail).toContainText(head);
      const descendant = (await git(fixture, beta, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "UI external reference update")).trim();
      await git(fixture, beta, "update-ref", ref, descendant, head);
      await expect(detail).toContainText(descendant);
      expect(await git(fixture, beta, "status", "--porcelain=v2", "--branch")).toBe(before);
      await git(fixture, beta, "update-ref", "-d", ref, descendant);
      await expect(branch).toHaveCount(0);
    });

    await step("initiates merge, rebase and cherry-pick from real references and commit IDs", async () => {
      await git(fixture, beta, "config", "merge.ff", "true");
      await git(fixture, beta, "config", "merge.autoStash", "false");
      await git(fixture, beta, "config", "rebase.autoStash", "false");
      await git(fixture, beta, "switch", "--quiet", "--create", "ui/merge-source");
      const mergeOid = await commitFile("ui-merge-only.txt", "UI_MERGE_SOURCE\n", "UI merge source");
      await git(fixture, beta, "switch", "--quiet", "main");
      await refresh();
      await open("Merge, rebase and cherry-pick");
      await expect(menu.getByRole("radio", { name: "ui/merge-source", exact: true })).toContainText(mergeOid);
      await menu.getByRole("radio", { name: "ui/merge-source", exact: true }).click();
      await menu.getByRole("button", { name: "Merge selected reference", exact: true }).click();
      await expect.poll(() => git(fixture, beta, "rev-parse", "HEAD")).toBe(`${mergeOid}\n`);
      await success();

      await git(fixture, beta, "switch", "--quiet", "--create", "ui/rebase-target");
      const rebaseOid = await commitFile("ui-rebase-target.txt", "UI_REBASE_TARGET\n", "UI rebase target");
      await git(fixture, beta, "switch", "--quiet", "main");
      const original = await commitFile("ui-rebase-current.txt", "UI_REBASE_CURRENT\n", "UI rebase current");
      await refresh();
      await open("Merge, rebase and cherry-pick");
      await expect(menu.getByRole("radio", { name: "ui/rebase-target", exact: true })).toContainText(rebaseOid);
      await menu.getByRole("radio", { name: "ui/rebase-target", exact: true }).click();
      await menu.getByRole("button", { name: "Rebase onto selected reference", exact: true }).click();
      await expect.poll(() => git(fixture, beta, "rev-parse", "HEAD")).not.toBe(`${original}\n`);
      await success();
      await git(fixture, beta, "merge-base", "--is-ancestor", rebaseOid, "HEAD");

      await git(fixture, beta, "switch", "--quiet", "--create", "ui/cherry-source");
      const cherry = await commitFile("ui-cherry.txt", "UI_CHERRY_SOURCE\n", "UI cherry source");
      await git(fixture, beta, "switch", "--quiet", "main");
      await refresh();
      await open("Merge, rebase and cherry-pick");
      await menu.getByRole("textbox", { name: "Cherry-pick commit SHA", exact: true }).fill(cherry);
      await menu.getByRole("button", { name: "Cherry-pick commit", exact: true }).click();
      await expect.poll(() => git(fixture, beta, "log", "-1", "--format=%s")).toBe("UI cherry source\n");
      await success();
      expect(await readFile(join(beta.path, "ui-cherry.txt"), "utf8")).toBe("UI_CHERRY_SOURCE\n");
    });

    await step("shows conflict paths and supports reviewed abort and resolved continue", async () => {
      await commitFile("ui-conflict.txt", "UI_CONFLICT_BASE\n", "UI conflict base");
      await git(fixture, beta, "switch", "--quiet", "--create", "ui/conflict-source");
      const conflictSide = await commitFile("ui-conflict.txt", "UI_CONFLICT_SIDE\n", "UI conflict side");
      await git(fixture, beta, "switch", "--quiet", "main");
      await commitFile("ui-conflict.txt", "UI_CONFLICT_MAIN\n", "UI conflict main");
      await refresh();
      await open("Merge, rebase and cherry-pick");
      await expect(menu.getByRole("radio", { name: "ui/conflict-source", exact: true })).toContainText(conflictSide);
      await menu.getByRole("radio", { name: "ui/conflict-source", exact: true }).click();
      await menu.getByRole("button", { name: "Merge selected reference", exact: true }).click();
      await expect(workflow.getByRole("button", { name: "Continue operation", exact: true })).toBeDisabled();
      await workflow.getByRole("button", { name: "Abort operation…", exact: true }).click();
      await confirm();
      await expect.poll(() => git(fixture, beta, "diff", "--name-only", "--diff-filter=U")).toBe("");
      await success();
      expect(await readFile(join(beta.path, "ui-conflict.txt"), "utf8")).toBe("UI_CONFLICT_MAIN\n");
      // The previous conflict list can remain in the catalog while references
      // refresh. Do not mistake that old list for the next merge completing.
      await expect(workflow.getByRole("button", { name: "Continue operation", exact: true })).toHaveCount(0);
      await open("Merge, rebase and cherry-pick");
      await menu.getByRole("button", { name: "Merge selected reference", exact: true }).click();
      await expect.poll(() => git(fixture, beta, "diff", "--name-only", "--diff-filter=U")).not.toBe("");
      await expect.poll(() => access(join(beta.path, ".git", "MERGE_HEAD")).then(() => true, () => false)).toBe(true);
      await expect(workflow.getByRole("button", { name: "Continue operation", exact: true })).toBeDisabled();
      // This step verifies the workflow continuation entry. The root-owned
      // conflict editor has its own UI acceptance; resolve this fixture via Git.
      await writeFile(join(beta.path, "ui-conflict.txt"), "UI_CONFLICT_RESOLVED\n");
      await git(fixture, beta, "add", "--", "ui-conflict.txt");
      await refresh();
      await workflow.getByRole("button", { name: "Continue operation", exact: true }).click();
      await expect.poll(() => git(fixture, beta, "status", "--porcelain=v2")).toBe("");
      await success();
      expect((await git(fixture, beta, "show", "-s", "--format=%P", "HEAD")).trim().split(" ")).toHaveLength(2);
    });

    await step("explicitly publishes upstream and performs real Fetch, Pull, Push and Sync", async () => {
      const remote = join(fixture.root, "workflow-remote.git");
      const peer = join(fixture.root, "workflow-peer");
      await gitAt(fixture.root, "init", "--bare", "--quiet", "--initial-branch=main", remote);
      await git(fixture, beta, "remote", "add", "fixture-origin", remote);
      await git(fixture, beta, "config", "remote.pushDefault", "fixture-origin");
      await git(fixture, beta, "config", "branch.main.pushRemote", "fixture-origin");
      await git(fixture, beta, "config", "push.default", "simple");
      await git(fixture, beta, "config", "pull.rebase", "false");
      await git(fixture, beta, "config", "pull.ff", "only");
      await refresh();
      await open("Remote operations");
      const publish = menu.getByRole("button", { name: "Publish branch…", exact: true });
      await expect(publish).toBeDisabled();
      await menu.getByRole("radio", { name: /fixture-origin/ }).click();
      await publish.click();
      await expect(review).toContainText("main → fixture-origin/main");
      await confirm();
      await expect.poll(() => git(fixture, beta, "for-each-ref", "--format=%(upstream:short)", "refs/heads/main")).toBe("fixture-origin/main\n");
      await success();
      expect(await gitAt(remote, "rev-parse", "refs/heads/main")).toBe(await git(fixture, beta, "rev-parse", "HEAD"));

      await gitAt(fixture.root, "-c", "protocol.file.allow=always", "-c", `core.attributesFile=${join(beta.path, ".git", "ui-empty-rules")}`, "-c", `core.hooksPath=${join(beta.path, ".git", "hooks")}`, "clone", "--quiet", remote, peer);
      await gitAt(peer, "config", "user.name", "GitTree UI Peer");
      await gitAt(peer, "config", "user.email", "gittree-ui-peer@example.invalid");
      await gitAt(peer, "config", "commit.gpgsign", "false");
      await gitAt(peer, "config", "core.hooksPath", join(peer, ".git", "hooks"));
      await writeFile(join(peer, ".git", "ui-empty-rules"), "");
      await gitAt(peer, "config", "core.attributesFile", join(peer, ".git", "ui-empty-rules"));
      await gitAt(peer, "config", "core.excludesFile", join(peer, ".git", "ui-empty-rules"));
      await writeFile(join(peer, "remote-only.txt"), "UI_REMOTE_COMMIT\n");
      await gitAt(peer, "add", "--", "remote-only.txt");
      await gitAt(peer, "commit", "--quiet", "--message", "UI remote commit");
      await gitAt(peer, "push", "--quiet", "origin", "main");
      const remoteHead = await gitAt(peer, "rev-parse", "HEAD");
      const localBefore = await git(fixture, beta, "rev-parse", "HEAD");
      await open("Remote operations");
      await menu.getByRole("button", { name: "Fetch", exact: true }).click();
      await expect.poll(() => git(fixture, beta, "rev-parse", "refs/remotes/fixture-origin/main")).toBe(remoteHead);
      await success();
      expect(await git(fixture, beta, "rev-parse", "HEAD")).toBe(localBefore);
      await open("Remote operations");
      await menu.getByRole("button", { name: "Pull", exact: true }).click();
      await expect.poll(() => git(fixture, beta, "rev-parse", "HEAD")).toBe(remoteHead);
      await success();
      expect(await readFile(join(beta.path, "remote-only.txt"), "utf8")).toBe("UI_REMOTE_COMMIT\n");

      const pushed = await commitFile("ui-push-local.txt", "UI_PUSH_LOCAL\n", "UI push local");
      await refresh();
      await open("Remote operations");
      await menu.getByRole("button", { name: "Push", exact: true }).click();
      await expect.poll(() => gitAt(remote, "rev-parse", "refs/heads/main")).toBe(`${pushed}\n`);
      await success();
      await gitAt(peer, "pull", "--quiet", "--ff-only");
      await writeFile(join(peer, "sync-only.txt"), "UI_SYNC_REMOTE\n");
      await gitAt(peer, "add", "--", "sync-only.txt");
      await gitAt(peer, "commit", "--quiet", "--message", "UI sync remote");
      await gitAt(peer, "push", "--quiet", "origin", "main");
      const syncHead = await gitAt(peer, "rev-parse", "HEAD");
      await open("Remote operations");
      await menu.getByRole("button", { name: "Sync", exact: true }).click();
      await expect.poll(() => git(fixture, beta, "rev-parse", "HEAD")).toBe(syncHead);
      await success();
      const syncSteps = /Succeeded · Pull[\s\S]*Succeeded · Push/;
      const logs = await expectLog(page, syncSteps);
      await expect(logs.getByTestId("gittree-log-record").filter({ hasText: syncSteps })).toHaveCount(1);
      expect(await gitAt(remote, "rev-parse", "refs/heads/main")).toBe(syncHead);
      await expect(alphaMessage).toHaveValue("ALPHA_DRAFT_MUST_STAY");
      await expect(workflow.getByRole("button", { name: "Continue operation", exact: true })).toHaveCount(0);
      await open("Branches");
      await expect(menu.getByTestId("gittree-branch-detail")).toContainText(syncHead.trim());
      await closeWorkflowMenu(page, repositoryId(beta));
      await expect(workflow.getByRole("button", { name: "More Git actions", exact: true })).toBeEnabled();
      await panel.screenshot({ path: join(fixture.output, "workflows-completed.png") });
    });
  } finally {
    await writeFile(join(fixture.output, "workflows-summary.json"), JSON.stringify({
      completed, hostVersion: fixture.daemonVersion, sourceFingerprint: fixture.sourceFingerprint,
      browser: page.context().browser()?.version(), device: "Desktop Chromium against real installed Paseo 0.18.2; not native/mobile verification",
      remoteCoverage: "Local bare file remote only; HTTPS/SSH authentication belongs to separate controlled tests",
      conflictCoverage: "Actual merge conflicts and workflow Continue/Abort; file resolution was prepared through fixture Git, not the conflict editor UI",
      diagnostics: {
        alerts: await workflow.getByRole("alert").allTextContents().catch(() => []),
        reviewVisible: await review.isVisible().catch(() => false),
        finalSteps: await workflow.getByTestId(`gittree-workflow-steps-${repositoryId(beta)}`).allTextContents().catch(() => []),
        cancelVisible: await workflow.getByRole("button", { name: "Cancel Git operation", exact: true }).isVisible().catch(() => false),
        refreshDisabled: await workflow.getByRole("button", { name: "More Git actions", exact: true }).isDisabled().catch(() => false),
        moreDisabled: await workflow.getByRole("button", { name: "More Git actions", exact: true }).isDisabled().catch(() => false),
        menuVisible: await menu.isVisible().catch(() => false),
      },
      safeWorkflowTrace: trace,
      stepDurations,
    }, null, 2), { mode: 0o600 });
  }
});
