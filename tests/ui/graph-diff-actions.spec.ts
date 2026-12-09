import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadFixture } from "./fixture.ts";
import { createUiRepository, gitInFixture, openRealGitTree, selectUiRepository } from "./host-helpers.ts";

// Only the chosen read/subscription fails. The host and Git operations still run normally.
async function rejectPluginRequests(page: Page, shouldReject: (method: string) => boolean) {
  await page.routeWebSocket("**", route => {
    const server = route.connectToServer();
    route.onMessage(frame => {
      if (typeof frame === "string" && frame.startsWith("{")) {
        const { type, message } = JSON.parse(frame);
        if (type === "session" && message?.pluginId === "paseo-gittree" && typeof message.requestId === "string"
          && typeof message.method === "string" && shouldReject(message.method)) {
          route.send(JSON.stringify({ type: "session", message: {
            type: "rpc_error", payload: { requestId: message.requestId, requestType: message.type, error: "GitTree UI fixture request failure" },
          } }));
          return;
        }
      }
      server.send(frame);
    });
  });
}

test("Graph keeps one refresh action alongside its error diagnostic", async ({ page }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "graph-refresh-ui");
  await gitInFixture(fixture, repository.path, "commit", "--allow-empty", "-qm", "Graph refresh fixture");
  let rejectHistory = false;
  await rejectPluginRequests(page, method => rejectHistory && method === "history.open");
  const panel = await openRealGitTree(page, fixture);
  const card = await selectUiRepository(page, repository);
  await card.getByRole("button", { name: `Collapse or expand repository: ${repository.path}`, exact: true }).click({ position: { x: 10, y: 12 } });
  const graphToggle = panel.getByTestId("gittree-graph-toggle");
  if (await graphToggle.getAttribute("aria-expanded") === "false") await graphToggle.click();
  const graph = panel.getByTestId(`gittree-history-${repository.id}`);
  const refresh = graph.getByRole("button", { name: "Refresh history", exact: true });
  await expect(graph.getByText("Graph refresh fixture", { exact: true })).toBeVisible();
  rejectHistory = true;
  await refresh.click();
  const diagnostic = graph.getByRole("button", { name: "View log", exact: true });
  await expect(diagnostic).toBeVisible();
  await expect(graph.getByRole("button", { name: /^(Refresh|Reload) history$/ })).toHaveCount(1);
  rejectHistory = false;
  await refresh.click();
  await expect(diagnostic).toHaveCount(0);
  await expect(graph.getByText("Graph refresh fixture", { exact: true })).toBeVisible();
});

test("Diff presents a plug for a disconnected Git operation", async ({ page }) => {
  const fixture = loadFixture();
  const repository = await createUiRepository(fixture, "diff-reconnect-ui");
  const file = join(repository.path, "content.txt");
  await writeFile(file, "DIFF_BASE\n");
  await gitInFixture(fixture, repository.path, "add", "content.txt");
  await gitInFixture(fixture, repository.path, "commit", "-qm", "Diff reconnect fixture");
  await writeFile(file, "DIFF_CHANGED\n");
  let rejectWatch = true;
  await rejectPluginRequests(page, method => rejectWatch && method === "jobs.watch");
  await openRealGitTree(page, fixture);
  const card = await selectUiRepository(page, repository);
  await card.getByRole("button", { name: /^Open diff:.*content\.txt/ }).click();
  const diff = page.getByTestId("gittree-diff");
  const refresh = diff.getByRole("button", { name: "Refresh diff", exact: true });
  await diff.getByRole("button", { name: "Stage hunk", exact: true }).click();
  const reconnect = diff.getByRole("button", { name: "Reconnect operation", exact: true });
  await expect(reconnect).toBeEnabled();
  await expect(refresh).toBeDisabled();
  // The host renders Lucide SVG without a stable icon name attribute.
  const plugPin = 'svg path[d="M15 8V2"]';
  await expect(reconnect.locator(plugPin)).toHaveCount(1);
  await expect(refresh.locator(plugPin)).toHaveCount(0);
  rejectWatch = false;
  await expect(reconnect).toHaveCount(0);
  await expect(refresh).toBeEnabled();
  expect(await gitInFixture(fixture, repository.path, "show", ":content.txt")).toBe("DIFF_CHANGED\n");
});
