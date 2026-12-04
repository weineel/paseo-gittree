import { waitForLayout } from "./host-helpers.ts";
import { expect, test, type Locator } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { historyPageSchema, type HistoryPage } from "../../shared/history.ts";
import { loadFixture } from "./fixture.ts";
import { createHistoryUiFixture } from "./history-fixture.ts";
import { gitInFixture, openRealGitTree, selectUiRepository } from "./host-helpers.ts";

test("real per-repository history paginates retained snapshots and reads merge-parent blobs in English and Chinese", async ({ page }) => {
  const fixture = loadFixture();
  const data = await createHistoryUiFixture(fixture);
  const completed: string[] = [];
  const observed: HistoryPage[] = [];
  const observedKeys = new Set<string>();
  const checkRequests = new Map<string, string>();
  const checkTrace: Array<Record<string, unknown>> = [];
  const coverageTrace: Array<Record<string, unknown>> = [];
  const startTime = performance.now();
  let moved = "", initialSnapshot = "", languageRestored = true, fullyLoadedRefProbe = false;
  const step = async (name: string, work: () => Promise<void>) => { console.log(`History step: ${name}`); await test.step(name, work); completed.push(name); };
  const history = page.getByTestId(`gittree-history-${data.repository.id}`);
  const detail = history;
  const historicalFile = page.getByTestId("gittree-history-file");
  const row = (oid: string, area: Locator = history) => area.getByTestId(`gittree-history-commit-${oid}`);
  const initialState = await data.unchangedState();

  // Observe actual read RPC responses only, in memory. This does not issue RPCs,
  // replace the host, mutate application state, or persist raw host frames.
  page.on("websocket", socket => {
    const inspect = (payload: string | Buffer, direction: "sent" | "received") => {
    const visit = (value: unknown, depth: number) => {
      if (!value || depth > 12) return;
      const item = typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
      if (item?.type === "plugin.rpc.invoke.request" && item.method === "history.check" && direction === "sent") {
        const input = item.input as { repositoryId?: string } | undefined;
        if ([data.repository.id, data.twin.id, data.empty.id].includes(input?.repositoryId ?? "") && typeof item.requestId === "string") {
          checkRequests.set(item.requestId, input!.repositoryId!);
          checkTrace.push({ type: "request", repositoryId: input?.repositoryId, elapsedMs: Math.round(performance.now() - startTime) });
        }
      }
      if (item?.type === "plugin.rpc.invoke.response" && direction === "received") {
        const response = item.payload as { requestId?: string; output?: { historyChanged?: boolean } } | undefined;
        const repositoryId = checkRequests.get(response?.requestId ?? "");
        if (repositoryId) checkTrace.push({ type: "response", repositoryId, historyChanged: response?.output?.historyChanged, elapsedMs: Math.round(performance.now() - startTime) });
      }
      const parsed = direction === "received" ? historyPageSchema.safeParse(value) : null;
      if (parsed?.success && [data.repository.path, data.twin.path, data.empty.path].includes(parsed.data.repositoryPath)) {
        const key = `${parsed.data.snapshotId}:${parsed.data.page}:${parsed.data.historyChanged}`;
        if (!observedKeys.has(key)) { observedKeys.add(key); observed.push(parsed.data); }
        return;
      }
      if (typeof value === "string" && /^[\[{]/.test(value)) { try { visit(JSON.parse(value), depth + 1); } catch {} }
      else if (Array.isArray(value)) value.forEach(item => visit(item, depth + 1));
      else if (typeof value === "object") Object.values(value).forEach(item => visit(item, depth + 1));
    };
    try { visit(JSON.parse(typeof payload === "string" ? payload : payload.toString()), 0); } catch {}
    };
    socket.on("framesent", frame => inspect(frame.payload, "sent"));
    socket.on("framereceived", frame => inspect(frame.payload, "received"));
  });

  const openHistory = async (repository: { id: string; path: string }, zh = false) => {
    await page.getByTestId("gittree-panel").getByRole("button", { name: `${zh ? "折叠或展开仓库" : "Collapse or expand repository"}: ${repository.path}`, exact: true }).click({ position: { x: 10, y: 12 } });
    const toggle = page.getByTestId("gittree-graph-toggle");
    if (await toggle.isVisible() && await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    const area = page.getByTestId(`gittree-history-${repository.id}`);
    await expect(area).toBeVisible();
    await expect(area.getByRole("button", { name: zh ? "刷新历史" : "Refresh history", exact: true })).toBeEnabled();
    return area;
  };
  const historyWheel = async (area: Locator, delta: number) => {
    const bounds = await area.boundingBox();
    if (!bounds) throw new Error("The real history viewport is not visible.");
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + Math.min(220, bounds.height - 60));
    await page.mouse.wheel(0, delta);
  };
  const settledScreenshot = async (area: Locator, name: string) => {
    const bounds = await area.boundingBox();
    if (bounds) await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 18);
    await expect.poll(() => area.evaluate(element => {
      let opacity = 1;
      for (let node: Element | null = element; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
      return opacity;
    })).toBeGreaterThanOrEqual(0.999);
    await area.screenshot({ path: join(fixture.output, name), animations: "disabled" });
  };
  const observeForeground = async (area: Locator, phase: string) => {
    await area.scrollIntoViewIfNeeded();
    const value = await area.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const x = Math.max(1, Math.min(innerWidth - 1, bounds.x + bounds.width / 2));
      const y = Math.max(1, Math.min(innerHeight - 1, bounds.y + bounds.height / 2));
      const hit = document.elementFromPoint(x, y);
      return { ownsForeground: !!hit && element.contains(hit), hitTestId: hit?.closest("[data-testid]")?.getAttribute("data-testid") ?? null };
    });
    coverageTrace.push({ phase, ...value });
    return value;
  };
  const loadMore = async (expected: number) => {
    const more = history.getByRole("button", { name: "Load more commits", exact: true });
    await expect(async () => {
      if (!await more.isVisible()) await historyWheel(history, 2000);
      await expect(more).toBeVisible({ timeout: 600 });
    }).toPass({ timeout: 15_000, intervals: [200, 500] });
    await more.click();
    await expect(history.getByText(String(expected), { exact: true })).toBeVisible();
  };
  const selectFilter = async (mode: "All branches and tags" | "Current branch") => {
    await history.getByRole("button", { name: "Filter history references", exact: true }).click();
    await history.getByRole("button", { name: mode, exact: true }).click();
    await history.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(history.getByRole("button", { name: "Refresh history", exact: true })).toBeEnabled();
  };

  try {
    await step("opens a real graph with a bounded first page from a 125-commit multi-branch repository", async () => {
      expect(data.originalOids).toHaveLength(125);
      const panel = await openRealGitTree(page, fixture);
      for (const repository of [data.repository, data.twin, data.empty]) await selectUiRepository(page, repository);
      await openHistory(data.repository);
      await expect(history.getByText("50", { exact: true })).toBeVisible();
      await expect(row(data.merge)).toBeVisible();
      await expect(row(data.twinHead)).toHaveCount(0);
      await expect.poll(() => observed.filter(value => value.repositoryPath === data.repository.path && value.page === 0).length).toBe(1);
      const first = observed.find(value => value.repositoryPath === data.repository.path && value.page === 0)!;
      initialSnapshot = first.snapshotId;
      expect(first.rows).toHaveLength(50);
      expect(first.rows.find(value => value.oid === data.merge)?.parents).toEqual([data.firstParent, data.side]);
      const editor = panel.getByTestId("gittree-editor");
      await expect(editor.getByTestId(`gittree-history-${data.repository.id}`)).toBeVisible();
      await settledScreenshot(panel, "history-graph-first-page.png");
    });

    await step("merge parent selection and file pagination read committed blobs without changing the live index or file", async () => {
      await row(data.merge).click();
      await expect(row(data.merge)).toHaveAttribute("aria-expanded", "true");
      await detail.getByRole("button", { name: "Commit information", exact: true }).click();
      await expect(detail.getByText(data.merge, { exact: true })).toBeVisible();
      await detail.getByRole("button", { name: "Commit information", exact: true }).click();
      await expect(detail.getByRole("button", { name: `Compared with parent 1 · ${data.firstParent.slice(0, 8)}`, exact: true })).toHaveAttribute("aria-pressed", "true");
      await detail.getByRole("button", { name: "Collapse folder: bulk", exact: true }).click();
      await expect(detail.getByRole("button", { name: "Inspect history file: side.txt · Added", exact: true })).toHaveCount(0);
      await detail.getByRole("button", { name: "Load more files", exact: true }).click();
      await detail.getByRole("button", { name: "Inspect history file: side.txt · Added", exact: true }).click();
      await expect(historicalFile).toContainText("Read-only commit comparison");
      await expect(historicalFile).toContainText("HISTORY_SIDE_CONTENT");
      await expect(historicalFile).not.toContainText("LIVE_WORKTREE_NOT_HISTORICAL_BLOB");
      await expect(historicalFile.getByRole("button", { name: /Stage|Unstage|Discard|Save/ })).toHaveCount(0);
      expect(await data.unchangedState()).toEqual(initialState);
      await settledScreenshot(historicalFile, "history-readonly-parent-one.png");
      await historicalFile.getByRole("button", { name: "Close diff" }).click();
      await expect(row(data.merge)).toHaveAttribute("aria-expanded", "true");
      await detail.getByRole("button", { name: `Compared with parent 2 · ${data.side.slice(0, 8)}`, exact: true }).click();
      await expect(detail.getByRole("button", { name: "Inspect history file: main.txt · Added", exact: true })).toBeVisible();
      await expect(detail.getByRole("button", { name: "Inspect history file: side.txt · Added", exact: true })).toHaveCount(0);
      await row(data.firstParent).click();
      await expect(row(data.merge)).toHaveAttribute("aria-expanded", "true");
      await expect(detail.getByRole("button", { name: "Inspect history file: main.txt · Added", exact: true })).toHaveCount(2);
      await settledScreenshot(history, "history-inline-commits.png");
      await row(data.firstParent).click();
      await detail.getByRole("button", { name: "Inspect history file: main.txt · Added", exact: true }).click();
      await expect(historicalFile).toContainText("HISTORY_MAIN_CONTENT");
      expect(await data.unchangedState()).toEqual(initialState);
      await expect.poll(async () => (await observeForeground(historicalFile, "wide-parent-two-file")).ownsForeground).toBe(true);
      await page.setViewportSize({ width: 600, height: 900 });
      await expect.poll(async () => (await observeForeground(historicalFile, "narrow-parent-two-file")).ownsForeground).toBe(true);
      await page.setViewportSize({ width: 1440, height: 1100 });
      await expect.poll(async () => (await observeForeground(historicalFile, "wide-return-parent-two-file")).ownsForeground).toBe(true);
      await settledScreenshot(historicalFile, "history-readonly-parent-two.png");
      await historicalFile.getByRole("button", { name: "Close diff" }).click();
      await expect(detail.getByRole("button", { name: `Compared with parent 2 · ${data.side.slice(0, 8)}`, exact: true })).toHaveAttribute("aria-pressed", "true");
      await row(data.merge).click();
      await expect(row(data.merge)).toHaveAttribute("aria-expanded", "false");
    });

    await step("moving an unrelated ref retains all old pages and refresh explicitly obtains a new graph", async () => {
      const graphRows = history.getByTestId("gittree-history-rows");
      const beforeRows = await graphRows.boundingBox();
      const before = await data.git("status", "--porcelain=v2", "--branch");
      moved = (await data.git("commit-tree", "HEAD^{tree}", "-p", data.unmerged, "-m", "History moved reference after snapshot")).trim();
      await data.git("update-ref", "refs/heads/ui/history-unmerged", moved, data.unmerged);
      expect(await data.git("status", "--porcelain=v2", "--branch")).toBe(before);
      await expect(row(moved)).toHaveCount(0);
      // HEAD and porcelain status are unchanged. The active graph must notice
      // the real ref update even before the user requests another page.
      await expect(history.getByText("History changed. This graph retains its snapshot; refresh to see new history.", { exact: true })).toBeVisible({ timeout: 20_000 });
      expect(await graphRows.boundingBox()).toEqual(beforeRows);
      await loadMore(100);
      await expect(history.getByText("History changed. This graph retains its snapshot; refresh to see new history.", { exact: true })).toBeVisible();
      await loadMore(125);
      const oldPages = observed.filter(value => value.snapshotId === initialSnapshot);
      expect([...new Set(oldPages.map(value => value.page))]).toEqual([0, 1, 2]);
      expect(oldPages.some(value => value.historyChanged)).toBe(true);
      expect(oldPages.flatMap(value => value.rows.map(item => item.oid)).sort()).toEqual([...data.originalOids].sort());
      expect(oldPages.flatMap(value => value.rows).some(value => value.oid === moved)).toBe(false);

      // Returning from a text search must restore loaded pages and the reading position.
      const scrollTop = () => graphRows.evaluate(element => element.scrollTop);
      const beforeWheel = await scrollTop();
      await historyWheel(history, -400);
      await expect.poll(scrollTop).toBeCloseTo(Math.max(0, beforeWheel - 400), 0);
      const savedOffset = await scrollTop();
      expect(savedOffset).toBeGreaterThan(100);
      const filterButton = history.getByRole("button", { name: "Filter history references", exact: true });
      const form = history.getByTestId("gittree-history-filter");
      await filterButton.click();
      await form.getByRole("textbox", { name: "Commit message" }).fill("History root fixture");
      await form.getByRole("button", { name: "Apply", exact: true }).click();
      await expect(row(data.root)).toBeVisible();
      await expect(row(data.merge)).toHaveCount(0);
      await filterButton.click();
      await form.getByRole("textbox", { name: "Commit message" }).fill("");
      await form.getByRole("button", { name: "Apply", exact: true }).click();
      await expect(history.getByText("125", { exact: true })).toBeVisible();
      await expect.poll(scrollTop).toBeCloseTo(savedOffset, 0);
      await page.setViewportSize({ width: 600, height: 900 });
      await waitForLayout(page, false);
      if (await page.getByTestId("gittree-graph-toggle").getAttribute("aria-expanded") !== "true") await page.getByTestId("gittree-graph-toggle").click();
      await expect(history.getByText("125", { exact: true })).toBeVisible();
      await expect(history.getByText("All branches and tags", { exact: true })).toBeVisible();
      await settledScreenshot(history, "history-narrow-english.png");
      await history.getByRole("button", { name: "Close history", exact: true }).click();
      await expect(history).toBeHidden();
      await openHistory(data.repository);
      await expect(history.getByText("125", { exact: true })).toBeVisible();
      await expect(history.getByText("All branches and tags", { exact: true })).toBeVisible();
      await page.setViewportSize({ width: 1440, height: 1100 });
      await waitForLayout(page, true);
      await expect(history.getByText("125", { exact: true })).toBeVisible();
      await history.getByRole("button", { name: "Refresh history", exact: true }).click();
      await expect(history.getByText("50", { exact: true })).toBeVisible();
      await historyWheel(history, -20000);
      await expect(row(moved)).toBeVisible();
      await expect(history.getByText("History changed. This graph retains its snapshot; refresh to see new history.", { exact: true })).toHaveCount(0);
      const fresh = observed.filter(value => value.repositoryPath === data.repository.path && value.page === 0).at(-1)!;
      expect(fresh.snapshotId).not.toBe(initialSnapshot);
      expect(fresh.rows.some(value => value.oid === moved)).toBe(true);
    });

    await step("current and explicit reference filters show only commits reachable from the selected real refs", async () => {
      await selectFilter("Current branch");
      await historyWheel(history, -20000);
      await expect(row(data.merge)).toBeVisible();
      await expect(row(moved)).toHaveCount(0);
      await history.getByRole("button", { name: "Filter history references", exact: true }).click();
      await history.getByRole("button", { name: "Selected references", exact: true }).click();
      await page.getByRole("checkbox", { name: "refs/heads/ui/history-unmerged", exact: true }).click();
      await page.getByRole("button", { name: "Apply", exact: true }).click();
      await expect(history.getByText("3", { exact: true })).toBeVisible();
      await expect(row(moved)).toBeVisible();
      await expect(row(data.unmerged)).toBeVisible();
      await expect(row(data.root)).toBeVisible();
      await expect(row(data.merge)).toHaveCount(0);
      // Moving into the bottom graph group must retain the actual graph,
      // not silently open a fresh first page or reset its reference selection.
      await expect(history.getByText("1 references", { exact: true })).toBeVisible();
      await page.setViewportSize({ width: 600, height: 900 });
      await waitForLayout(page, false);
      await expect(history).toBeVisible();
      await expect(history.getByText("3", { exact: true })).toBeVisible();
      await expect(history.getByText("1 references", { exact: true })).toBeVisible();
      await history.getByRole("button", { name: "Close history", exact: true }).click();
      await expect(history).toBeHidden();
      await openHistory(data.repository);
      await expect(history.getByText("3", { exact: true })).toBeVisible();
      await expect(history.getByText("1 references", { exact: true })).toBeVisible();
      await page.setViewportSize({ width: 1440, height: 1100 });
      await waitForLayout(page, true);
      await expect(history).toBeVisible();
      await expect(history.getByText("3", { exact: true })).toBeVisible();
      await expect(history.getByText("1 references", { exact: true })).toBeVisible();
      await selectFilter("All branches and tags");
      await expect(history.getByText("50", { exact: true })).toBeVisible();
    });

    await step("independent repositories retain distinct graphs even for the same commit OID and an unborn repository", async () => {
      const twin = await openHistory(data.twin);
      await twin.getByLabel(data.twin.path, { exact: true }).hover();
      await expect(page.getByTestId("gittree-tooltip")).toHaveText(data.twin.path);
      await expect(row(data.twinHead, twin)).toBeVisible();
      await expect(row(data.merge, twin)).toBeVisible();
      await row(data.merge, twin).click();
      await twin.getByRole("button", { name: "Commit information" }).click();
      await expect(twin.getByText(data.merge, { exact: true })).toBeVisible();
      await row(data.merge, twin).click();
      const empty = await openHistory(data.empty);
      await expect(empty.getByText("No commits in the selected references.", { exact: true })).toBeVisible();
      await expect(empty.getByRole("alert")).toHaveCount(0);
      await expect(empty.getByRole("button", { name: /^Inspect commit:/ })).toHaveCount(0);
      await openHistory(data.repository);
      await historyWheel(history, -20000);
      await expect(row(data.merge)).toBeVisible();
      await expect(row(data.twinHead)).toHaveCount(0);
      await history.getByLabel(data.repository.path, { exact: true }).hover();
      await expect(page.getByTestId("gittree-tooltip")).toHaveText(data.repository.path);
    });

    await step("a fully loaded single-page graph detects another non-HEAD ref moving without pagination or refresh", async () => {
      const twin = await openHistory(data.twin);
      await twin.getByRole("button", { name: "Filter history references", exact: true }).click();
      await twin.getByRole("button", { name: "Selected references", exact: true }).click();
      await page.getByRole("checkbox", { name: "refs/heads/ui/twin-static", exact: true }).click();
      await page.getByRole("button", { name: "Apply", exact: true }).click();
      await expect(twin.getByText("1", { exact: true })).toBeVisible();
      await expect(row(data.root, twin)).toBeVisible();
      await expect(twin.getByRole("button", { name: "Load more commits", exact: true })).toHaveCount(0);
      const before = await gitInFixture(fixture, data.twin.path, "status", "--porcelain=v2", "--branch");
      const next = (await gitInFixture(fixture, data.twin.path, "commit-tree", "HEAD^{tree}", "-p", data.root, "-m", "History fully loaded ref move")).trim();
      await gitInFixture(fixture, data.twin.path, "update-ref", "refs/heads/ui/twin-observed", next, data.root);
      expect(await gitInFixture(fixture, data.twin.path, "status", "--porcelain=v2", "--branch")).toBe(before);
      await expect(twin.getByText("History changed. This graph retains its snapshot; refresh to see new history.", { exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(twin.getByText("1", { exact: true })).toBeVisible();
      await expect(row(next, twin)).toHaveCount(0);
      await twin.getByRole("button", { name: "Refresh history", exact: true }).click();
      await expect(twin.getByText("History changed. This graph retains its snapshot; refresh to see new history.", { exact: true })).toHaveCount(0);
      await expect(twin.getByText("1", { exact: true })).toBeVisible();
      const fresh = observed.filter(value => value.repositoryPath === data.twin.path).at(-1)!;
      expect(fresh.rows).toHaveLength(1);
      expect(fresh.refs.find(value => value.name === "refs/heads/ui/twin-observed")?.oid).toBe(next);
      fullyLoadedRefProbe = true;
      await openHistory(data.repository);
      await expect(history.getByText("50", { exact: true })).toBeVisible();
    });

    await step("Chinese labels and a narrow bottom group preserve graph and read-only details without claiming a physical phone", async () => {
      await history.getByRole("button", { name: "Close history", exact: true }).click();
      const panel = page.getByTestId("gittree-panel");
      await panel.getByRole("button", { name: "Source Control options", exact: true }).click();
      await page.getByRole("radio", { name: "简体中文", exact: true }).click();
      languageRestored = false;
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.setViewportSize({ width: 600, height: 900 });
      await waitForLayout(page, false);
      await openHistory(data.repository, true);
      await expect(history.getByRole("button", { name: "筛选历史引用", exact: true })).toBeVisible();
      await expect(history.getByRole("button", { name: "加载更多提交", exact: true })).toBeVisible();
      await historyWheel(history, -20000);
      await expect(row(data.merge)).toBeVisible();
      const bounds = await history.boundingBox();
      expect(bounds?.width ?? 1000).toBeLessThanOrEqual(600);
      expect(bounds?.height ?? 0).toBeGreaterThan(200);
      await settledScreenshot(history, "history-narrow-chinese.png");
      await row(data.merge).click();
      await detail.getByRole("button", { name: "提交信息", exact: true }).click();
      await expect(detail).toContainText("作者:");
      await expect(detail.getByRole("button", { name: `相对父提交 2 · ${data.side.slice(0, 8)}`, exact: true })).toBeVisible();
      await row(data.merge).click();
      await history.getByRole("button", { name: "关闭历史", exact: true }).click();
      await panel.getByRole("button", { name: "源代码管理选项", exact: true }).click();
      await page.getByRole("radio", { name: "English", exact: true }).click();
      await page.getByRole("button", { name: "保存", exact: true }).click();
      languageRestored = true;
      await page.setViewportSize({ width: 1440, height: 1100 });
      await waitForLayout(page, true);
      expect(await data.unchangedState()).toEqual(initialState);
    });
  } finally {
    const graphVisibleAtEnd = await history.isVisible().catch(() => false);
    const graphTargetAtEnd = await page.getByTestId("gittree-graph-toggle").textContent().catch(() => null);
    if (!languageRestored) {
      try {
        const options = page.getByRole("button", { name: "源代码管理选项", exact: true });
        for (let attempt = 0; attempt < 4 && !await options.isVisible(); attempt++) await page.keyboard.press("Escape");
        await options.click();
        await page.getByRole("radio", { name: "English", exact: true }).click();
        await page.getByRole("button", { name: "保存", exact: true }).click();
        languageRestored = true;
      } catch { /* The private host is still cleaned up by the harness. */ }
    }
    await writeFile(join(fixture.output, "history-ui-summary.json"), JSON.stringify({
      completed, hostVersion: fixture.daemonVersion, sourceFingerprint: fixture.sourceFingerprint, browser: page.context().browser()?.version(),
      repositories: { history: data.repository.path, sharedOidTwin: data.twin.path, unborn: data.empty.path },
      originalCommitCount: data.originalOids.length, mergeOid: data.merge, mergeParents: [data.firstParent, data.side], movedRefOid: moved,
      observedPages: observed.map(value => ({ repositoryPath: value.repositoryPath, snapshotId: value.snapshotId, page: value.page, rows: value.rows.length, historyChanged: value.historyChanged, filter: value.filter })),
      safeHistoryCheckTrace: checkTrace,
      safeForegroundTrace: coverageTrace,
      languageRestored, fullyLoadedRefProbe, coverage: "Real Paseo 0.18.2 Web host and Git objects. Desktop narrow viewport is not physical phone acceptance. No raw host frames or account data are saved.",
      diagnostics: { graphVisibleAtEnd, graphTargetAtEnd, alerts: await history.getByRole("alert").allTextContents().catch(() => []) },
    }, null, 2), { mode: 0o600 });
  }
});
