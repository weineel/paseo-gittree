import { observeRefreshTraffic } from "./refresh-timing.ts";
import { expect, type Page } from "@playwright/test";
import { mkdir, writeFile, appendFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { createUiRepository, gitInFixture, selectUiRepository, showLogs, type UiHostFixture } from "./host-helpers.ts";

export async function measureWorkspacePerformance(page: Page, fixture: UiHostFixture, open: () => Promise<void>, existingRoots?: [string, string]) {
  const repository = await createUiRepository(fixture, "performance-ui");
  const paths = [...(existingRoots ?? [fixture.repositories.alpha.path, fixture.repositories.beta.path]), repository.path];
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
  const traffic = observeRefreshTraffic(page);
  const opening = Date.now();
  await open();
  const card = await selectUiRepository(page, repository);
  const logs = await showLogs(page);
  await expect(logs).toContainText("Watching local changes", { timeout: 60_000 });
  await expect(logs).toContainText(/1\d{4} directories/);
  const readyMs = Date.now() - opening;
  const startup = traffic.slice();
  console.log("Warm workspace ready for 100 saves and 100 single-file stages");
  await page.getByTestId("gittree-log-toggle").click();
  await card.scrollIntoViewIfNeeded();
  if (!await page.evaluate(() => document.hasFocus() && document.visibilityState === "visible")) await page.bringToFront();
  await expect.poll(() => page.evaluate(() => document.hasFocus() && document.visibilityState === "visible")).toBe(true);
  const foreground = await page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>('[data-testid="gittree-panel"]')!;
    panel.dataset.backgroundTransitions = "0";
    const background = () => { panel.dataset.backgroundTransitions = String(Number(panel.dataset.backgroundTransitions) + 1); };
    window.addEventListener("blur", background);
    document.addEventListener("visibilitychange", () => { if (document.hidden) background(); });
    return { focused: document.hasFocus(), visibility: document.visibilityState, width: window.innerWidth, height: window.innerHeight };
  });
  const header = card.getByTestId(`gittree-repository-header-${repository.id}`);

  const rowId = (group: string) => `gittree-file-${JSON.stringify([repository.id, group, "file", "timing.txt"])}`;
  const stage = card.getByRole("button", { name: `Stage: ${repository.path} · Changes · timing.txt (1 shown files)`, exact: true });
  const samples: { kind: "stage" | "save"; index: number; time: number; ms: number; ok: boolean; feedback?: string; error?: string }[] = [];
  let failureLog: string | null = null;
  const p95 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1];
  try {
    for (let index = 0; index < 100; index++) {
      const changed = index % 2 === 0;
      const start = performance.now();
      await writeFile(file, changed ? `modified ${index}\n` : "base\n");
      const written = performance.now(), time = Date.now();
      try {
        await page.waitForFunction(({ headerId, row, changed }) => {
          const header = document.querySelector(`[data-testid="${headerId}"]`);
          const file = Array.from(document.querySelectorAll('[data-testid]')).find(element => element.getAttribute('data-testid') === row);
          return header && Array.from(header.querySelectorAll('div')).some(element => element.childElementCount === 0 && element.textContent === String(changed ? 1 : 0)) && Boolean(file) === changed;
        }, { headerId: `gittree-repository-header-${repository.id}`, row: rowId("worktree"), changed }, { timeout: 5_000, polling: "raf" });
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
        samples.push({ kind: "save", index, time, ms: performance.now() - written, ok: true });
      } catch (error) { samples.push({ kind: "save", index, time, ms: performance.now() - written, ok: false, error: String(error) }); throw error; }
      expect(written - start).toBeLessThan(1_000);
    }
    await writeFile(file, "stage timing\n");
    await expect(stage).toBeEnabled();
    for (let index = 0; index < 100; index++) {
      await expect(stage).toBeEnabled();
      await stage.evaluate((button, stagedRow) => {
        const panel = button.closest('[data-testid="gittree-panel"]') as HTMLElement;
        const initialIcon = button.querySelector("svg")?.innerHTML;
        delete panel.dataset.feedbackMs;
        button.addEventListener("click", () => {
          const start = performance.now();
          panel.dataset.clickTime = String(Date.now());
          const frame = () => {
            const icon = button.querySelector("svg");
            const busy = button.getAttribute("aria-busy") === "true" && !!icon && icon.innerHTML !== initialIcon && icon.getBoundingClientRect().height > 0;
            const moved = Array.from(panel.querySelectorAll("[data-testid]")).some(el => el.getAttribute("data-testid") === stagedRow && el.getBoundingClientRect().height > 0);
            if (busy || moved) requestAnimationFrame(() => {
              panel.dataset.feedbackKind = busy ? "pending-icon" : "staged-row";
              panel.dataset.feedbackMs = String(performance.now() - start);
            });
            else if (performance.now() - start < 5000) requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        }, { once: true, capture: true });
      }, rowId("index"));
      const start = performance.now(), time = Date.now();
      try {
        await stage.click();
        await expect(page.getByTestId("gittree-panel")).toHaveAttribute("data-feedback-ms", /\d/, { timeout: 5_000 });
        const observed = await page.getByTestId("gittree-panel").evaluate(element => {
          const data = (element as HTMLElement).dataset;
          return { time: Number(data.clickTime), ms: Number(data.feedbackMs), feedback: data.feedbackKind };
        });
        await expect(card.getByTestId(rowId("index"))).toBeVisible();
        await expect(card.getByTestId(`gittree-file-actions-${repository.id}`)).toHaveAttribute("aria-busy", "false");
        // Prepare the next sample outside the measured UI operation. Running
        // a second UI job per sample would exceed the existing 100 retained
        // task capacity before collecting 100 Stage samples.
        await gitInFixture(fixture, repository.path, "reset", "--quiet", "HEAD", "--", "timing.txt");
        await expect(card.getByTestId(rowId("worktree"))).toBeVisible();
        samples.push({ kind: "stage", index, ...observed, ok: true });
      } catch (error) { samples.push({ kind: "stage", index, time, ms: performance.now() - start, ok: false, error: String(error) }); failureLog = await (await showLogs(page)).textContent(); throw error; }
      if ((index + 1) % 20 === 0) console.log(`Completed ${index + 1}/100 stage samples`);
    }
    expect(p95(samples.filter(value => value.kind === "stage").map(value => value.ms))).toBeLessThanOrEqual(100);
    expect(p95(samples.filter(value => value.kind === "save").map(value => value.ms))).toBeLessThanOrEqual(1_000);
    expect(await gitInFixture(fixture, repository.path, "diff", "--cached", "--name-only")).toBe("");
    await expect(header).toBeVisible();
    await expect(page.getByTestId("gittree-panel")).toHaveAttribute("data-background-transitions", "0");
  } finally {
    await writeFile(join(fixture.output, "refresh-wire-timing.json"), JSON.stringify(traffic), { mode: 0o600 });
    await writeFile(join(fixture.output, "performance-summary.json"), JSON.stringify({
      host: fixture.baseURL, sourceFingerprint: fixture.sourceFingerprint, hostVersion: fixture.daemonVersion, repositories: 3, createdDirectories: 10_002,
      foreground: { ...foreground, backgroundTransitions: await page.getByTestId("gittree-panel").getAttribute("data-background-transitions") },
      coverage: "Real local Paseo host; save measured on Node monotonic clock after write resolves until both DOM states and a following animation frame; stage measured on browser click capture until clicked file button shows its pending icon or the staged row appears and a following animation frame. Each staged file is reset by fixture Git outside the measurement to prepare the next sample. No physical-phone or remote acceptance.",
      stageP95: p95(samples.filter(value => value.kind === "stage" && value.ok).map(value => value.ms)) ?? null,
      saveP95: p95(samples.filter(value => value.kind === "save" && value.ok).map(value => value.ms)) ?? null,
      startupTraffic: {
        workspaceEvents: startup.filter(event => event.type === "plugin.rpc.event" && event.method === "workspace.watch").length,
        workflowCatalogReads: startup.filter(event => event.type === "plugin.rpc.invoke.request" && event.method === "workflows.catalog").length,
      },
      failures: samples.filter(value => !value.ok).length, timeouts: samples.filter(value => !value.ok && /timed? ?out|timeout/i.test(value.error ?? "")).length, readyMs, failureLog, samples,
    }, null, 2), { mode: 0o600 });
  }
}
