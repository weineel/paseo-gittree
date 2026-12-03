import { expect, test } from "@playwright/test";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileId, git, loadFixture, repositoryId } from "./fixture.ts";
import { openRealGitTree, waitForLayout } from "./host-helpers.ts";
import { observeRefreshTraffic } from "./refresh-timing.ts";

test("resizable boundaries highlight and keep the resize cursor during a drag", async ({ page }) => {
  const fixture = loadFixture();
  const panel = await openRealGitTree(page, fixture);
  await waitForLayout(page, true);
  await expect(panel.getByTestId("gittree-change-tree-worktree").first()).toBeVisible();
  const picker = panel.getByRole("button", { name: "Repositories", exact: true });
  if (await picker.getAttribute("aria-expanded") !== "true") await picker.click();
  const handle = panel.getByTestId("gittree-resize-repositories");
  await handle.hover();
  await expect(handle).toHaveCSS("cursor", "ns-resize");
  const line = handle.getByTestId("gittree-resize-highlight");
  await expect(line).toHaveCSS("height", "3px");
  const box = (await handle.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(8);
  expect((await line.boundingBox())!.width).toBeCloseTo(box.width, 0);
  await panel.getByTestId("gittree-source-control").screenshot({ path: join(fixture.output, "group-resize-hover.png") });
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 45, { steps: 5 });
  await expect(line).toHaveCSS("height", "3px");
  expect(await page.evaluate(() => {
    const element = document.elementFromPoint(500, 500);
    return element && getComputedStyle(element).cursor;
  })).toBe("ns-resize");
  await page.mouse.up();
  await page.mouse.move(1, 1);
  await expect(line).toHaveCSS("height", "1px");
  await picker.click();
  await handle.hover();
  await expect(handle).not.toHaveCSS("cursor", "ns-resize");
  await expect(line).toHaveCSS("height", "1px");
});

test("repository and change subgroups do not briefly reverse their expanded state while saving", async ({ page }) => {
  const fixture = loadFixture();
  const panel = await openRealGitTree(page, fixture);
  const card = panel.getByTestId(`gittree-repository-${repositoryId(fixture.repositories.alpha)}`);
  const toggles = [
    card.getByRole("button", { name: /^Collapse or expand repository:/ }),
    card.getByTestId("gittree-change-tree-worktree").locator('[aria-expanded]').first(),
  ];
  for (const toggle of toggles) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const before = await toggle.getAttribute("aria-expanded");
      const frames = toggle.evaluate(async element => {
        const states = [element.getAttribute("aria-expanded")];
        for (let frame = 0; frame < 30; frame++) {
          await new Promise(requestAnimationFrame);
          const expanded = element.getAttribute("aria-expanded");
          if (expanded !== states.at(-1)) states.push(expanded);
        }
        return states;
      });
      await toggle.click();
      expect(await frames).toEqual([before, before === "true" ? "false" : "true"]);
    }
  }
});

test("opening and closing groups preserves the change viewport without intermediate layout jumps", async ({ page }) => {
  const fixture = loadFixture();
  const { alpha, beta } = fixture.repositories;
  const bulk = join(alpha.path, "group-stability");
  const outside = join(alpha.path, alpha.outside);
  const original = await readFile(outside);
  await mkdir(bulk, { recursive: true });
  try {
    await Promise.all(Array.from({ length: 45 }, (_, index) => writeFile(join(bulk, `file-${String(index).padStart(2, "0")}.txt`), "group stability\n")));
    const panel = await openRealGitTree(page, fixture);
    await waitForLayout(page, true);
    const section = panel.getByTestId("gittree-section-changes");
    await expect(section.getByRole("button", { name: /group-stability\/file-44.txt/ }).first()).toBeAttached();
    const draft = panel.getByTestId(`gittree-repository-${repositoryId(beta)}`).getByRole("textbox", { name: "Commit message", exact: true });
    await draft.fill("Keep my draft while alpha is saved");
    const beforeScroll = await section.evaluate(element => {
      const scroll = Array.from(element.querySelectorAll<HTMLElement>("div")).find(node => /auto|scroll/.test(getComputedStyle(node).overflowY))!;
      scroll.scrollTop = 240;
      return scroll.scrollTop;
    });
    expect(beforeScroll).toBeGreaterThan(100);
    const outsideRow = section.getByTestId(fileId(alpha, "worktree", alpha.outside));
    await expect(outsideRow).toBeAttached();
    const replacement = join(bulk, "atomic-save.tmp");
    await writeFile(replacement, await git(fixture, alpha, "show", `:${alpha.outside}`));
    await rename(replacement, outside);
    await expect(outsideRow).toHaveCount(0);
    await expect(draft).toHaveValue("Keep my draft while alpha is saved");
    const scrollTop = () => section.evaluate(element => Array.from(element.querySelectorAll<HTMLElement>("div")).find(node => /auto|scroll/.test(getComputedStyle(node).overflowY))!.scrollTop);
    await expect.poll(scrollTop).toBe(beforeScroll);
    const toggle = panel.getByRole("button", { name: "Repository changes", exact: true });
    const frames = panel.evaluate(async element => {
      const read = () => Array.from(element.querySelectorAll('[data-testid^="gittree-section-"]')).map(node => {
        const box = node.getBoundingClientRect();
        return [Math.round(box.y), Math.round(box.height)];
      });
      const samples: number[][][] = [read()];
      for (let frame = 0; frame < 36; frame++) {
        await new Promise(requestAnimationFrame);
        samples.push(read());
      }
      return samples;
    });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const samples = await frames;
    const states = [...new Set(samples.map(sample => JSON.stringify(sample)))];
    expect(states, "a direct collapse may only paint its original and final layout").toHaveLength(2);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect.poll(scrollTop).toBe(beforeScroll);
  } finally {
    await writeFile(outside, original);
    await rm(bulk, { recursive: true, force: true });
  }
});

test("reopening Graph paints its existing commits immediately", async ({ page }) => {
  const panel = await openRealGitTree(page, loadFixture());
  await page.setViewportSize({ width: 600, height: 900 });
  await waitForLayout(page, false);
  const toggle = panel.getByTestId("gittree-graph-toggle");
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  const row = panel.getByRole("button", { name: /^Inspect commit:/ }).first();
  await expect(row).toBeVisible();
  await expect.poll(async () => (await row.boundingBox())!.width).toBeGreaterThanOrEqual((await panel.boundingBox())!.width - 1);
  const expectedWidth = (await row.boundingBox())!.width;
  for (let attempt = 0; attempt < 6; attempt++) {
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const frames = panel.evaluate(async (element, width) => {
      const unstable: { frame: number; widths: number[] }[] = [];
      for (let frame = 0; frame < 24; frame++) {
        await new Promise(requestAnimationFrame);
        const expanded = element.querySelector('[data-testid="gittree-graph-toggle"]')?.getAttribute("aria-expanded") === "true";
        const rows = Array.from(element.querySelectorAll('[data-testid^="gittree-history-commit-"]'));
        if (expanded && !rows.some(row => { const box = row.getBoundingClientRect(); return box.height > 0 && Math.abs(box.width - width) <= 1; })) unstable.push({ frame, widths: rows.map(row => row.getBoundingClientRect().width) });
      }
      return unstable;
    }, expectedWidth);
    await toggle.click();
    expect(await frames, "existing Graph rows must retain their width without blank or intermediate layouts").toEqual([]);
  }
});

test("a folded wide Graph only occupies its title and restores its expanded height", async ({ page }) => {
  const fixture = loadFixture();
  const target = fixture.repositories.alpha;
  const traffic = observeRefreshTraffic(page);
  const panel = await openRealGitTree(page, fixture);
  await waitForLayout(page, true);
  const graph = panel.getByTestId("gittree-section-graph");
  const toggle = panel.getByTestId("gittree-graph-toggle");
  await panel.getByRole("button", { name: `Open history: ${target.path}`, exact: true }).click();
  const checks = () => traffic.filter(event => event.type === "plugin.rpc.invoke.request" && event.method.startsWith("history."));
  await expect.poll(() => checks().length).toBeGreaterThan(0);
  const before = (await graph.boundingBox())!.height;
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.poll(async () => (await graph.boundingBox())!.height).toBeCloseTo((await toggle.boundingBox())!.height, 0);
  await expect(panel.getByTestId("gittree-resize-graph")).not.toHaveCSS("cursor", "ns-resize");
  const start = traffic.length;
  const previous = checks().length;
  await git(fixture, target, "branch", "folded-graph-probe", "HEAD");
  try {
    await expect.poll(() => traffic.slice(start).some(event => event.repositoryIds?.includes(repositoryId(target)))).toBe(true);
    // Allow the visible Graph's 150 ms refs-check debounce to elapse while folded.
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 350)));
    expect(checks().length).toBe(previous);
    await toggle.click();
    await expect.poll(async () => (await graph.boundingBox())!.height).toBeCloseTo(before, 0);
    await expect.poll(() => checks().length).toBeGreaterThan(previous);
  } finally {
    await git(fixture, target, "branch", "-d", "folded-graph-probe");
  }
});

test("compact mouse resizing keeps theme contrast and releases its overlay when focus is lost", async ({ page }) => {
  const fixture = loadFixture();
  const panel = await openRealGitTree(page, fixture);
  await page.setViewportSize({ width: 600, height: 900 });
  await waitForLayout(page, false);
  await panel.getByRole("button", { name: "Repositories", exact: true }).click();
  await expect(panel.getByTestId("gittree-change-tree-worktree").first()).toBeVisible();
  const handle = panel.getByTestId("gittree-resize-repositories");
  const line = handle.getByTestId("gittree-resize-highlight");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await handle.hover();
    await expect(handle).toHaveCSS("cursor", "ns-resize");
    await expect(line).toHaveCSS("height", "3px");
    expect(await line.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(await handle.evaluate(element => getComputedStyle(element).backgroundColor));
    await panel.getByTestId("gittree-source-control").screenshot({ path: join(fixture.output, `group-resize-${colorScheme}.png`) });
  }
  await page.mouse.down();
  await expect(panel.getByTestId("gittree-resize-overlay")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(panel.getByTestId("gittree-resize-overlay")).toHaveCount(0);
  await page.mouse.up();
});

test("Graph reopens at the current width after resizing the window while folded", async ({ page }) => {
  const panel = await openRealGitTree(page, loadFixture());
  await page.setViewportSize({ width: 760, height: 900 });
  await waitForLayout(page, false);
  const toggle = panel.getByTestId("gittree-graph-toggle");
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  const row = panel.getByRole("button", { name: /^Inspect commit:/ }).first();
  await expect(row).toBeVisible();
  await expect.poll(async () => (await row.boundingBox())!.width).toBeGreaterThanOrEqual((await panel.boundingBox())!.width - 1);
  const expectedWidth = (await row.boundingBox())!.width;
  await page.setViewportSize({ width: 600, height: 900 });
  await expect.poll(async () => (await row.boundingBox())!.width).toBeLessThan(expectedWidth - 10);
  await toggle.click();
  await page.setViewportSize({ width: 760, height: 900 });
  await expect.poll(async () => (await panel.getByTestId("gittree-section-graph").boundingBox())!.width).toBeCloseTo(expectedWidth, 0);
  const frames = panel.evaluate(async (element, width) => {
    const incorrectWidths: number[][] = [];
    for (let frame = 0; frame < 24; frame++) {
      await new Promise(requestAnimationFrame);
      const expanded = element.querySelector('[data-testid="gittree-graph-toggle"]')?.getAttribute("aria-expanded") === "true";
      const boxes = Array.from(element.querySelectorAll('[data-testid^="gittree-history-commit-"]')).map(row => row.getBoundingClientRect()).filter(box => box.height > 0);
      if (expanded && !boxes.some(box => Math.abs(box.width - width) <= 1)) incorrectWidths.push(boxes.map(box => box.width));
    }
    return incorrectWidths;
  }, expectedWidth);
  await toggle.click();
  expect(await frames, "reopening after a window resize must not paint the previous width").toEqual([]);
});

test("boundaries with no available space do not advertise resizing", async ({ page }) => {
  const panel = await openRealGitTree(page, loadFixture());
  await page.setViewportSize({ width: 600, height: 180 });
  await waitForLayout(page, false);
  const picker = panel.getByRole("button", { name: "Repositories", exact: true });
  if (await picker.getAttribute("aria-expanded") !== "true") await picker.click();
  const repos = panel.getByTestId("gittree-section-repositories");
  await expect.poll(async () => (await repos.boundingBox())!.height).toBeCloseTo((await picker.boundingBox())!.height, 0);
  await expect(panel.getByTestId("gittree-resize-repositories")).not.toHaveCSS("cursor", "ns-resize");
});
