import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { FlatList, Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View, type FlatList as NativeFlatList } from "react-native";
import type { Repository } from "../shared/discovery.ts";
import { historyCheckRpc, historyDetailRpc, historyFileRpc, historyNextRpc, historyOpenRpc, type HistoryDetail, type HistoryFile, type HistoryFilter, type HistoryPage } from "../shared/history.ts";
import { appendGraphRows, createGraphState, type HistoryGraphRow } from "./history-model.ts";
import { ScmCount, ScmIconButton } from "./scm-controls.tsx";

type Colors = PluginTheme["colors"];
type Props = { workspaceId: string; repository: Repository; colors: Colors; language: "en" | "zh-CN"; active: boolean; available?: boolean; modal?: boolean; touch?: boolean; onClose(): void };
const visibleGitText = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, character => `\\x${character.charCodeAt(0).toString(16).padStart(2, "0")}`);
const displayDate = (timestamp: number) => { const date = new Date(timestamp * 1000); return Number.isFinite(date.getTime()) ? date.toISOString() : String(timestamp); };

export function HistoryPanel({ workspaceId, repository, colors, language, active, available = true, modal = false, touch = false, onClose }: Props) {
  const zh = language === "zh-CN";
  const open = useRpc(historyOpenRpc), next = useRpc(historyNextRpc), check = useRpc(historyCheckRpc);
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [rows, setRows] = useState<HistoryGraphRow[]>([]);
  const [filter, setFilter] = useState<HistoryFilter>({ mode: "all" });
  const [filterOpen, setFilterOpen] = useState(false);
  const [selectedRefs, setSelectedRefs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailOid, setDetailOid] = useState<string | null>(null);
  const [width, setWidth] = useState(500);
  const graph = useRef(createGraphState());
  const list = useRef<NativeFlatList<HistoryGraphRow>>(null), scrollOffset = useRef(0);
  const latest = useRef<HistoryPage | null>(null);
  const epoch = useRef(0), lock = useRef(false), initialized = useRef(false);
  const input = { workspaceId, repositoryId: repository.id };
  const text = { color: colors.foreground, fontSize: 12 };
  const muted = { color: colors.foregroundMuted, fontSize: 11 };
  const height = touch ? 44 : 32;
  const button = { minHeight: touch ? 44 : 28, paddingHorizontal: 10, paddingVertical: 5, justifyContent: "center" as const, borderWidth: 1, borderColor: colors.border, borderRadius: 4 };

  const refresh = async (selection: HistoryFilter = filter) => {
    if (!available) return;
    const request = ++epoch.current;
    lock.current = true; initialized.current = true; setBusy(true); setError(null);
    try {
      const result = await open({ ...input, filter: selection, pageSize: 50 });
      if (request !== epoch.current) return;
      const plotted = appendGraphRows(createGraphState(result.objectFormat), result.rows);
      graph.current = plotted.state; latest.current = result; scrollOffset.current = 0;
      list.current?.scrollToOffset({ offset: 0, animated: false });
      setPage(result); setRows(plotted.graphRows); setFilter(selection); setDetailOid(null);
    } catch (reason) { if (request === epoch.current) setError(String(reason instanceof Error ? reason.message : reason)); }
    finally { if (request === epoch.current) { lock.current = false; setBusy(false); } }
  };
  const loadMore = async () => {
    const current = latest.current;
    if (lock.current || !current?.cursor || !available) return;
    const request = epoch.current;
    lock.current = true; setBusy(true); setError(null);
    try {
      const result = await next({ ...input, cursor: current.cursor });
      if (request !== epoch.current) return;
      if (result.snapshotId !== current.snapshotId || result.page !== current.page + 1) throw new Error(zh ? "历史页已变化，请刷新。" : "History page changed; refresh the graph.");
      const plotted = appendGraphRows(graph.current, result.rows);
      const updated = { ...result, historyChanged: result.historyChanged || !!latest.current?.historyChanged };
      graph.current = plotted.state; latest.current = updated;
      setPage(updated); setRows(previous => [...previous, ...plotted.graphRows]);
    } catch (reason) { if (request === epoch.current) setError(String(reason instanceof Error ? reason.message : reason)); }
    finally { if (request === epoch.current) { lock.current = false; setBusy(false); } }
  };
  useEffect(() => {
    if (!available) { epoch.current++; initialized.current = false; lock.current = false; setBusy(false); return; }
    if (active && !initialized.current) void refresh();
  }, [active, available]);
  useEffect(() => { if (!active) { setDetailOid(null); setFilterOpen(false); } }, [active]);
  useEffect(() => {
    if (!active || !page || !available) return;
    let live = true;
    const request = epoch.current, snapshotId = page.snapshotId;
    const timer = setTimeout(() => {
      void check({ ...input, snapshotId }).then(value => {
        if (!live || request !== epoch.current || latest.current?.snapshotId !== snapshotId || !value.historyChanged) return;
        latest.current = { ...latest.current, historyChanged: true };
        setPage(previous => previous?.snapshotId === snapshotId ? { ...previous, historyChanged: true } : previous);
      }, reason => { if (live && request === epoch.current) setError(String(reason instanceof Error ? reason.message : reason)); });
    }, 150);
    return () => { live = false; clearTimeout(timer); };
  }, [active, check, repository, page?.snapshotId, available]);
  useEffect(() => () => { epoch.current++; }, []);
  const graphWidth = Math.max(50, ...rows.map(row => (Math.max(row.inputLanes.length, row.outputLanes.length, row.nodeLane + 1) + 1) * 18));
  const contentWidth = Math.max(width, graphWidth + 330);
  const changed = page?.historyChanged || !!page && page.head !== repository.status?.head;

  const content = <View testID={`gittree-history-${repository.id}`} onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}>
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: touch ? 48 : 36, paddingHorizontal: 10, borderBottomWidth: 1, borderColor: colors.border }}>
      <Icon name="GitGraph" size={16} color={colors.foregroundMuted} />
      <Text numberOfLines={1} style={{ ...text, fontWeight: "600", flex: 1, marginLeft: 7 }}>{repository.path.split("/").at(-1)} · {zh ? "提交图" : "Graph"}</Text>
      <ScmCount colors={colors} count={rows.length} />
      <ScmIconButton colors={colors} touch={touch} icon="Filter" label={zh ? "筛选历史引用" : "Filter history references"} onPress={() => setFilterOpen(true)} />
      <ScmIconButton colors={colors} touch={touch} icon="RefreshCw" label={zh ? "刷新历史" : "Refresh history"} disabled={busy || !available} onPress={() => void refresh()} />
      <ScmIconButton colors={colors} touch={touch} icon="X" label={zh ? "关闭历史" : "Close history"} onPress={onClose} />
    </View>
    <Text selectable numberOfLines={1} style={{ ...muted, paddingHorizontal: 10, paddingVertical: 5 }}>{repository.path}</Text>
    <Text style={{ ...muted, paddingHorizontal: 10, paddingBottom: 5 }}>{filter.mode === "all" ? zh ? "所有分支与标签" : "All branches and tags" : filter.mode === "current" ? zh ? "当前分支" : "Current branch" : `${filter.refs?.length ?? 0} ${zh ? "个引用" : "references"}`}{page?.shallow ? zh ? " · 浅仓库" : " · Shallow repository" : ""}</Text>
    {changed ? <Text accessibilityLiveRegion="polite" style={{ ...text, color: colors.statusWarning, padding: 8 }}>{zh ? "历史已变化，当前仍显示原快照。刷新以查看新历史。" : "History changed. This graph retains its snapshot; refresh to see new history."}</Text> : null}
    {error ? <View style={{ padding: 8, gap: 5 }}><Text selectable accessibilityRole="alert" style={{ ...text, color: colors.statusDanger }}>{error}</Text><Pressable accessibilityRole="button" style={button} disabled={busy || !available} onPress={() => void refresh()}><Text style={text}>{zh ? "重新加载历史" : "Reload history"}</Text></Pressable></View> : null}
    {page?.warnings.map((warning, index) => <Text key={index} selectable style={{ ...muted, paddingHorizontal: 8 }}>{warning}</Text>)}
    <ScrollView horizontal style={{ flex: 1 }} contentContainerStyle={{ width: contentWidth, minHeight: "100%" }}>
      <FlatList ref={list} style={{ flex: 1, width: contentWidth }} data={rows} keyExtractor={row => row.oid} initialNumToRender={30} getItemLayout={(_, index) => ({ length: height, offset: height * index, index })}
        onScroll={event => { scrollOffset.current = event.nativeEvent.contentOffset.y; }} scrollEventThrottle={16} onLayout={() => { list.current?.scrollToOffset({ offset: scrollOffset.current, animated: false }); }}
        renderItem={({ item }) => <Pressable testID={`gittree-history-commit-${item.oid}`} accessibilityRole="button" accessibilityLabel={`${zh ? "查看提交" : "Inspect commit"}: ${visibleGitText(item.subject)} · ${item.oid}`} onPress={() => setDetailOid(item.oid)} style={({ pressed }) => ({ height, flexDirection: "row", alignItems: "center", paddingRight: 10, backgroundColor: pressed || item.oid === detailOid ? colors.surface1 : colors.surface0 })}>
          <GraphCell row={item} colors={colors} width={graphWidth} height={height} />
          <Text numberOfLines={1} style={{ ...text, flex: 1 }}>{visibleGitText(item.subject) || (item.metadataState === "ready" ? zh ? "（无标题）" : "(no subject)" : zh ? "提交信息不可显示" : "Commit metadata unavailable")}</Text>
          {item.refs.slice(0, 3).map(ref => <Text numberOfLines={1} key={ref.name} style={{ ...muted, maxWidth: 120, marginLeft: 6, paddingHorizontal: 5, borderWidth: 1, borderColor: colors.border, borderRadius: 3 }}>{ref.name.replace(/^refs\/(heads|remotes|tags)\//, "")}</Text>)}
          <Text numberOfLines={1} style={{ ...muted, width: 100, paddingLeft: 12 }}>{visibleGitText(item.author?.name ?? "")}</Text><Text style={{ ...muted, width: 68, textAlign: "right", fontFamily: "monospace" }}>{item.oid.slice(0, 8)}</Text>
        </Pressable>}
        ListEmptyComponent={<Text style={{ ...muted, padding: 20 }}>{busy ? zh ? "正在读取历史…" : "Loading history…" : page ? zh ? "所选引用没有提交。" : "No commits in the selected references." : ""}</Text>}
        ListFooterComponent={<View style={{ padding: 10, gap: 8 }}>
          {busy && rows.length ? <Text accessibilityLiveRegion="polite" style={muted}>{zh ? "正在读取历史…" : "Loading history…"}</Text> : null}
          {page?.hasMore ? <Pressable accessibilityRole="button" disabled={busy || !available} style={button} onPress={() => void loadMore()}><Text style={text}>{zh ? "加载更多提交" : "Load more commits"}</Text></Pressable> : rows.length ? <Text style={muted}>{zh ? "已到快照末尾" : "End of snapshot"}</Text> : null}
        </View>} />
    </ScrollView>
  </View>;
  const dialogs = <>
    <Modal open={filterOpen} title={zh ? "历史引用" : "History references"} onOpenChange={setFilterOpen}><Modal.Content>
      <View style={{ gap: 8 }}>
        {(["all", "current"] as const).map(mode => <Pressable key={mode} accessibilityRole="button" style={button} onPress={() => { setFilterOpen(false); void refresh({ mode }); }}><Text style={text}>{mode === "all" ? zh ? "所有分支与标签" : "All branches and tags" : zh ? "当前分支" : "Current branch"}</Text></Pressable>)}
        {page?.refs.filter(ref => ref.kind !== "head").map(ref => <Pressable key={ref.name} accessibilityRole="checkbox" accessibilityLabel={ref.name} aria-checked={selectedRefs.includes(ref.name)} accessibilityState={{ checked: selectedRefs.includes(ref.name) }} onPress={() => setSelectedRefs(values => values.includes(ref.name) ? values.filter(value => value !== ref.name) : [...values, ref.name])} style={{ minHeight: touch ? 44 : 28, flexDirection: "row", alignItems: "center", gap: 7 }}><Icon name={selectedRefs.includes(ref.name) ? "SquareCheck" : "Square"} size={15} color={colors.foregroundMuted} /><Text style={text}>{ref.name}</Text></Pressable>)}
        <Pressable accessibilityRole="button" disabled={!selectedRefs.length} style={button} onPress={() => { setFilterOpen(false); void refresh({ mode: "refs", refs: selectedRefs }); }}><Text style={text}>{zh ? "显示所选引用" : "Show selected references"}</Text></Pressable>
      </View>
    </Modal.Content></Modal>
    {detailOid && page ? <CommitDetail input={input} snapshotId={page.snapshotId} oid={detailOid} colors={colors} language={language} touch={touch} onClose={() => setDetailOid(null)} /> : null}
  </>;
  // A newly presented compact graph sheet must not cover a detail/filter sheet
  // that was already open before a resize. Their data stays in these stable hooks.
  const graphSheetOpen = active && detailOid === null && !filterOpen;
  return <>{modal ? <Modal open={graphSheetOpen} title={zh ? "提交图" : "Source Control Graph"} onOpenChange={open => { if (!open && graphSheetOpen) onClose(); }}><Modal.Content scrollable={false} contentContainerStyle={{ padding: 0, gap: 0 }} style={{ flex: 1, minHeight: 0 }}>{content}</Modal.Content></Modal> : content}{dialogs}</>;
}

function GraphCell({ row, colors, width, height }: { row: HistoryGraphRow; colors: Colors; width: number; height: number }) {
  const palette = [colors.accent, colors.statusWarning, colors.statusDanger, colors.foregroundMuted, colors.statusSuccess];
  const x = (lane: number) => 14 + lane * 18;
  return <View accessible={false} pointerEvents="none" style={{ width, height }}>
    {row.edges.map((edge, index) => {
      const x1 = x(edge.fromLane), x2 = x(edge.toLane), y1 = edge.fromY * height, y2 = edge.toY * height;
      const length = Math.hypot(x2 - x1, y2 - y1);
      return <View key={index} style={{ position: "absolute", left: (x1 + x2) / 2 - length / 2, top: (y1 + y2) / 2 - 1, width: length, height: 2, backgroundColor: palette[edge.colorIndex % palette.length], transform: [{ rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }] }} />;
    })}
    <View style={{ position: "absolute", left: x(row.nodeLane) - 4, top: height / 2 - 4, width: 8, height: 8, borderRadius: row.termination === "boundary" ? 1 : 4, borderWidth: 2, borderColor: palette[row.colorIndex % palette.length], backgroundColor: row.termination === "boundary" ? colors.surface0 : palette[row.colorIndex % palette.length] }} />
  </View>;
}

function CommitDetail({ input, snapshotId, oid, colors, language, touch, onClose }: { input: { workspaceId: string; repositoryId: string }; snapshotId: string; oid: string; colors: Colors; language: "en" | "zh-CN"; touch: boolean; onClose(): void }) {
  const zh = language === "zh-CN";
  const read = useRpc(historyDetailRpc), readFile = useRpc(historyFileRpc);
  const [detail, setDetail] = useState<HistoryDetail | null>(null);
  const [file, setFile] = useState<HistoryFile | null>(null);
  const [parent, setParent] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const epoch = useRef(0), locked = useRef(false);
  const text = { color: colors.foreground, fontSize: 12 }, muted = { color: colors.foregroundMuted, fontSize: 11 };
  const button = { minHeight: touch ? 44 : 28, paddingHorizontal: 8, paddingVertical: 5, justifyContent: "center" as const, borderWidth: 1, borderColor: colors.border, borderRadius: 4 };
  useEffect(() => {
    const request = ++epoch.current;
    setBusy(true); setError(null); setFile(null);
    void read({ ...input, snapshotId, oid, ...(parent ? { parent } : {}) }).then(value => { if (epoch.current === request) setDetail(value); }, reason => { if (epoch.current === request) setError(String(reason instanceof Error ? reason.message : reason)); }).finally(() => { if (epoch.current === request) setBusy(false); });
    return () => { epoch.current++; };
  }, [read, input.workspaceId, input.repositoryId, snapshotId, oid, parent]);
  const files = async () => {
    if (locked.current || busy || !detail?.filesCursor) return;
    locked.current = true; setBusy(true); setError(null);
    const request = epoch.current;
    try {
      const value = await read({ ...input, snapshotId, oid, ...(parent ? { parent } : {}), filesCursor: detail.filesCursor });
      if (request === epoch.current) setDetail(previous => previous ? { ...value, files: [...previous.files, ...value.files.filter(entry => !previous.files.some(old => old.token === entry.token))] } : value);
    } catch (reason) { if (request === epoch.current) setError(String(reason instanceof Error ? reason.message : reason)); }
    finally { locked.current = false; if (request === epoch.current) setBusy(false); }
  };
  const showFile = async (fileToken: string) => {
    if (locked.current || busy) return;
    locked.current = true; setBusy(true); setError(null);
    const request = epoch.current;
    try { const value = await readFile({ ...input, snapshotId, fileToken }); if (request === epoch.current) setFile(value); }
    catch (reason) { if (request === epoch.current) setError(String(reason instanceof Error ? reason.message : reason)); }
    finally { locked.current = false; if (request === epoch.current) setBusy(false); }
  };
  return <Modal open title={zh ? "提交详情" : "Commit details"} onOpenChange={open => { if (!open) onClose(); }}><Modal.Content contentContainerStyle={{ padding: 16, gap: 12 }}>
    <View testID="gittree-history-detail" style={{ gap: 10 }}>
      <Text selectable style={{ ...text, fontFamily: "monospace" }}>{oid}</Text>
      {busy ? <Text accessibilityLiveRegion="polite" style={muted}>{zh ? "正在读取提交…" : "Reading commit…"}</Text> : null}
      {error ? <Text selectable accessibilityRole="alert" style={{ ...text, color: colors.statusDanger }}>{error}</Text> : null}
      {detail ? <>
        <Text selectable style={{ ...text, fontSize: 15, fontWeight: "600" }}>{visibleGitText(detail.subject)}</Text>
        <Text selectable style={muted}>{zh ? "作者" : "Author"}: {detail.author ? `${visibleGitText(detail.author.name)} <${visibleGitText(detail.author.email)}> · ${displayDate(detail.author.timestamp)} (${detail.author.timezone})` : zh ? "不可用" : "Unavailable"}</Text>
        <Text selectable style={muted}>{zh ? "提交者" : "Committer"}: {detail.committer ? `${visibleGitText(detail.committer.name)} <${visibleGitText(detail.committer.email)}>` : zh ? "不可用" : "Unavailable"}</Text>
        {detail.body ? <Text selectable style={text}>{visibleGitText(detail.body)}</Text> : null}
        {detail.encodingWarning ? <Text style={{ ...text, color: colors.statusWarning }}>{zh ? "提交编码无法完整显示。" : "The commit encoding could not be displayed exactly."}</Text> : null}
        {detail.warnings.map((warning, index) => <Text key={index} selectable style={muted}>{warning}</Text>)}
        {detail.objectParents.length ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{detail.objectParents.map((value, index) => <Pressable key={value} accessibilityRole="button" disabled={busy} aria-pressed={detail.selectedParent === value} style={{ ...button, borderColor: detail.selectedParent === value ? colors.accent : colors.border }} onPress={() => setParent(value)}><Text style={text}>{zh ? "相对父提交" : "Compared with parent"} {index + 1} · {value.slice(0, 8)}</Text></Pressable>)}</View> : <Text style={muted}>{detail.boundary ? zh ? "浅历史边界，父对象可能不可用" : "Shallow boundary; parent objects may be unavailable" : zh ? "根提交" : "Root commit"}</Text>}
        <Text style={{ ...text, fontWeight: "600" }}>{zh ? "文件更改" : "Changed files"}{detail.totalFiles === null ? "" : ` (${detail.totalFiles})`}</Text>
        {detail.filesState !== "ready" ? <Text style={muted}>{zh ? "无法完整列出此次提交的文件更改。" : "The changed files could not be enumerated completely."}</Text> : null}
        {detail.files.map(entry => <Pressable key={entry.token} accessibilityRole="button" accessibilityLabel={`${zh ? "查看历史文件" : "Inspect history file"}: ${entry.path}`} disabled={busy} onPress={() => void showFile(entry.token)} style={{ minHeight: touch ? 44 : 28, flexDirection: "row", alignItems: "center", gap: 8 }}><Icon name="FileText" size={15} color={colors.foregroundMuted} /><Text selectable style={{ ...text, flex: 1 }}>{entry.originalPath ? `${entry.originalPath} → ` : ""}{entry.path}</Text><Text style={muted}>{entry.status}</Text></Pressable>)}
        {detail.filesCursor ? <Pressable accessibilityRole="button" disabled={busy} style={button} onPress={() => void files()}><Text style={text}>{zh ? "加载更多文件" : "Load more files"}</Text></Pressable> : null}
      </> : null}
      {file ? <View testID="gittree-history-file" style={{ gap: 8, borderTopWidth: 1, borderColor: colors.border, paddingTop: 10 }}>
        <Text selectable style={{ ...text, fontWeight: "600" }}>{file.entry.path}</Text>
        <Text style={muted}>{zh ? "只读提交比较" : "Read-only commit comparison"} · {file.old.mode} → {file.new.mode} · {file.old.size ?? "?"} → {file.new.size ?? "?"} bytes</Text>
        {file.reason ? <Text selectable style={muted}>{file.reason}</Text> : null}
        {file.warnings.map((warning, index) => <Text key={index} selectable style={muted}>{warning}</Text>)}
        <ScrollView horizontal><Text selectable style={{ ...text, fontFamily: "monospace", fontSize: 12 }}>{visibleGitText(file.patch ?? (file.kind === "text" ? `${file.old.text ?? ""}\n→\n${file.new.text ?? ""}` : `${file.old.oid ?? "∅"}\n→\n${file.new.oid ?? "∅"}`))}</Text></ScrollView>
      </View> : null}
    </View>
  </Modal.Content></Modal>;
}
