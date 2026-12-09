import { closeWorkflowMenu, showLogs, expectWorkflowCompleted, openWorkflowMenu } from "./host-helpers.ts";
import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";

type Repository = { path: string; id: string; marker: string };
interface RemoteFixture {
  runRoot: string; workspace: string; workspaceId: string; workspaceURL: string; baseURL: string; title: string;
  output: string; remote: string; peer: string; sourceFingerprint: string; daemonVersion: string; device: string;
  baseline: { daemonVersion: string; cliVersion: string; node: string; git: string; platform: string; arch: string; os: string };
  repositories: { alpha: Repository; beta: Repository; worktree: Repository };
}
type Operation = { action: "git"; cwd: string; args: string[] } | { action: "read"; path: string } | { action: "write"; path: string; content: string } | { action: "configure-peer" };
const execute = promisify(execFile);

test("actual remote Linux daemon discovers repositories and performs source-control workflows through its real Web client", async ({ page }) => {
  test.skip(!process.env.GITTREE_REMOTE_FIXTURE, "Run with scripts/remote-host.mjs against an explicitly authorized existing isolated remote daemon and tunnel.");
  test.setTimeout(360_000);
  const fixturePath = process.env.GITTREE_REMOTE_FIXTURE!;
  if (!isAbsolute(fixturePath)) throw new Error("The private remote fixture descriptor must be absolute.");
  const fixture: RemoteFixture = JSON.parse(await readFile(fixturePath, "utf8"));
  if (fixture.daemonVersion !== "0.18.2" || fixture.baseline.platform !== "linux" || !fixture.runRoot.startsWith("/tmp/paseo-gittree-remote-")) throw new Error("This suite requires the actual private Linux Paseo 0.18.2 daemon.");
  const { alpha, beta, worktree } = fixture.repositories;
  const invoke = async <T = string>(operation: Operation): Promise<T> => JSON.parse((await execute(process.execPath, [resolve("scripts/remote-host.mjs"), "--invoke", fixturePath, JSON.stringify(operation)], { timeout: 45_000, maxBuffer: 4 * 1024 * 1024 })).stdout);
  const git = (repository: string, ...args: string[]) => invoke<string>({ action: "git", cwd: repository, args });
  const write = (path: string, content: string) => invoke<boolean>({ action: "write", path, content });
  const read = (path: string) => invoke<string>({ action: "read", path });
  const panel = page.getByTestId("gittree-panel");
  const workflow = panel.getByTestId(`gittree-workflow-${alpha.id}`);
  const review = page.getByTestId(`gittree-workflow-review-${alpha.id}`);
  const message = workflow.getByRole("textbox", { name: "Commit message", exact: true });
  const completed: string[] = [];
  const step = async (name: string, work: () => Promise<void>) => { console.log(`Remote Linux step: ${name}`); await test.step(name, work); completed.push(name); };
  const success = () => expectWorkflowCompleted(page, workflow, alpha.path);
  const menu = page.getByTestId(`gittree-workflow-menu-${alpha.id}`);
  const open = (category: Parameters<typeof openWorkflowMenu>[2]) => openWorkflowMenu(page, alpha.id, category);
  const refresh = async () => {
    await workflow.getByRole("button", { name: "More Git actions" }).click();
    await page.getByRole("menuitem", { name: "Refresh repository status" }).click();
  };
  const confirm = async () => { await expect(review).toBeVisible(); await review.getByRole("button", { name: "Confirm operation", exact: true }).click(); await expect(review).toHaveCount(0); };
  const commitRemoteFile = async (directory: string, path: string, content: string, title: string) => { await write(`${directory}/${path}`, content); await git(directory, "add", "--", path); await git(directory, "commit", "--quiet", "--message", title); return git(directory, "rev-parse", "HEAD"); };
  let betaHead = "", linkedHead = "";
  try {
    await step("opens the remote real host and discovers multiple, hidden nested and linked-worktree repositories", async () => {
      await page.goto(fixture.baseURL, { waitUntil: "domcontentloaded" });
      const workspaceButton = page.getByRole("button", { name: fixture.title, exact: true });
      const skip = page.getByRole("button", { name: "Skip setup", exact: true });
      await Promise.race([workspaceButton.waitFor({ state: "visible" }), skip.waitFor({ state: "visible" })]);
      if (await skip.isVisible()) await skip.click();
      await workspaceButton.click(); await expect(page).toHaveURL(fixture.workspaceURL);
      if (!(await panel.isVisible())) { await page.getByTestId("workspace-new-tab-button").first().click(); await page.getByRole("menuitem", { name: "GitTree", exact: true }).click(); }
      await expect(panel).toBeVisible();
      const picker = panel.getByRole("button", { name: "Repositories", exact: true });
      if (await picker.getAttribute("aria-expanded") !== "true") await picker.click();
      for (const repository of [alpha, beta, worktree]) {
        const checkbox = panel.getByRole("checkbox", { name: repository.path, exact: true });
        await expect(checkbox).toBeVisible();
        if (await checkbox.getAttribute("aria-checked") !== "true") await checkbox.click();
      }
      await expect(panel.getByRole("checkbox", { name: worktree.path, exact: true })).toContainText("Worktree");
      await picker.click();
      await expect(workflow).toBeVisible();
      betaHead = await git(beta.path, "rev-parse", "HEAD"); linkedHead = await git(worktree.path, "rev-parse", "HEAD");
      expect(await git(alpha.path, "rev-parse", "--show-toplevel")).toBe(`${alpha.path}\n`);
      expect(await git(beta.path, "rev-parse", "--show-toplevel")).toBe(`${beta.path}\n`);
      expect(await git(worktree.path, "rev-parse", "--git-common-dir")).toContain("alpha/.git");
    });
    await step("stages one remote file and commits only that repository's actual index", async () => {
      const row = panel.getByTestId(`gittree-file-${JSON.stringify([alpha.id, "worktree", "file", "file.txt"])}`);
      await row.getByRole("button", { name: `Stage: ${alpha.path} · Changes · file.txt (1 shown file)`, exact: true }).click();
      await expect.poll(() => git(alpha.path, "show", ":file.txt")).toBe("REMOTE_ALPHA_UI_STAGE_COMMIT\n");
      await message.fill("Remote Linux UI staged commit");
      await workflow.getByRole("button", { name: "Commit", exact: true }).click();
      await expect.poll(() => git(alpha.path, "log", "-1", "--format=%s")).toBe("Remote Linux UI staged commit\n"); await success();
      expect(await git(alpha.path, "status", "--porcelain=v2")).toBe("");
      expect(await git(beta.path, "rev-parse", "HEAD")).toBe(betaHead);
      expect(await git(beta.path, "diff", "--cached", "--name-only")).toBe("");
      expect(await read(`${beta.path}/file.txt`)).toBe("REMOTE_BETA_MUST_STAY_UNSTAGED\n");
      expect(await git(worktree.path, "rev-parse", "HEAD")).toBe(linkedHead);
    });
    await step("creates and switches real remote branches", async () => {
      await open("Branches");
      await menu.getByRole("button", { name: "New branch…", exact: true }).click();
      await menu.getByRole("textbox", { name: "New branch name", exact: true }).fill("ui/remote-feature");
      await menu.getByRole("button", { name: "Create branch", exact: true }).click();
      await expect.poll(() => git(alpha.path, "branch", "--show-current")).toBe("ui/remote-feature\n"); await success();
      await open("Branches");
      await menu.getByRole("radio", { name: "main", exact: true }).click();
      await menu.getByRole("button", { name: "Switch branch", exact: true }).click();
      await expect.poll(() => git(alpha.path, "branch", "--show-current")).toBe("main\n"); await success();
    });
    await step("saves, restores and drops an exact remote stash including untracked content", async () => {
      await write(`${alpha.path}/file.txt`, "REMOTE_STASHED_EDIT\n"); await write(`${alpha.path}/stash-extra.txt`, "REMOTE_STASHED_UNTRACKED\n");
      await open("Save stash…");
      await menu.getByRole("textbox", { name: "Stash message", exact: true }).fill("remote Linux stash");
      const include = menu.getByRole("checkbox", { name: /Include untracked files/ });
      if (await include.getAttribute("aria-checked") !== "true") await include.click();
      await menu.getByRole("button", { name: "Save stash", exact: true }).click();
      await expect.poll(() => git(alpha.path, "status", "--porcelain=v2")).toBe(""); await success();
      const stash = await git(alpha.path, "rev-parse", "stash@{0}");
      await open("Manage stashes…");
      await menu.getByRole("radio", { name: /stash@\{0\}:.*remote Linux stash/ }).click();
      await menu.getByRole("button", { name: "Restore", exact: true }).click();
      await expect.poll(() => read(`${alpha.path}/file.txt`)).toBe("REMOTE_STASHED_EDIT\n"); await success();
      expect(await read(`${alpha.path}/stash-extra.txt`)).toBe("REMOTE_STASHED_UNTRACKED\n");
      expect(await git(alpha.path, "rev-parse", "stash@{0}")).toBe(stash);
      await open("Manage stashes…");
      await menu.getByRole("radio", { name: /remote Linux stash/ }).click();
      await menu.getByRole("button", { name: "Drop…", exact: true }).click(); await confirm();
      await expect(menu.getByText("No stashes in this repository.")).toBeVisible();
      await closeWorkflowMenu(page, alpha.id);
      await expect.poll(() => git(alpha.path, "stash", "list")).toBe(""); await success();
      await message.fill("Remote Linux UI smart stash recovery commit");
      await workflow.getByRole("button", { name: "Commit", exact: true }).click(); await confirm();
      await expect.poll(() => git(alpha.path, "log", "-1", "--format=%s")).toBe("Remote Linux UI smart stash recovery commit\n"); await success();
      expect(await git(alpha.path, "status", "--porcelain=v2")).toBe("");
    });
    await step("publishes explicit upstream to a real bare repository on the remote daemon machine", async () => {
      await refresh(); await open("Remote operations"); await menu.getByRole("radio", { name: /fixture-origin/ }).click();
      await menu.getByRole("button", { name: "Publish branch…", exact: true }).click();
      await expect(review).toContainText("main → fixture-origin/main"); await confirm();
      await expect.poll(() => git(alpha.path, "for-each-ref", "--format=%(upstream:short)", "refs/heads/main")).toBe("fixture-origin/main\n"); await success();
      expect(await git(fixture.remote, "rev-parse", "refs/heads/main")).toBe(await git(alpha.path, "rev-parse", "HEAD"));
      await invoke<boolean>({ action: "configure-peer" });
    });
    await step("Fetch changes tracking refs and Pull updates remote working files under configured ff-only policy", async () => {
      const remoteHead = await commitRemoteFile(fixture.peer, "peer-only.txt", "REMOTE_PEER_COMMIT\n", "Remote peer commit");
      await git(fixture.peer, "push", "--quiet", "origin", "main");
      const localBefore = await git(alpha.path, "rev-parse", "HEAD");
      await open("Remote operations");
      await menu.getByRole("button", { name: "Fetch", exact: true }).click();
      await expect.poll(() => git(alpha.path, "rev-parse", "refs/remotes/fixture-origin/main")).toBe(remoteHead); await success();
      expect(await git(alpha.path, "rev-parse", "HEAD")).toBe(localBefore);
      await open("Remote operations");
      await menu.getByRole("button", { name: "Pull", exact: true }).click();
      await expect.poll(() => git(alpha.path, "rev-parse", "HEAD")).toBe(remoteHead); await success();
      expect(await read(`${alpha.path}/peer-only.txt`)).toBe("REMOTE_PEER_COMMIT\n");
      expect(await git(alpha.path, "config", "pull.ff")).toBe("only\n");
    });
    await step("Push and ordered Sync update the actual remote refs", async () => {
      const pushed = await commitRemoteFile(alpha.path, "push-only.txt", "REMOTE_LOCAL_PUSH\n", "Remote UI push candidate"); await refresh();
      await open("Remote operations");
      await menu.getByRole("button", { name: "Push", exact: true }).click();
      await expect.poll(() => git(fixture.remote, "rev-parse", "refs/heads/main")).toBe(pushed); await success();
      await git(fixture.peer, "pull", "--quiet", "--ff-only");
      const synced = await commitRemoteFile(fixture.peer, "sync-only.txt", "REMOTE_SYNC_PEER\n", "Remote UI sync candidate");
      await git(fixture.peer, "push", "--quiet", "origin", "main");
      await open("Remote operations");
      await menu.getByRole("button", { name: "Sync", exact: true }).click();
      await expect.poll(() => git(alpha.path, "rev-parse", "HEAD")).toBe(synced); await success();
      const syncRecord = (await showLogs(page)).getByTestId("gittree-log-record").filter({ hasText: alpha.path }).filter({ hasText: "Git workflow" }).first();
      await expect(syncRecord).toContainText(/Succeeded · Pull[\s\S]*Succeeded · Push/);
      expect(await git(fixture.remote, "rev-parse", "refs/heads/main")).toBe(synced);
      expect(await read(`${alpha.path}/sync-only.txt`)).toBe("REMOTE_SYNC_PEER\n");
      const ahead = await commitRemoteFile(alpha.path, "sync-push.txt", "SYNC_PUSH\n", "Sync must push this commit");
      expect(await git(fixture.remote, "rev-parse", "refs/heads/main")).not.toBe(ahead);
      await open("Remote operations");
      await menu.getByRole("button", { name: "Sync", exact: true }).click();
      await expect.poll(() => git(fixture.remote, "rev-parse", "refs/heads/main")).toBe(ahead);
      await success();
    });
    await step("observes external remote file/ref changes and reconnects after an actual browser transport interruption", async () => {
      await write(`${alpha.path}/external-observed.txt`, "EXTERNAL_REMOTE_WATCHED\n");
      const row = panel.getByTestId(`gittree-file-${JSON.stringify([alpha.id, "worktree", "file", "external-observed.txt"])}`);
      await expect(row).toBeVisible();
      await git(alpha.path, "branch", "ui/remote-external-ref", "HEAD");
      await open("Branches");
      await expect(menu.getByRole("radio", { name: "ui/remote-external-ref", exact: true })).toBeVisible();
      await closeWorkflowMenu(page, alpha.id);
      await page.context().setOffline(true);
      await write(`${alpha.path}/while-disconnected.txt`, "REMOTE_OFFLINE_UPDATE\n");
      await page.context().setOffline(false);
      const offlineRow = panel.getByTestId(`gittree-file-${JSON.stringify([alpha.id, "worktree", "file", "while-disconnected.txt"])}`);
      await expect(offlineRow).toBeVisible({ timeout: 30_000 });
      await page.reload({ waitUntil: "domcontentloaded" }); await expect(panel).toBeVisible();
      const picker = panel.getByRole("button", { name: "Repositories", exact: true });
      if (await picker.getAttribute("aria-expanded") !== "true") await picker.click();
      await expect(panel.getByRole("checkbox", { name: alpha.path, exact: true })).toBeChecked();
      await picker.click();
      await expect(offlineRow).toBeVisible();
      expect(await read(`${alpha.path}/while-disconnected.txt`)).toBe("REMOTE_OFFLINE_UPDATE\n");
      expect(await git(beta.path, "rev-parse", "HEAD")).toBe(betaHead);
      expect(await git(worktree.path, "rev-parse", "HEAD")).toBe(linkedHead);
    });
  } finally {
    await page.context().setOffline(false).catch(() => {});
    await writeFile(join(fixture.output, "remote-summary.json"), JSON.stringify({
      completed, sourceFingerprint: fixture.sourceFingerprint, baseline: fixture.baseline, browser: page.context().browser()?.version(), device: fixture.device,
      coverage: "Actual remote Linux daemon and filesystem; local desktop Chromium via caller-owned SSH tunnel; local bare file remote on daemon machine. Browser offline/online interrupts its transport. Not native/mobile, HTTPS/SSH Git authentication, tunnel restart, daemon restart, or physical-network-disconnect acceptance.",
      actual: {
        alphaHead: await git(alpha.path, "rev-parse", "HEAD").catch(String), betaHead: await git(beta.path, "rev-parse", "HEAD").catch(String), worktreeHead: await git(worktree.path, "rev-parse", "HEAD").catch(String),
        remoteHead: await git(fixture.remote, "rev-parse", "refs/heads/main").catch(String), status: await git(alpha.path, "status", "--porcelain=v2", "--branch").catch(String),
      },
      diagnostics: { alerts: await workflow.getByRole("alert").allTextContents().catch(() => []), reviewVisible: await review.isVisible().catch(() => false) },
    }, null, 2), { mode: 0o600 });
  }
});
