import { waitForLayout } from "./host-helpers.ts";
import { expect, test } from "@playwright/test";
import { loadFixture, repositoryId } from "./fixture.ts";
import { openRealGitTree } from "./host-helpers.ts";

test("two clients accept the last graph preference change without writing stale local state back", async ({ browser, page }) => {
  const fixture = loadFixture();
  const panel = await openRealGitTree(page, fixture);
  await page.setViewportSize({ width: 600, height: 900 });
      await waitForLayout(page, false);
  const graph = panel.getByTestId("gittree-graph-toggle");
  await panel.getByTestId(`gittree-commit-message-${repositoryId(fixture.repositories.beta)}`).click();
  if (await graph.getAttribute("aria-expanded") !== "true") await graph.click();
  await expect(graph).toHaveAttribute("aria-busy", "false");
  const group = panel.getByTestId(`gittree-repository-${repositoryId(fixture.repositories.beta)}`).getByRole("button", { name: /folder: .+ · Changes$/ });
  await group.click({ position: { x: 3, y: 12 } });
  await group.click({ position: { x: 3, y: 12 } });
  await expect(group).toHaveAttribute("aria-pressed", "true");
  const observer = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  try {
    const otherPage = await observer.newPage();
    const other = await openRealGitTree(otherPage, fixture);
    await otherPage.setViewportSize({ width: 600, height: 900 });
    await waitForLayout(otherPage, false);
    await expect(other.getByTestId("gittree-changes").getByRole("button", { pressed: true })).toHaveCount(0);
    const otherGraph = other.getByTestId("gittree-graph-toggle");
    await expect(otherGraph).toContainText("beta");
    await expect(otherGraph).toHaveAttribute("aria-expanded", "true");
    await panel.getByTestId(`gittree-commit-message-${repositoryId(fixture.repositories.alpha)}`).click();
    await expect(graph).toHaveAttribute("aria-busy", "false");
    await expect(otherGraph).toContainText("alpha");
    await otherGraph.click();
    await expect(otherGraph).toHaveAttribute("aria-expanded", "false");
    await expect(otherGraph).toHaveAttribute("aria-busy", "false");
    await expect(graph).toHaveAttribute("aria-expanded", "false");
    await page.reload();
    await expect(graph).toContainText("alpha");
    await expect(graph).toHaveAttribute("aria-expanded", "false");
    await expect(panel.getByTestId(`gittree-repository-${repositoryId(fixture.repositories.alpha)}`)).toBeVisible();
  } finally { await observer.close(); }
});
