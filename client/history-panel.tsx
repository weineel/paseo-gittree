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
import { appendGraphRows, createGraphState, type GraphState } from "./history-model.ts";
import { ScmCount, ScmIconButton } from "./scm-controls.tsx";
import { useTooltip } from "./tooltip.tsx";

type Props = { workspaceId: string; repository: Repository; colors: PluginTheme["colors"]; language: "en" | "zh-CN"; active: boolean; available?: boolean; touch?: boolean;
  recall: Map<string, HistoryRecall>; view: "tree" | "list"; compactFolders: boolean; onOpenDiff(request: HistoryDiffRequest): void; onClose(): void };
type History = { page: HistoryPage; commits: Commit[]; graph: GraphState; details: Map<string, CommitRead> };
type ExpansionState = Pick<ReturnType<typeof useCommitChanges>, "expanded" | "selected">;
export type HistoryRecall = ExpansionState & { filter: HistoryFilter; pages: number; offset: number };
const refScope = (filter: HistoryFilter) => JSON.stringify([filter.mode, ...(filter.refs ?? [])]);
const empty: Commit[] = [];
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

export function HistoryPanel({ workspaceId, repository, colors, language, active, available = true, touch = false, view, compactFolders, recall, onOpenDiff, onClose }: Props) {
  const zh = language === "zh-CN", scope = { workspaceId, repositoryId: repository.id };
  const open = useRpc(historyOpenRpc), next = useRpc(historyNextRpc), check = useRpc(historyCheckRpc);
  const resume = useRef(recall.get(repository.id));
  const [history, setHistory] = useState<History>();
  const [changed, setChanged] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const list = useRef<NativeFlatList<HistoryItem>>(null);
  const offset = useRef(0), restore = useRef<number | null>(null);
  const contentHeight = useRef(0), viewportHeight = useRef(0);
  const bookmark = useRef<{ history: History; offset: number; expanded: ReturnType<typeof useCommitChanges>["expanded"]; selected?: string } | null>(null);
  const epoch = useRef(0), lock = useRef(false), initialized = useRef(false);
  const page = history?.page, commits = history?.commits ?? empty;
  const filter: HistoryFilter = page?.filter ?? resume.current?.filter ?? { mode: "all" };
  const edits = useCommitChanges(workspaceId, repository.id, page?.snapshotId, history?.details, commits, active && available, view, compactFolders, resume.current);
  const current = useRef<HistoryRecall | undefined>(resume.current);
  useLayoutEffect(() => {
    if (page) current.current = { expanded: edits.expanded, selected: edits.selected, filter: page.filter, pages: page.page + 1, offset: offset.current };
  }, [page, edits.expanded, edits.selected]);
  const tip = useTooltip(repository.path, true);
  const height = touch ? 44 : 26;
  const text = { color: colors.foreground, fontSize: 12 }, muted = { color: colors.foregroundMuted, fontSize: 11 };
  const refresh = async (selection = filter, applying = false, previous?: HistoryRecall) => {
    if (!available) return;
    const request = ++epoch.current;
    lock.current = true; initialized.current = true; setBusy(true); setError("");
    try {
      const saved = bookmark.current;
      let value: History | undefined;
      const restoring = applying && hasCommitFilter(filter) && !hasCommitFilter(selection) && saved && refScope(saved.history.page.filter) === refScope(selection) ? saved : null;
      const destination = restoring?.offset ?? previous?.offset ?? 0;
      const pages = restoring ? restoring.history.page.page + 1 : previous?.pages ?? 1;
      if (restoring) {
        // The earlier graph includes every page the user loaded before searching.
        // Validate the snapshot before restoring its pagination and file tokens.
        try {
          const status = await check({ ...scope, snapshotId: restoring.history.page.snapshotId });
          value = { ...restoring.history, page: { ...restoring.history.page, historyChanged: restoring.history.page.historyChanged || status.historyChanged } };
        } catch { /* Rebuild expired pages from new tokens, retaining the user's view. */ }
      }
      value ??= applyPage(await open({ ...scope, filter: selection, pageSize: 50 }));
      while (value.page.page + 1 < pages && value.page.cursor && request === epoch.current) {
        value = applyPage(await next({ ...scope, cursor: value.page.cursor }), value);
      }
      if (request !== epoch.current) return;
      if (restoring) edits.restoreExpansion(restoring.expanded, restoring.selected);
      if (applying && history && !hasCommitFilter(filter) && hasCommitFilter(selection)) bookmark.current = { history, offset: offset.current, expanded: edits.expanded, selected: edits.selected };
      if (!hasCommitFilter(selection)) bookmark.current = null;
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
      if (result.snapshotId !== page.snapshotId || result.page !== page.page + 1) throw new Error(zh ? "历史页已变化，请刷新。" : "History page changed; refresh the graph.");
      setHistory(applyPage(result, history));
      if (result.historyChanged) setChanged(true);
    } catch (reason) { if (request === epoch.current) setError(String(reason instanceof Error ? reason.message : reason)); }
    finally { if (request === epoch.current) { lock.current = false; setBusy(false); } }
  };
  useEffect(() => {
    if (!available) { epoch.current++; initialized.current = false; lock.current = false; setBusy(false); return; }
    if (active && !initialized.current) { void refresh(filter, false, resume.current); resume.current = undefined; }
    if (!active) setFilterOpen(false);
  }, [active, available]);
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
  useDiagnostic(error, "History", repository.path);
  useDiagnostic(page?.warnings.join("\n"), "History warnings", repository.path, "warning");
  const scrollBack = () => {
    if (!active || restore.current === null) return;
    const target = restore.current;
    list.current?.scrollToOffset({ offset: target, animated: false });
    if (target === 0 || viewportHeight.current > 0 && contentHeight.current - viewportHeight.current >= target) restore.current = null;
  };
  useLayoutEffect(() => { if (active) { restore.current = offset.current; scrollBack(); } }, [active, page?.snapshotId]);
  const range = filter.mode === "all" ? zh ? "所有分支与标签" : "All branches and tags" : filter.mode === "current" ? zh ? "当前分支" : "Current branch" : (filter.refs?.length ?? 0) + (zh ? " 个引用" : " references");
  const summary = [range, filter.author, filter.message, filter.sha, page?.shallow ? zh ? "浅仓库" : "Shallow repository" : null].filter(Boolean).join(" · ");
  return <View testID={`gittree-history-${repository.id}`} style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}>
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: touch ? 48 : 32, paddingHorizontal: 8, borderBottomWidth: 1, borderColor: colors.border }}>
      <Pressable ref={tip.anchor} focusable accessibilityLabel={repository.path} onHoverIn={tip.show} onHoverOut={tip.hide} onFocus={tip.show} onBlur={tip.hide} onLongPress={tip.show}
        style={{ flex: 1, minWidth: 0, flexDirection: "row", gap: 6, alignItems: "center" }}>
        <Icon name="GitGraph" size={16} color={colors.foregroundMuted} />
        <Text numberOfLines={1} style={{ ...text, flexShrink: 1, fontWeight: "600" }}>{repository.path.split("/").at(-1)} · {zh ? "提交图" : "Graph"}</Text>
      </Pressable>
      <ScmCount colors={colors} count={commits.length} />
      <ScmIconButton colors={colors} touch={touch} icon="Filter" label={zh ? "筛选历史引用" : "Filter history references"} active={filterOpen || hasCommitFilter(filter) || filter.mode !== "all"} onPress={() => setFilterOpen(value => !value)} />
      <ScmIconButton colors={colors} touch={touch} icon="RefreshCw" label={zh ? "刷新历史" : "Refresh history"} disabled={busy || !available} onPress={() => void refresh()} />
      <ScmIconButton colors={colors} touch={touch} icon="X" label={zh ? "关闭历史" : "Close history"} onPress={onClose} />
    </View>
    {filterOpen && <HistoryFilterForm applied={filter} refs={page?.refs ?? []} colors={colors} zh={zh} busy={busy || !available} touch={touch} onCancel={() => setFilterOpen(false)} onApply={value => void refresh(value, true)} />}
    <View style={{ minHeight: 23, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Text numberOfLines={1} style={{ ...muted, flexShrink: 1 }}>{summary}</Text>
      {error ? <><LogNotice iconOnly error={error} colors={colors} language={language} /><ScmIconButton colors={colors} touch={touch} icon="RefreshCw" label={zh ? "重新加载历史" : "Reload history"} disabled={busy || !available} onPress={() => void refresh()} /></> :
        (changed || !!page && page.head !== repository.status?.head) && <Text accessibilityLiveRegion="polite" style={{ ...muted, flex: 1, color: colors.statusWarning }}>{zh ? "历史已变化，当前仍显示原快照。刷新以查看新历史。" : "History changed. This graph retains its snapshot; refresh to see new history."}</Text>}
    </View>
    <ScrollView horizontal style={{ flex: 1 }} contentContainerStyle={{ width: "100%", minWidth: Math.max(200, (history?.graph.maxLaneCount ?? 0) * 13 + 160), minHeight: "100%" }}>
      <FlatList ref={list} testID="gittree-history-rows" style={{ flex: 1, minWidth: 0 }} data={edits.items} keyExtractor={item => item.key} initialNumToRender={32}
        onScroll={event => { if (!active) return; const y = event.nativeEvent.contentOffset.y; if (restore.current !== null && Math.abs(y - restore.current) < 2) restore.current = null; if (restore.current === null) offset.current = y; }}
        onScrollBeginDrag={() => { restore.current = null; }} onTouchStart={() => { restore.current = null; }} onContentSizeChange={(_, height) => { contentHeight.current = height; scrollBack(); }} onLayout={event => { viewportHeight.current = event.nativeEvent.layout.height; scrollBack(); }} scrollEventThrottle={16}
        renderItem={({ item }) => item.child ? <CommitChild item={item} changes={edits} scope={{ ...scope, repositoryPath: repository.path }} colors={colors} zh={zh} touch={touch} openFile={onOpenDiff} />
          : <CommitRow row={item.row} tracks={item.tracks} head={page?.head === item.row.oid} expanded={!!item.expansion} selected={edits.selected === item.row.oid} information={!!item.expansion?.info} colors={colors} height={height} touch={touch} zh={zh} toggle={() => edits.toggle(item.row.oid)} toggleInfo={() => edits.toggleInfo(item.row.oid)} />}
        ListEmptyComponent={<Text style={{ ...muted, padding: 12 }}>{page ? hasCommitFilter(filter) ? zh ? "没有匹配的提交。" : "No matching commits." : zh ? "所选引用没有提交。" : "No commits in the selected references." : ""}</Text>}
        ListFooterComponent={<View style={{ padding: 8 }}>{page?.hasMore ? <FeedbackButton colors={colors} accessibilityRole="button" disabled={busy || !available} style={textButtonStyle(colors, touch)} onPress={() => void loadMore()}><Text style={text}>{zh ? "加载更多提交" : "Load more commits"}</Text></FeedbackButton> : commits.length ? <Text style={muted}>{zh ? "已到快照末尾" : "End of snapshot"}</Text> : null}</View>} />
    </ScrollView>
  </View>;
}
