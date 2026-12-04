import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertReviewedDiff, readDiff } from "../server/diff.ts";
import { runGit } from "../server/git-process.ts";
import { ImagePreviews, imagePreviews } from "../server/images.ts";
import { HistoryService } from "../server/history.ts";
import { animation, deltaAnimation, disposalTransition, hasVisiblePixels, pixel, raster, rgba } from "./helpers/images.ts";
import { IMAGE_MAX_BYTES } from "../shared/images.ts";
import { snapshotFile } from "../server/changes.ts";

const blue = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQMAAAAl21bKAAAAA1BMVEUAAP+KeNJXAAAACklEQVQI12NgAAAAAgAB4iG8MwAAAABJRU5ErkJggg==", "base64");

async function fixture(work: (path: string) => Promise<void>) {
  const path = await realpath(await mkdtemp(join(tmpdir(), "gittree-image-diff-")));
  try {
    await runGit(path, ["init", "-q", "--initial-branch=main", "--template="]);
    await runGit(path, ["config", "user.name", "Image Diff Fixture"]);
    await runGit(path, ["config", "user.email", "image@example.invalid"]);
    await runGit(path, ["config", "commit.gpgsign", "false"]);
    await work(path);
  } finally { await rm(path, { recursive: true, force: true }); }
}

test("opening an untracked PNG immediately provides its new image with no old side", () => fixture(async path => {
  await writeFile(join(path, "icon.png"), blue);
  const diff = await readDiff(path, "icon.png", "worktree");
  assert.equal(diff.kind, "image");
  assert.equal(diff.image?.old, null);
  assert.equal(diff.image?.new?.state, "ready");
  assert.equal(diff.image?.new?.width, 1);
  assert.equal(diff.image?.new?.height, 1);
}));

test("JPEG orientation is reflected in both preview dimensions and rendered pixels", () => fixture(async path => {
  const jpeg = await raster("blue", 32, 64, "JPEG");
  const orientation = Buffer.from("ffe1002245786966000049492a0008000000010012010300010000000600000000000000", "hex");
  await writeFile(join(path, "photo.jpg"), Buffer.concat([jpeg.subarray(0, 2), orientation, jpeg.subarray(2)]));
  const diff = await readDiff(path, "photo.jpg", "worktree");
  assert.equal(diff.image?.new?.state, "ready");
  assert.equal(diff.image?.new?.width, 64);
  assert.equal(diff.image?.new?.height, 32);
  const png = Buffer.from(await imagePreviews.frame(path, diff.image!.new!.id!, 0));
  assert.equal(png.readUInt32BE(16), 64);
  assert.equal(png.readUInt32BE(20), 32);
}));

test("image deletion and a pure rename show the existing version and file actions reject stale pixels", () => fixture(async path => {
  await writeFile(join(path, "before.png"), blue);
  await runGit(path, ["add", "."]);
  await runGit(path, ["commit", "-qm", "icon"]);
  await rm(join(path, "before.png"));
  const deleted = await readDiff(path, "before.png", "worktree");
  assert.equal(deleted.image?.new, null);
  assert.equal(deleted.image?.old?.state, "ready");
  await runGit(path, ["checkout", "--", "before.png"]);
  await runGit(path, ["mv", "before.png", "after.png"]);
  const renamed = await readDiff(path, "after.png", "index");
  assert.equal(renamed.originalPath, "before.png");
  assert.equal(renamed.image?.identical, true);
  const snapshot = await snapshotFile(path, "after.png", { originalPath: "before.png" });
  await assertReviewedDiff(snapshot, "index", renamed.fingerprint);
  await writeFile(join(path, "after.png"), await raster("red"));
  await assert.rejects(assertReviewedDiff(snapshot, "index", renamed.fingerprint), /changed|Refresh/);
}));

test("SVG keeps source hunks available and previews text with transparent background", () => fixture(async path => {
  const source = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32"><text x="4" y="16" fill="${color}">Hello</text></svg>\n`;
  await writeFile(join(path, "icon.svg"), source("blue"));
  await runGit(path, ["add", "."]);
  await runGit(path, ["commit", "-qm", "text SVG"]);
  await writeFile(join(path, "icon.svg"), source("green"));
  const diff = await readDiff(path, "icon.svg", "worktree");
  assert.equal(diff.kind, "text");
  assert.equal(diff.hunks.length, 1);
  assert.equal(diff.image?.new?.state, "ready");
  const rendered = await imagePreviews.frame(path, diff.image!.new!.id!, 0);
  assert.equal(await hasVisiblePixels(rendered), true);
  assert.deepEqual(await pixel(rendered), [0, 0, 0, 0]);
}));

test("concurrent reads of an image exactly at 8 MiB retain a usable preview", () => fixture(async path => {
  const bytes = Buffer.alloc(IMAGE_MAX_BYTES);
  blue.copy(bytes);
  const previews = new ImagePreviews();
  const source = { path: "limit.png", size: bytes.length, bytes, exists: true };
  const comparisons = await Promise.all(Array.from({ length: 9 }, () => previews.compare(path, { ...source, exists: false }, source)));
  assert.deepEqual(await pixel(await previews.frame(path, comparisons[0].new!.id!, 0)), [0, 0, 255, 255]);
  previews.close();
  await writeFile(join(path, "limit.png"), bytes);
  const diffs = await Promise.all(Array.from({ length: 9 }, () => readDiff(path, "limit.png", "worktree")));
  assert.equal(diffs.every(diff => diff.image?.new?.state === "ready"), true);
  const frame = await imagePreviews.frame(path, diffs[0].image!.new!.id!, 0);
  assert.deepEqual(await pixel(frame), [0, 0, 255, 255]);
}));

test("a pure rename to another image extension still shows a single decoded image", () => fixture(async path => {
  await writeFile(join(path, "before.png"), blue);
  await runGit(path, ["add", "."]);
  await runGit(path, ["commit", "-qm", "icon"]);
  await runGit(path, ["mv", "before.png", "after.jpg"]);
  const diff = await readDiff(path, "after.jpg", "index");
  assert.equal(diff.originalPath, "before.png");
  assert.equal(diff.image?.identical, true);
  assert.equal(diff.image?.new?.state, "ready");
  await writeFile(join(path, "before.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="blue"/></svg>');
  await runGit(path, ["add", "."]);
  await runGit(path, ["commit", "-qm", "SVG"]);
  await runGit(path, ["mv", "before.svg", "renamed.png"]);
  const svg = await readDiff(path, "renamed.png", "index");
  assert.equal(svg.image?.identical, true);
  assert.equal(svg.image?.new?.state, "ready");
}));

test("animation patches restore transparent regions and support replay without retaining all frames", () => fixture(async path => {
  for (const format of ["GIF", "WEBP"] as const) {
    const name = `delta.${format.toLowerCase()}`;
    await writeFile(join(path, name), await deltaAnimation(format));
    const diff = await readDiff(path, name, "worktree");
    assert.equal(diff.image?.new?.state, "ready");
    assert.deepEqual(diff.image?.new?.delays, [200, 200, 200]);
    for (const index of [0, 1, 2, 0, 2]) {
      const data = await rgba(await imagePreviews.frame(path, diff.image!.new!.id!, index));
      for (let x = 0; x < 32; x++) {
        const alpha = data[x * 4 + 3];
        assert.equal(alpha, x >= index * 8 && x < index * 8 + 8 ? 255 : 0, `${format} frame ${index}, pixel ${x}`);
      }
    }
  }
}));

test("closing previews prevents an in-flight comparison from repopulating the cache", () => fixture(async path => {
  const previews = new ImagePreviews();
  const source = { path: "icon.png", exists: true, size: blue.length, bytes: blue };
  const pending = previews.compare(path, { ...source, exists: false }, source);
  previews.close();
  await assert.rejects(pending, /closed/);
}));

test("GIF background disposal clears an opaque frame before a transparent frame", () => fixture(async path => {
  await writeFile(join(path, "transition.gif"), await disposalTransition());
  const diff = await readDiff(path, "transition.gif", "worktree");
  const id = diff.image!.new!.id!;
  assert.deepEqual(await pixel(await imagePreviews.frame(path, id, 0)), [0, 0, 255, 255]);
  assert.deepEqual(await pixel(await imagePreviews.frame(path, id, 1)), [0, 0, 0, 0]);
  assert.deepEqual(await pixel(await imagePreviews.frame(path, id, 2)), [0, 0, 0, 0]);
}));

test("preview limits, corrupt images and LFS pointers apply independently to each side", () => fixture(async path => {
  await writeFile(join(path, "icon.png"), Buffer.alloc(IMAGE_MAX_BYTES + 1));
  await runGit(path, ["add", "."]);
  await runGit(path, ["commit", "-qm", "large image"]);
  await writeFile(join(path, "icon.png"), blue);
  let diff = await readDiff(path, "icon.png", "worktree");
  assert.equal(diff.image?.old?.state, "large");
  assert.equal(diff.image?.new?.state, "ready");
  await writeFile(join(path, "icon.png"), "damaged PNG");
  diff = await readDiff(path, "icon.png", "worktree");
  assert.equal(diff.image?.new?.state, "invalid");
  await writeFile(join(path, "icon.png"), "version https://git-lfs.github.com/spec/v1\noid sha256:123\nsize 5000000\n");
  diff = await readDiff(path, "icon.png", "worktree");
  assert.equal(diff.image?.new?.state, "lfs");
  await writeFile(join(path, "icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="4001" height="4000"><rect width="10" height="10"/></svg>');
  diff = await readDiff(path, "icon.svg", "worktree");
  assert.equal(diff.image?.new?.state, "large");
  assert.equal(diff.kind, "text");
}));

test("GIF and WebP retain frame timing and expose changes beyond their identical first frames", () => fixture(async path => {
  for (const format of ["GIF", "WEBP"] as const) {
    const name = `animation.${format.toLowerCase()}`;
    await writeFile(join(path, name), await animation(format, 50));
    await runGit(path, ["add", "."]);
    await runGit(path, ["commit", "-qm", format]);
    await writeFile(join(path, name), await animation(format, 150, ["blue", "orange"]));
    const diff = await readDiff(path, name, "worktree");
    assert.equal(diff.image?.old?.state, "ready");
    assert.deepEqual(diff.image?.old?.delays, [500, 500]);
    assert.deepEqual(diff.image?.new?.delays, [1500, 1500]);
    assert.deepEqual(await pixel(await imagePreviews.frame(path, diff.image!.old!.id!, 0)), [0, 0, 255, 255]);
    assert.deepEqual(await pixel(await imagePreviews.frame(path, diff.image!.new!.id!, 1)), [255, 165, 0, 255]);
    await assert.rejects(imagePreviews.frame(path + "-other", diff.image!.new!.id!, 0));
    await assert.rejects(imagePreviews.frame(path, diff.image!.new!.id!, 2));
  }
}));

test("partial staging compares HEAD to index and index to working image while retaining reviewed pixels", () => fixture(async path => {
  await writeFile(join(path, "icon.png"), await raster("blue"));
  await runGit(path, ["add", "."]);
  await runGit(path, ["commit", "-qm", "blue"]);
  await writeFile(join(path, "icon.png"), await raster("green", 64));
  await runGit(path, ["add", "."]);
  await writeFile(join(path, "icon.png"), await raster("orange", 64));
  const staged = await readDiff(path, "icon.png", "index");
  const working = await readDiff(path, "icon.png", "worktree");
  assert.equal(staged.image?.new?.id, working.image?.old?.id);
  assert.equal(staged.image?.old?.width, 32);
  assert.equal(staged.image?.new?.width, 64);
  assert.deepEqual(await pixel(await imagePreviews.frame(path, staged.image!.old!.id!, 0)), [0, 0, 255, 255]);
  assert.deepEqual(await pixel(await imagePreviews.frame(path, working.image!.new!.id!, 0)), [255, 165, 0, 255]);
  await writeFile(join(path, "icon.png"), await raster("red"));
  assert.deepEqual(await pixel(await imagePreviews.frame(path, working.image!.new!.id!, 0)), [255, 165, 0, 255]);
}));

test("Graph previews a root image and compares the exact committed image versions", () => fixture(async path => {
  const service = new HistoryService();
  try {
    await writeFile(join(path, "icon.png"), await raster("blue"));
    await runGit(path, ["add", "."]);
    await runGit(path, ["commit", "-qm", "blue"]);
    const first = (await runGit(path, ["rev-parse", "HEAD"])).stdout.toString().trim();
    await writeFile(join(path, "icon.png"), await raster("green", 64));
    await runGit(path, ["add", "."]);
    await runGit(path, ["commit", "-qm", "green"]);
    await writeFile(join(path, "icon.png"), await raster("orange"));
    const page = await service.open(path);
    const root = await service.detail(path, page.snapshotId, first);
    const initial = await service.file(path, page.snapshotId, root.files[0].token);
    assert.equal(initial.image?.old, null);
    assert.equal(initial.image?.new?.state, "ready");
    const tip = await service.detail(path, page.snapshotId, page.head!);
    const file = await service.file(path, page.snapshotId, tip.files[0].token);
    assert.equal(file.kind, "image");
    assert.equal(file.image?.new?.width, 64);
    assert.deepEqual(await pixel(await imagePreviews.frame(path, file.image!.new!.id!, 0)), [0, 128, 0, 255]);
  } finally { service.close(); }
}));
