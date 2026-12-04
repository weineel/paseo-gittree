import { expectLog, showLogs, focusPluginPanel, expectWorkflowCompleted } from "./host-helpers.ts";
import { expect, test } from "@playwright/test";
import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { jobSnapshotSchema, type JobSnapshot } from "../../shared/jobs.ts";
import { loadFixture } from "./fixture.ts";
import { createUiRepository, gitInFixture, openRealGitTree, selectUiRepository } from "./host-helpers.ts";

test("a real slow hunk-stage job keeps its owner and Cancel across the wide/narrow breakpoint", async ({ page }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "layout-job-ui");
  const git = (...args: string[]) => gitInFixture(fixture, repository.path, ...args);
  const file = "content.txt", path = join(repository.path, file);
  await writeFile(path, "LAYOUT_BASE_A\nLAYOUT_BASE_B\n");
  await git("add", "--", file);
  await git("commit", "--quiet", "--message", "Layout job base");
  const filter = join(repository.path, ".git", "ui-gated-clean.cjs");
  // Gates and markers are outside the scanned workspace, so arming the gate
  // does not itself trigger a repository refresh or a competing Git status.
  const hold = join(fixture.root, "layout-clean-hold"), release = join(fixture.root, "layout-clean-release"), marker = join(fixture.root, "layout-clean-started");
  await writeFile(filter, `const fs=require('node:fs');const chunks=[];process.stdin.on('data',c=>chunks.push(c));process.stdin.on('end',()=>{const input=Buffer.concat(chunks);const deadline=Date.now()+30000;function done(){process.stdout.write(input);}function wait(){if(!fs.existsSync(${JSON.stringify(hold)})||fs.existsSync(${JSON.stringify(release)})||Date.now()>deadline){done();return;}try{fs.writeFileSync(${JSON.stringify(marker)},String(process.pid),{flag:'wx'});}catch{}setTimeout(wait,25);}wait();});\n`);
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  await git("config", "filter.gittree-ui-layout.clean", `${quote(process.execPath)} ${quote(filter)}`);
  await git("config", "filter.gittree-ui-layout.required", "true");
  await writeFile(join(repository.path, ".gitattributes"), "content.txt filter=gittree-ui-layout\n");
  await writeFile(path, "LAYOUT_BASE_A\nLAYOUT_BASE_B\nLAYOUT_RESIZE_FIRST\nLAYOUT_RESIZE_SECOND\n");
  const indexBefore = await git("show", `:${file}`);
  const workingBefore = await readFile(path, "utf8");
  const snapshots: JobSnapshot[] = [];
  page.on("websocket", socket => socket.on("framereceived", frame => {
    const visit = (value: unknown, depth: number) => {
      if (!value || depth > 12) return;
      const parsed = jobSnapshotSchema.safeParse(value);
      if (parsed.success) { snapshots.push(parsed.data); return; }
      if (typeof value === "string" && /^[\[{]/.test(value)) { try { visit(JSON.parse(value), depth + 1); } catch {} }
      else if (Array.isArray(value)) value.forEach(item => visit(item, depth + 1));
      else if (typeof value === "object") Object.values(value).forEach(item => visit(item, depth + 1));
    };
    try { visit(JSON.parse(typeof frame.payload === "string" ? frame.payload : frame.payload.toString()), 0); } catch {}
  }));
  let beforeResizeJobId = "", filterStarted = false, cancelled = false;
  try {
    await openRealGitTree(page, fixture);
    const card = await selectUiRepository(page, repository);
    await card.getByTestId(`gittree-file-${JSON.stringify([repository.id, "worktree", "file", file])}`).getByRole("button", { name: /^Open diff:/ }).click();
    const diff = page.getByTestId("gittree-diff");
    await expect(diff.getByRole("button", { name: "Stage hunk", exact: true })).toBeEnabled();
    await writeFile(hold, "hold");
    const lines = diff.getByTestId("gittree-diff-lines");
    const beforeJob = await lines.boundingBox();
    await diff.getByRole("button", { name: "Stage hunk", exact: true }).click();
    await expect.poll(() => access(marker).then(() => true, () => false)).toBe(true);
    filterStarted = true;
    await expect(diff.getByRole("button", { name: "Cancel Git operation", exact: true })).toBeVisible();
    await expect.poll(() => snapshots.some(value => value.status === "running")).toBe(true);
    expect(await lines.boundingBox()).toEqual(beforeJob);
    beforeResizeJobId = snapshots.find(value => value.status === "running")!.id;
    await page.setViewportSize({ width: 600, height: 900 });
    await expect(diff).toBeVisible();
    await expect(diff.getByRole("button", { name: "Cancel Git operation", exact: true })).toBeVisible();
    await expect(diff.getByRole("button", { name: "Close diff", exact: true })).toBeDisabled();
    await expect(diff.getByText("LAYOUT_RESIZE_FIRST", { exact: true })).toBeVisible();
    await expect(diff.getByRole("checkbox")).toHaveCount(0);
    expect(new Set(snapshots.map(value => value.id)).size).toBe(1);
    await diff.getByRole("button", { name: "Cancel Git operation", exact: true }).click();
    await expectLog(page, /Cancelled|cancelled/i);
    await focusPluginPanel(page, "file-diff");
    await expect(diff.getByRole("button", { name: "Cancel Git operation", exact: true })).toHaveCount(0);
    await expect.poll(() => snapshots.findLast(value => value.id === beforeResizeJobId)?.status).toBe("cancelled");
    cancelled = true;
    await writeFile(release, "release");
    expect(await git("show", `:${file}`)).toBe(indexBefore);
    expect(await readFile(path, "utf8")).toBe(workingBefore);
    await page.setViewportSize({ width: 1440, height: 1100 });
    await expect(page.getByTestId("gittree-diff")).toBeVisible();
    await expectLog(page, /Cancelled|cancelled/i);
    await focusPluginPanel(page, "file-diff");
    await expect(diff.getByRole("button", { name: "Close diff", exact: true })).toBeEnabled();
    expect(new Set(snapshots.map(value => value.id)).size).toBe(1);
    await diff.screenshot({ path: join(fixture.output, "layout-job-cancelled.png"), animations: "disabled" });
  } finally {
    await writeFile(release, "release");
    await writeFile(join(fixture.output, "layout-job-summary.json"), JSON.stringify({
      hostVersion: fixture.daemonVersion, sourceFingerprint: fixture.sourceFingerprint, repository: repository.path,
      filterStarted, cancelled, uniqueJobIds: new Set(snapshots.map(value => value.id)).size,
      finalStatus: snapshots.findLast(value => value.id === beforeResizeJobId)?.status ?? null,
      indexUnchanged: (await git("show", `:${file}`)) === indexBefore,
      workingFileUnchanged: (await readFile(path, "utf8")) === workingBefore,
      coverage: "Real Git clean filter, UI selection and cancellation across desktop viewport resize. No mocked delay or physical phone acceptance.",
    }, null, 2), { mode: 0o600 });
  }
});
