import { test } from "@playwright/test";
import { loadFixture } from "./fixture.ts";
import { openRealGitTree } from "./host-helpers.ts";
import { measureWorkspacePerformance } from "./workspace-performance.ts";

test("warm local three-repository workspace with ten thousand directories meets feedback and save targets", async ({ page }) => {
  test.skip(process.env.GITTREE_PERFORMANCE !== "1", "Explicit local performance run, separate from functional acceptance");
  test.setTimeout(600_000);
  const fixture = loadFixture();
  await measureWorkspacePerformance(page, fixture, async () => { await openRealGitTree(page, fixture); });
});
