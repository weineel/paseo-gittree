import { test, expect } from "@playwright/test";
import { mkdir, writeFile, appendFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { loadFixture } from "./fixture.ts";
import { createUiRepository, gitInFixture, openRealGitTree, selectUiRepository, showLogs } from "./host-helpers.ts";

// Run alone so that the workspace has exactly three repositories:
// GITTREE_PERFORMANCE=1 node scripts/ui-host.mjs tests/ui/performance.spec.ts
// This is real local Web-host timing, not physical-device or remote acceptance.
test("warm local three-repository workspace with ten thousand directories meets feedback and save targets", async ({ page }) => {
  test.skip(process.env.GITTREE_PERFORMANCE !== "1", "Explicit local performance run, separate from functional acceptance");
  test.setTimeout(600_000);
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "performance-ui");
  const paths = [fixture.repositories.alpha.path, fixture.repositories.beta.path, repository.path];
  for (const path of paths) {
    await mkdir(join(path, ".git", "info"), { recursive: true });
    await appendFile(join(path, ".git", "info", "exclude"), "\nperf-directories/\n");
    for (let batch = 0; batch < 34; batch++) {
      await Promise.all(Array.from({ length: Math.min(100, 3333 - batch * 100) }, (_, offset) => mkdir(join(path, "perf-directories", String(batch * 100 + offset)), { recursive: true })));
    }
  }
  const file = join(repository.path, "timing.txt");
  await writeFile(file, "base\n");
  await gitInFixture(fixture, repository.path, "add", "--", "timing.txt");
  await gitInFixture(fixture, repository.path, "commit", "-qm", "Performance base");
  await openRealGitTree(page, fixture);
  const card = await selectUiRepository(page, repository);
  const logs = await showLogs(page);
  await expect(logs).toContainText("Watching local changes", { timeout: 60_000 });
  await expect(logs).toContainText(/1\d{4} directories/);
  await page.getByTestId("gittree-log-toggle").click();
  await card.scrollIntoViewIfNeeded();
  const header = card.getByTestId(`gittree-repository-header-${repository.id}`);
  const actionRoot = card.getByTestId(`gittree-file-actions-${repository.id}`);
  const rowId = (group: string) => `gittree-file-${JSON.stringify([repository.id, group, "file", "timing.txt"])}`;
  const stage = card.getByRole("button", { name: `Stage: ${repository.path} · Changes (1 shown files)`, exact: true });
  const samples: { kind: "stage" | "save"; index: number; ms: number; ok: boolean; error?: string }[] = [];
  let failureLog: string | null = null;
  const p95 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1];
  try {
    for (let index = 0; index < 100; index++) {
      const changed = index % 2 === 0;
      const start = performance.now();
      await writeFile(file, changed ? `modified ${index}\n` : "base\n");
      const written = performance.now();
      try {
        await page.waitForFunction(({ headerId, row, changed }) => {
          const header = document.querySelector(`[data-testid="${headerId}"]`);
          const file = Array.from(document.querySelectorAll('[data-testid]')).find(element => element.getAttribute('data-testid') === row);
          return header && Array.from(header.querySelectorAll('div')).some(element => element.childElementCount === 0 && element.textContent === String(changed ? 1 : 0)) && Boolean(file) === changed;
        }, { headerId: `gittree-repository-header-${repository.id}`, row: rowId("worktree"), changed }, { timeout: 5_000, polling: "raf" });
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
        samples.push({ kind: "save", index, ms: performance.now() - written, ok: true });
      } catch (error) { samples.push({ kind: "save", index, ms: performance.now() - written, ok: false, error: String(error) }); throw error; }
      expect(written - start).toBeLessThan(1_000);
    }
    await writeFile(file, "stage timing\n");
    await expect(stage).toBeEnabled();
    for (let index = 0; index < 100; index++) {
      await expect(stage).toBeEnabled();
      await actionRoot.evaluate(root => {
        root.removeAttribute("data-feedback-ms");
        root.addEventListener("click", () => {
          const start = performance.now();
          const frame = () => {
            if (root.getAttribute("aria-busy") === "true") requestAnimationFrame(() => root.setAttribute("data-feedback-ms", String(performance.now() - start)));
            else if (performance.now() - start < 5_000) requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        }, { once: true, capture: true });
      });
      const start = performance.now();
      try {
        await stage.click();
        await expect(actionRoot).toHaveAttribute("data-feedback-ms", /\d/, { timeout: 5_000 });
        samples.push({ kind: "stage", index, ms: Number(await actionRoot.getAttribute("data-feedback-ms")), ok: true });
        await expect(card.getByTestId(rowId("index"))).toBeVisible();
        await expect(actionRoot).toHaveAttribute("aria-busy", "false");
        // Prepare the next sample outside the measured UI operation. Running
        // a second UI job per sample would exceed the existing 100 retained
        // task capacity before collecting 100 Stage samples.
        await gitInFixture(fixture, repository.path, "reset", "--quiet", "HEAD", "--", "timing.txt");
        await expect(card.getByTestId(rowId("worktree"))).toBeVisible();
      } catch (error) { samples.push({ kind: "stage", index, ms: performance.now() - start, ok: false, error: String(error) }); failureLog = await (await showLogs(page)).textContent(); throw error; }
      if ((index + 1) % 20 === 0) console.log(`Completed ${index + 1}/100 stage samples`);
    }
    expect(p95(samples.filter(value => value.kind === "stage").map(value => value.ms))).toBeLessThanOrEqual(100);
    expect(p95(samples.filter(value => value.kind === "save").map(value => value.ms))).toBeLessThanOrEqual(1_000);
    expect(await gitInFixture(fixture, repository.path, "diff", "--cached", "--name-only")).toBe("");
    await expect(header).toBeVisible();
  } finally {
    await writeFile(join(fixture.output, "performance-summary.json"), JSON.stringify({
      sourceFingerprint: fixture.sourceFingerprint, hostVersion: fixture.daemonVersion, repositories: 3, createdDirectories: 10_002,
      coverage: "Real local Paseo Web host, foreground 1440x1100 Chrome; save measured on Node monotonic clock after write resolves until both DOM states and a following animation frame; stage measured on browser click capture until busy state and a following animation frame. Each staged file is reset by fixture Git outside the measurement to prepare the next sample. No physical-phone or remote acceptance.",
      stageP95: p95(samples.filter(value => value.kind === "stage" && value.ok).map(value => value.ms)) ?? null,
      saveP95: p95(samples.filter(value => value.kind === "save" && value.ok).map(value => value.ms)) ?? null,
      failures: samples.filter(value => !value.ok).length, failureLog, samples,
    }, null, 2), { mode: 0o600 });
  }
});
