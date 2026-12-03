import assert from "node:assert/strict";
import test from "node:test";
import { canResizeSections, fitSections, resizeSections } from "../client/layout-model.ts";

test("small windows retain every group header without overwriting desired heights", () => {
  const wanted = ["repositories", "changes", "graph", "logs"].map(id => ({ id, expanded: true, desired: 300 }));
  const small = fitSections(320, 28, 6, wanted);
  assert.equal(Math.round(small.reduce((sum, section) => sum + section.height, 0) + 18), 320);
  assert.ok(small.every(section => section.height >= 28));
  const restored = fitSections(1300, 28, 6, wanted);
  assert.equal(restored.find(section => section.id === "logs")!.height, 300);
  assert.equal(wanted[0].desired, 300);
});

test("only boundaries with movable content space advertise resizing", () => {
  assert.equal(canResizeSections([28, 28, 28], [true, true, true], 0, 28), false);
  assert.equal(canResizeSections([60, 28, 80], [true, false, true], 0, 28), true);
  assert.equal(canResizeSections([60, 28, 80], [true, false, true], 1, 28), false);
  assert.equal(canResizeSections([60, 28, 80], [true, false, true], 2, 28), false);
});
test("dragging transfers space to an expanded neighbour and keeps folded titles visible", () => {
  const initial = [180, 300, 28, 240];
  const result = resizeSections(initial, [true, true, false, true], 1, 80, 28);
  assert.deepEqual(result, [180, 380, 28, 160]);
  assert.equal(result.reduce((a, b) => a + b, 0), initial.reduce((a, b) => a + b, 0));
  assert.ok(resizeSections(initial, [true, true, false, true], 1, 10000, 28).every(height => height >= 28));
});
