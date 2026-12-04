import { expect, test, type Locator } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { animation, raster } from "../helpers/images.ts";
import { IMAGE_MAX_BYTES } from "../../shared/images.ts";
import { loadFixture } from "./fixture.ts";
import { createUiRepository, gitInFixture, openRealGitTree, selectUiRepository } from "./host-helpers.ts";

async function imagePixel(image: Locator) {
  return image.evaluate(element => {
    const img = element instanceof HTMLImageElement ? element : element.querySelector("img");
    if (!img?.complete || !img.naturalWidth) return [];
    const canvas = document.createElement("canvas");
    canvas.width = 1; canvas.height = 1;
    const context = canvas.getContext("2d")!;
    context.drawImage(img, 0, 0);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  });
}

test("image diff opens a new image and compares staged and working versions at the same scale", async ({ page }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "image-diff-ui");
  const path = join(repository.path, "icon.png");
  await writeFile(path, await raster("blue", 32));
  await openRealGitTree(page, fixture);
  const card = await selectUiRepository(page, repository);
  const open = card.getByRole("button", { name: /^Open diff:.*icon\.png/ });
  await open.click();
  const diff = page.getByTestId("gittree-diff");
  const viewer = diff.getByTestId("gittree-image-diff");
  await expect(viewer.getByRole("img", { name: "New image" })).toBeVisible();
  await expect(viewer.getByRole("img", { name: "Old image" })).toHaveCount(0);
  await diff.getByRole("button", { name: "Stage file", exact: true }).click();
  await expect.poll(() => gitInFixture(fixture, repository.path, "status", "--porcelain")).toContain("A  icon.png");
  await diff.getByRole("button", { name: "Close diff", exact: true }).click();
  await gitInFixture(fixture, repository.path, "add", ".");
  await gitInFixture(fixture, repository.path, "commit", "-qm", "blue icon");
  await writeFile(path, await raster("green", 64));
  await gitInFixture(fixture, repository.path, "add", ".");
  await writeFile(path, await raster("orange", 64));
  await expect(open).toHaveCount(2);
  await open.first().click();
  await expect(viewer).toContainText("32 × 32");
  await expect(viewer).toContainText("64 × 64");
  const old = viewer.getByRole("img", { name: "Old image", exact: true });
  const current = viewer.getByRole("img", { name: "New image", exact: true });
  await expect(old).toBeVisible();
  await expect(current).toBeVisible();
  await expect.poll(() => imagePixel(old)).toEqual([0, 0, 255, 255]);
  await expect.poll(() => imagePixel(current)).toEqual([0, 128, 0, 255]);
  const oldBox = (await old.boundingBox())!, newBox = (await current.boundingBox())!;
  expect(newBox.width / oldBox.width).toBeCloseTo(2, 1);
  expect(newBox.x).toBeGreaterThan(oldBox.x);
  await page.setViewportSize({ width: 600, height: 900 });
  await expect(old).toBeVisible();
  await expect(current).toBeVisible();
  await expect(async () => {
    const narrowOld = (await old.boundingBox())!, narrowNew = (await current.boundingBox())!;
    expect(narrowNew.x).toBeGreaterThan(narrowOld.x);
    expect(narrowNew.width / narrowOld.width).toBeCloseTo(2, 1);
    expect(narrowNew.x + narrowNew.width).toBeLessThanOrEqual(600);
  }).toPass();
  await viewer.screenshot({ path: join(fixture.output, "image-diff-narrow.png") });
});

test("SVG toggles between source and images and preserves transparent image pixels", async ({ page }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "svg-diff-ui");
  const path = join(repository.path, "icon.svg");
  const svg = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect x="8" y="8" width="16" height="16" fill="${color}"/></svg>\n`;
  await writeFile(path, svg("blue"));
  await gitInFixture(fixture, repository.path, "add", ".");
  await gitInFixture(fixture, repository.path, "commit", "-qm", "blue SVG");
  await writeFile(path, svg("green"));
  await openRealGitTree(page, fixture);
  const card = await selectUiRepository(page, repository);
  await card.getByRole("button", { name: /^Open diff:.*icon\.svg/ }).click();
  const diff = page.getByTestId("gittree-diff");
  await expect(diff.getByRole("tab", { name: "Source", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(diff.getByLabel("Added line", { exact: true })).toContainText('fill="green"');
  await diff.getByRole("tab", { name: "Image", exact: true }).click();
  const viewer = diff.getByTestId("gittree-image-diff");
  await expect(viewer.getByRole("img", { name: "New image", exact: true })).toBeVisible();
  await expect.poll(() => imagePixel(viewer.getByRole("img", { name: "New image", exact: true }))).toEqual([0, 0, 0, 0]);
  await viewer.screenshot({ path: join(fixture.output, "svg-diff-transparent.png") });
  await diff.getByRole("tab", { name: "Source", exact: true }).click();
  await expect(diff.getByLabel("Added line", { exact: true })).toContainText('fill="green"');
});

test("100% view pans both images together and a failed side leaves the other image visible", async ({ page }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "image-details-ui");
  await writeFile(join(repository.path, "large.png"), await raster("blue", 1000, 800));
  await writeFile(join(repository.path, "limited.png"), Buffer.alloc(IMAGE_MAX_BYTES + 1));
  await gitInFixture(fixture, repository.path, "add", ".");
  await gitInFixture(fixture, repository.path, "commit", "-qm", "old images");
  await writeFile(join(repository.path, "large.png"), await raster("green", 2000, 1600));
  await writeFile(join(repository.path, "limited.png"), await raster("orange"));
  await openRealGitTree(page, fixture);
  const card = await selectUiRepository(page, repository);
  await card.getByRole("button", { name: /^Open diff:.*large\.png/ }).click();
  const diff = page.getByTestId("gittree-diff");
  const viewer = diff.getByTestId("gittree-image-diff");
  const old = viewer.getByRole("img", { name: "Old image", exact: true });
  const current = viewer.getByRole("img", { name: "New image", exact: true });
  await expect(old).toBeVisible();
  await expect(current).toBeVisible();
  await viewer.getByRole("button", { name: "100%", exact: true }).click();
  await expect.poll(async () => (await old.boundingBox())?.width).toBe(1000);
  await expect.poll(async () => (await current.boundingBox())?.width).toBe(2000);
  const before = (await old.boundingBox())!, after = (await current.boundingBox())!;
  const pane = (await viewer.getByTestId("gittree-image-pane-old").boundingBox())!;
  await page.mouse.move(pane.x + 100, pane.y + 100);
  await page.mouse.down();
  await page.mouse.move(pane.x + 20, pane.y + 50, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await old.boundingBox())!.x - before.x).toBeCloseTo(-80, 0);
  await expect.poll(async () => (await current.boundingBox())!.x - after.x).toBeCloseTo(-80, 0);
  await viewer.getByRole("button", { name: "Fit", exact: true }).click();
  expect((await old.boundingBox())!.width).toBeLessThan(1000);
  await page.setViewportSize({ width: 1440, height: 360 });
  await expect.poll(async () => {
    const picture = (await current.boundingBox())!, pane = (await viewer.getByTestId("gittree-image-pane-new").boundingBox())!;
    return picture.height > 0 && picture.y >= pane.y && picture.y + picture.height <= pane.y + pane.height && pane.y + pane.height <= 360;
  }).toBe(true);
  await page.setViewportSize({ width: 1440, height: 1100 });
  await diff.getByRole("button", { name: "Close diff", exact: true }).click();
  await card.getByRole("button", { name: /^Open diff:.*limited\.png/ }).click();
  await expect(viewer.getByTestId("gittree-image-pane-old")).toContainText("Exceeds the 8 MiB preview limit");
  await expect.poll(() => imagePixel(viewer.getByRole("img", { name: "New image", exact: true }))).toEqual([255, 165, 0, 255]);
  await viewer.screenshot({ path: join(fixture.output, "image-diff-side-limit.png") });
});

test("refresh recovers the same image after its first frame request loses the real transport", async ({ page }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "image-retry-ui");
  await writeFile(join(repository.path, "icon.png"), await raster("blue"));
  let dropped = false;
  await page.routeWebSocket("**", route => {
    const server = route.connectToServer();
    let closed = false;
    route.onMessage(message => {
      if (!dropped && typeof message === "string" && message.includes("images.frame")) {
        dropped = true; closed = true;
        void server.close({ code: 1001, reason: "Image fixture disconnect" });
        void route.close({ code: 1012, reason: "Image fixture disconnect" });
      } else if (!closed) server.send(message);
    });
    server.onMessage(message => { if (!closed) route.send(message); });
  });
  await openRealGitTree(page, fixture);
  const card = await selectUiRepository(page, repository);
  await card.getByRole("button", { name: /^Open diff:.*icon\.png/ }).click();
  await expect.poll(() => dropped).toBe(true);
  const diff = page.getByTestId("gittree-diff");
  const refresh = diff.getByRole("button", { name: "Refresh diff", exact: true });
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect.poll(() => imagePixel(diff.getByRole("img", { name: "New image", exact: true }))).toEqual([0, 0, 255, 255]);
});

test("GIF and WebP play once together, keep the shorter side on its last frame and replay", async ({ page }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "animation-diff-ui");
  let frameRequests = 0;
  page.on("websocket", socket => socket.on("framesent", ({ payload }) => {
    if (typeof payload === "string" && payload.includes("images.frame")) frameRequests++;
  }));
  for (const format of ["GIF", "WEBP"] as const) {
    await writeFile(join(repository.path, `clip.${format.toLowerCase()}`), await animation(format, 50));
  }
  await gitInFixture(fixture, repository.path, "add", ".");
  await gitInFixture(fixture, repository.path, "commit", "-qm", "short animations");
  for (const format of ["GIF", "WEBP"] as const) {
    await writeFile(join(repository.path, `clip.${format.toLowerCase()}`), await animation(format, 150, ["blue", "orange"]));
  }
  await openRealGitTree(page, fixture);
  const card = await selectUiRepository(page, repository);
  for (const extension of ["gif", "webp"]) {
    const initialRequests = frameRequests;
    await card.getByRole("button", { name: new RegExp(`^Open diff:.*clip\\.${extension}`) }).click();
    const diff = page.getByTestId("gittree-diff");
    const viewer = diff.getByTestId("gittree-image-diff");
    const before = viewer.getByRole("img", { name: "Old image", exact: true });
    const after = viewer.getByRole("img", { name: "New image", exact: true });
    await expect.poll(() => imagePixel(before)).toEqual([0, 0, 255, 255]);
    await expect.poll(() => imagePixel(after)).toEqual([0, 0, 255, 255]);
    await viewer.getByRole("button", { name: "Play", exact: true }).click();
    await expect.poll(() => imagePixel(before), { intervals: [50] }).toEqual([0, 128, 0, 255]);
    await expect.poll(() => imagePixel(after), { intervals: [50] }).toEqual([255, 165, 0, 255]);
    const replay = viewer.getByRole("button", { name: "Replay", exact: true });
    await expect(replay).toBeEnabled();
    expect(frameRequests - initialRequests).toBe(4);
    await expect.poll(() => imagePixel(before)).toEqual([0, 128, 0, 255]);
    await replay.click();
    await expect.poll(() => imagePixel(before), { intervals: [20] }).toEqual([0, 0, 255, 255]);
    await expect.poll(() => imagePixel(after), { intervals: [20] }).toEqual([0, 0, 255, 255]);
    await diff.getByRole("button", { name: "Close diff", exact: true }).click();
  }
});

test("Graph renders committed images independently of the working copy", async ({ page }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "history-image-diff-ui");
  const path = join(repository.path, "icon.png");
  await writeFile(path, await raster("blue"));
  await gitInFixture(fixture, repository.path, "add", ".");
  await gitInFixture(fixture, repository.path, "commit", "-qm", "root image");
  const root = (await gitInFixture(fixture, repository.path, "rev-parse", "HEAD")).trim();
  await writeFile(path, await raster("green", 64));
  await gitInFixture(fixture, repository.path, "add", ".");
  await gitInFixture(fixture, repository.path, "commit", "-qm", "modified image");
  const tip = (await gitInFixture(fixture, repository.path, "rev-parse", "HEAD")).trim();
  await gitInFixture(fixture, repository.path, "update-index", "--chmod=+x", "--", "icon.png");
  await gitInFixture(fixture, repository.path, "commit", "-qm", "mark image executable");
  const modeOnly = (await gitInFixture(fixture, repository.path, "rev-parse", "HEAD")).trim();
  await writeFile(path, await raster("orange"));
  const panel = await openRealGitTree(page, fixture);
  await selectUiRepository(page, repository);
  await panel.getByRole("button", { name: `Collapse or expand repository: ${repository.path}`, exact: true }).click();
  const toggle = panel.getByTestId("gittree-graph-toggle");
  if (await toggle.isVisible() && await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  const graph = panel.getByTestId(`gittree-history-${repository.id}`);
  await graph.getByTestId(`gittree-history-commit-${tip}`).click();
  const detail = graph;
  await detail.getByRole("button", { name: "Inspect history file: icon.png · Modified", exact: true }).click();
  const viewer = page.getByTestId("gittree-history-file").getByTestId("gittree-image-diff");
  await expect.poll(() => imagePixel(viewer.getByRole("img", { name: "Old image", exact: true }))).toEqual([0, 0, 255, 255]);
  await expect.poll(() => imagePixel(viewer.getByRole("img", { name: "New image", exact: true }))).toEqual([0, 128, 0, 255]);
  await page.getByTestId("gittree-history-file").getByRole("button", { name: "Close diff", exact: true }).click();
  await expect(graph.getByTestId(`gittree-history-commit-${tip}`)).toHaveAttribute("aria-expanded", "true");
  await graph.getByTestId(`gittree-history-commit-${root}`).click();
  await graph.getByTestId(`gittree-history-child-${root}`).getByRole("button", { name: "Inspect history file: icon.png · Added", exact: true }).click();
  await expect(viewer.getByRole("img", { name: "Old image", exact: true })).toHaveCount(0);
  await expect.poll(() => imagePixel(viewer.getByRole("img", { name: "New image", exact: true }))).toEqual([0, 0, 255, 255]);
  const comparison = page.getByTestId("gittree-history-file");
  await comparison.getByRole("button", { name: "Close diff", exact: true }).click();
  await graph.getByTestId(`gittree-history-commit-${modeOnly}`).click();
  await graph.getByTestId(`gittree-history-child-${modeOnly}`).getByRole("button", { name: "Inspect history file: icon.png · Modified", exact: true }).click();
  await expect(comparison).toContainText("100644 → 100755", { timeout: 3000 });
});
