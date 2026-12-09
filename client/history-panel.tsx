import { useGitTreeTranslation } from "./i18n/index.ts";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { FlatList, Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pressable, Text, View, type FlatList as NativeFlatList } from "react-native";
import type { Repository } from "../shared/discovery.ts";
import { hasCommitFilter, historyCheckRpc, historyNextRpc, historyOpenRpc, type HistoryFilter, type HistoryPage } from "../shared/history.ts";
import { FeedbackButton, textButtonStyle } from "./button.tsx";
import { useDiagnostic, LogNotice } from "./diagnostics.tsx";
import type { HistoryDiffRequest } from "./diff-navigation.ts";
import { CommitChild, useCommitChanges, type Commit, type HistoryItem, type CommitRead } from "./history-changes.tsx";
import { HistoryFilterForm } from "./history-filter.tsx";
import { CommitRow } from "./history-graph.tsx";
import { useHistoryMenu } from "./history-menu.tsx";
import type { useHistorySession } from "./history-session.tsx";
import { appendGraphRows, createGraphState, type GraphState } from "./history-model.ts";
import { ScmCount, ScmIconButton } from "./scm-controls.tsx";
import { useTooltip, useTooltipDismiss } from "./tooltip.tsx";

type Props = { workspaceId: string; repository: Repository; colors: PluginTheme["colors"]; active: boolean; available?: boolean; touch?: boolean;
  recall: Map<string, HistoryRecall>; view: "tree" | "list"; compactFolders: boolean; sessionActions: ReturnType<typeof useHistorySession>; onOpenDiff(request: HistoryDiffRequest): void; onClose(): void };
type History = { page: HistoryPage; commits: Commit[]; graph: GraphState; details: Map<string, CommitRead> };
type ExpansionState = Pick<ReturnType<typeof useCommitChanges>, "expanded" | "selected">;
export type HistoryRecall = ExpansionState & { filter: HistoryFilter; pages: number; offset: number };
const refScope = (filter: HistoryFilter) => JSON.stringify([filter.mode, ...(filter.refs ?? [])]);
const empty: Commit[] = [];
const historyPageChanged = Symbol("historyPageChanged");

function applyPage(page: HistoryPage, previous?: History): History {
  let graph = previous?.graph ?? createGraphState(page.objectFormat);
  let added: Commit[];
  if (hasCommitFilter(page.filter)) added = page.rows.map(row => ({ row }));
  else {
    const plotted = appendGraphRows(graph, page.rows);
    graph = plotted.state;
    added = plotted.graphRows.map(tracks => ({ row: tracks, tracks }));
  }
  return { page, graph, details: previous?.details ?? new Map(), commits: previous ? [...previous.commits, ...added] : added };
}

export function HistoryPanel({ workspaceId, repository, colors, active, available = true, touch = false, view, compactFolders, recall, sessionActions, onOpenDiff, onClose }: Props) {
  const { t: translate } = useGitTreeTranslation();
  const scope = { workspaceId, repositoryId: repository.id };
  const open = useRpc(historyOpenRpc), next = useRpc(historyNextRpc), check = useRpc(historyCheckRpc);
  const resume = useRef(recall.get(repository.id));
  const [history, setHistory] = useState<History>();
  const [changed, setChanged] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | typeof historyPageChanged>("");
  const list = useRef<NativeFlatList<HistoryItem>>(null);
  const offset = useRef(0), restore = useRef<number | null>(null);
  const restoreShorterHistory = useRef(false);
  const contentHeight = useRef(0), viewportHeight = useRef(0);
  const bookmark = useRef<{ history: History; offset: number; expanded: ReturnType<typeof useCommitChanges>["expanded"]; selected?: string; invalidated?: boolean } | null>(null);
  const epoch = useRef(0), lock = useRef(false), initialized = useRef(false);
  const page = history?.page, commits = history?.commits ?? empty;
  const filter: HistoryFilter = page?.filter ?? resume.current?.filter ?? { mode: "all" };
  const edits = useCommitChanges(workspaceId, repository.id, page?.snapshotId, history?.details, commits, active && available, view, compactFolders, resume.current);
  const restoringChanges = edits.items.some(item => !item.child && item.expansion && !item.read?.detail && !item.read?.error);
  const current = useRef<HistoryRecall | undefined>(resume.current);
  const [refRefresh, requestRefRefresh] = useState(0);
  const refreshedRefs = useRef(0);
  const menu = useHistoryMenu({ workspaceId, repository, available, colors, sessionActions, onRefCreated: () => {
    if (bookmark.current) bookmark.current.invalidated = true;
    requestRefRefresh(version => version + 1);
  } });
  useLayoutEffect(() => {
    if (page) current.current = { expanded: edits.expanded, selected: edits.selected, filter: page.filter, pages: page.page + 1, offset: offset.current };
  }, [page, edits.expanded, edits.selected]);
  const tip = useTooltip(repository.path, true);
  const dismissTooltip = useTooltipDismiss();
  const height = touch ? 44 : 26;
  const text = { color: colors.foreground, fontSize: 12 }, muted = { color: colors.foregroundMuted, fontSize: 11 };
  const refresh = async (selection = filter, applying = false, previous?: HistoryRecall, afterRefWrite = false) => {
    if (!available) return;
    const request = ++epoch.current;
    lock.current = true; initialized.current = true; setBusy(true); setError("");
    try {
      const saved = bookmark.current;
      let value: History | undefined;
      const restoring = applying && hasCommitFilter(filter) && !hasCommitFilter(selection) && saved && refScope(saved.history.page.filter) === refScope(selection) ? saved : null;
      const destination = restoring?.offset ?? previous?.offset ?? 0;
      const pages = restoring ? restoring.history.page.page + 1 : previous?.pages ?? 1;
      if (restoring && !restoring.invalidated) {
        // The earlier graph includes every page the user loaded before searching.
        // Validate the snapshot before restoring its pagination and file tokens.
        try {
          const status = await check({ ...scope, snapshotId: restoring.history.page.snapshotId });
          value = { ...restoring.history, page: { ...restoring.history.page, historyChanged: restoring.history.page.historyChanged || status.historyChanged } };
        } catch { /* Rebuild expired pages from new tokens, retaining the user's view. */ }
      }
      if (!value) {
        value = applyPage(await open({ ...scope, filter: selection, pageSize: 50 }));
        const oldDetails = restoring?.history.details ?? (previous ? history?.details : undefined);
        for (const [key, read] of oldDetails ?? []) {
          const count = read.detail?.files.length ?? read.restoreFileCount;
          if (count) value.details.set(key, { loading: false, restoreFileCount: count });
        }
      }
      while (value.page.page + 1 < pages && value.page.cursor && request === epoch.current) {
        value = applyPage(await next({ ...scope, cursor: value.page.cursor }), value);
      }
      if (request !== epoch.current) return;
      if (restoring) edits.restoreExpansion(restoring.expanded, restoring.selected);
      if (applying && history && !hasCommitFilter(filter) && hasCommitFilter(selection)) bookmark.current = { history, offset: offset.current, expanded: edits.expanded, selected: edits.selected };
      if (!hasCommitFilter(selection)) bookmark.current = null;
      restoreShorterHistory.current = afterRefWrite && value.commits.length < commits.length;
      restore.current = destination; offset.current = destination;
      setHistory(value); setChanged(value.page.historyChanged); setFilterOpen(false);
    } catch (reason) { if (request === epoch.current) setError(String(reason instanceof Error ? reason.message : reason)); }
    finally { if (request === epoch.current) { lock.current = false; setBusy(false); } }
  };
  const loadMore = async () => {
    if (!history || !page?.cursor || lock.current || !available) return;
    const request = epoch.current;
    lock.current = true; setBusy(true); setError("");
    try {
      const result = await next({ ...scope, cursor: page.cursor });
      if (request !== epoch.current) return;
      if (result.snapshotId !== page.snapshotId || result.page !== page.page + 1) {
        setError(historyPageChanged);
        return;
      }
      setHistory(applyPage(result, history));
      if (result.historyChanged) setChanged(true);
    } catch (reason) { if (request === epoch.current) setError(String(reason instanceof Error ? reason.message : reason)); }
    finally { if (request === epoch.current) { lock.current = false; setBusy(false); } }
  };
  useEffect(() => {
    if (!available) { epoch.current++; initialized.current = false; lock.current = false; setBusy(false); return; }
    if (active && !initialized.current) { void refresh(filter, false, resume.current); resume.current = undefined; }
  }, [active, available]);
  useEffect(() => {
    if (active) return;
    setFilterOpen(false);
    menu.close();
  }, [active, menu.close]);
  useEffect(() => {
    if (!available || !active || refreshedRefs.current === refRefresh || !current.current) return;
    refreshedRefs.current = refRefresh;
    void refresh(filter, false, { ...current.current, offset: offset.current }, true);
  }, [active, available, refRefresh]);
  useEffect(() => {
    if (!active || !page || !available) return;
    let live = true;
    const request = epoch.current;
    const timer = setTimeout(() => {
      void check({ ...scope, snapshotId: page.snapshotId }).then(value => {
        if (live && request === epoch.current && value.historyChanged) setChanged(true);
      }, reason => { if (live && request === epoch.current) setError(String(reason instanceof Error ? reason.message : reason)); });
    }, 150);
    return () => { live = false; clearTimeout(timer); };
  }, [active, check, repository.id, repository.status?.referencesFingerprint ?? repository, page?.snapshotId, available]);
  useEffect(() => () => {
    epoch.current++;
    if (current.current) recall.set(repository.id, { ...current.current, offset: offset.current });
  }, [recall, repository.id]);
  useDiagnostic(error === historyPageChanged ? "historyPageChanged" : error, "history", repository.path, "error", error === historyPageChanged ? "historyPageChanged" : undefined);
  useDiagnostic(page?.warnings.join("\n"), "historyWarnings", repository.path, "warning");
  const scrollBack = (clamp = false) => {
    if (!active || restore.current === null || restoringChanges) return;
    if (!list.current) return;
    const max = Math.max(0, contentHeight.current - viewportHeight.current);
    const target = clamp && restoreShorterHistory.current ? Math.min(restore.current, max) : restore.current;
    list.current.scrollToOffset({ offset: target, animated: false });
    if (target === 0 || viewportHeight.current > 0 && target <= max) {
      offset.current = target;
      restore.current = null;
    }
  };
  useLayoutEffect(() => { if (active) { restore.current = offset.current; scrollBack(); } }, [active, page?.snapshotId]);
  useEffect(() => {
    if (!active || !page || restoringChanges) return;
    const frame = requestAnimationFrame(() => scrollBack());
    // A switch can shorten the current-branch results. Give the virtualized list a layout pass
    // before clamping an unreachable offset. Other snapshots can still grow back to the saved offset.
    const settle = restoreShorterHistory.current ? setTimeout(() => scrollBack(true), 150) : undefined;
    return () => { cancelAnimationFrame(frame); clearTimeout(settle); };
  }, [active, page?.snapshotId, restoringChanges]);
  const range = filter.mode === "all" ? translate("historyPanel.allBranchesAndTags") : filter.mode === "current" ? translate("historyPanel.currentBranch") : translate("quantities.references", { count: filter.refs?.length ?? 0 });
  const summary = [range, filter.author, filter.message, filter.sha, page?.shallow ? translate("historyPanel.shallowRepository") : null].filter(Boolean).join(" · ");
  return <View testID={`gittree-history-${repository.id}`} style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}>
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: touch ? 48 : 32, paddingHorizontal: 8, borderBottomWidth: 1, borderColor: colors.border }}>
      <Pressable ref={tip.anchor} focusable accessibilityLabel={repository.path} onHoverIn={tip.show} onHoverOut={tip.hide} onFocus={tip.show} onBlur={tip.hide} onLongPress={tip.show}
        style={{ flex: 1, minWidth: 0, flexDirection: "row", gap: 6, alignItems: "center" }}>
        <Icon name="GitGraph" size={16} color={colors.foregroundMuted} />
        <Text numberOfLines={1} style={{ ...text, flexShrink: 1, fontWeight: "600" }}>{repository.path.split("/").at(-1)} · {translate("historyPanel.graph")}</Text>
      </Pressable>
      <ScmCount colors={colors} count={commits.length} />
      <ScmIconButton colors={colors} touch={touch} icon="Filter" label={translate("historyPanel.filterHistoryReferences")} active={filterOpen || hasCommitFilter(filter) || filter.mode !== "all"} onPress={() => setFilterOpen(value => !value)} />
      <ScmIconButton colors={colors} touch={touch} icon="RefreshCw" label={translate("historyPanel.refreshHistory")} disabled={busy || !available} onPress={() => void refresh()} />
      <ScmIconButton colors={colors} touch={touch} icon="X" label={translate("historyPanel.closeHistory")} onPress={onClose} />
    </View>
    {filterOpen && <HistoryFilterForm applied={filter} refs={page?.refs ?? []} colors={colors} busy={busy || !available} touch={touch} onCancel={() => setFilterOpen(false)} onApply={value => void refresh(value, true)} />}
    <View style={{ minHeight: 23, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Text numberOfLines={1} style={{ ...muted, flexShrink: 1 }}>{summary}</Text>
      {error ? <><LogNotice iconOnly error={error} colors={colors} /><ScmIconButton colors={colors} touch={touch} icon="RefreshCw" label={translate("historyPanel.reloadHistory")} disabled={busy || !available} onPress={() => void refresh()} /></> :
        (changed || !!page && page.head !== repository.status?.head) && <Text accessibilityLiveRegion="polite" style={{ ...muted, flex: 1, color: colors.statusWarning }}>{translate("historyPanel.historyChangedThisGraphRetainsItsSnapshotRefresh")}</Text>}
    </View>
    <ScrollView horizontal style={{ flex: 1 }} onScroll={() => dismissTooltip?.()} scrollEventThrottle={32} contentContainerStyle={{ width: "100%", minWidth: Math.max(200, (history?.graph.maxLaneCount ?? 0) * 13 + 160), minHeight: "100%" }}>
      <FlatList ref={list} testID="gittree-history-rows" style={{ flex: 1, minWidth: 0 }} data={edits.items} keyExtractor={item => item.key} initialNumToRender={32}
        onScroll={event => { if (!active) return; dismissTooltip?.(); const y = event.nativeEvent.contentOffset.y; if (restore.current !== null && Math.abs(y - restore.current) < 2) restore.current = null; if (restore.current === null) offset.current = y; }}
        onScrollBeginDrag={() => { restore.current = null; }} onTouchStart={() => { restore.current = null; }} onContentSizeChange={(_, height) => { contentHeight.current = height; scrollBack(); }} onLayout={event => { viewportHeight.current = event.nativeEvent.layout.height; scrollBack(); }} scrollEventThrottle={16}
        renderItem={({ item }) => item.child ? <CommitChild item={item} changes={edits} scope={{ ...scope, repositoryPath: repository.path }} colors={colors} touch={touch} openFile={onOpenDiff} />
          : <CommitRow row={item.row} tracks={item.tracks} head={page?.head === item.row.oid} expanded={!!item.expansion} selected={edits.selected === item.row.oid} information={!!item.expansion?.info} colors={colors} height={height} touch={touch} toggle={() => edits.toggle(item.row.oid)} toggleInfo={() => edits.toggleInfo(item.row.oid)}
            openMenu={page ? position => menu.open(position, page.snapshotId, item.row, item.expansion?.parent ?? item.row.comparisonParent) : undefined} />}
        ListEmptyComponent={<Text style={{ ...muted, padding: 12 }}>{page ? hasCommitFilter(filter) ? translate("historyPanel.noMatchingCommits") : translate("historyPanel.noCommitsInTheSelectedReferences") : ""}</Text>}
        ListFooterComponent={<View style={{ padding: 8 }}>{page?.hasMore ? <FeedbackButton colors={colors} accessibilityRole="button" disabled={busy || !available} style={textButtonStyle(colors, touch)} onPress={() => void loadMore()}><Text style={text}>{translate("historyPanel.loadMoreCommits")}</Text></FeedbackButton> : commits.length ? <Text style={muted}>{translate("historyPanel.endOfSnapshot")}</Text> : null}</View>} />
    </ScrollView>
    {menu.overlays}
  </View>;
}
