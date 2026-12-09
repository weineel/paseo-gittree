import { GitValue } from "./git-value.tsx";
import { formatNumber, useGitTreeTranslation } from "./i18n/index.ts";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import { historyDetailRpc, type HistoryDetail, type HistoryFileEntry, type HistoryRow } from "../shared/history.ts";
import { changeStatus } from "./change-status.ts";
import { FeedbackButton, textButtonStyle } from "./button.tsx";
import { usePathMenu } from "./path-menu.tsx";
import { FileIcon } from "./file-icon.tsx";
import { useWorkspaceSession } from "./session-context.tsx";
import { buildPathTree, type PathNode } from "./path-tree.ts";
import { ThroughTracks, visibleGitText } from "./history-graph.tsx";
import type { HistoryGraphRow } from "./history-model.ts";
import type { HistoryDiffRequest } from "./diff-navigation.ts";

export type Commit = { row: HistoryRow; tracks?: HistoryGraphRow };
type Expansion = { parent?: string; info?: boolean; collapsed?: string[] };
export type CommitRead = { detail?: HistoryDetail; error?: string; loading: boolean; restoreFileCount?: number };
type Child = { kind: "info" | "parents" | "status" | "more" } | { kind: "path"; node: PathNode<HistoryFileEntry>; depth: number };
export type HistoryItem = Commit & { key: string; child?: Child; read?: CommitRead; expansion?: Expansion };

export function useCommitChanges(workspaceId: string, repositoryId: string, snapshotId: string | undefined, snapshotCache: Map<string, CommitRead> | undefined, commits: Commit[], active: boolean, view: "tree" | "list", compact: boolean, previous?: { expanded: Record<string, Expansion>; selected?: string }) {
  const read = useRpc(historyDetailRpc);
  const { session } = useWorkspaceSession();
  const [expanded, setExpanded] = useState<Record<string, Expansion>>(() => previous?.expanded ?? {});
  const [selected, setSelected] = useState(previous?.selected);
  const cache = useMemo(() => snapshotCache ?? new Map<string, CommitRead>(), [snapshotCache]);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [revision, update] = useReducer(n => n + 1, 0);
  const notify = () => { if (mounted.current) update(); };
  const key = (oid: string, parent?: string) => oid + "/" + (parent ?? "");
  const load = async (oid: string, parent?: string, cursor?: string) => {
    if (!snapshotId || !active) return;
    const id = key(oid, parent), previous = cache.get(id);
    if (previous?.loading) return;
    cache.set(id, { detail: previous?.detail, loading: true });
    notify();
    try {
      const input = { workspaceId, repositoryId, snapshotId, oid, parent };
      let result = await read({ ...input, filesCursor: cursor });
      const files = cursor ? [...(previous?.detail?.files ?? []), ...result.files] : result.files;
      // The new snapshot issues fresh file cursors. Restore only the pages the user had loaded.
      while (files.length < (previous?.restoreFileCount ?? 0) && result.filesCursor) {
        result = await read({ ...input, filesCursor: result.filesCursor });
        files.push(...result.files);
      }
      cache.set(id, { loading: false, detail: { ...result, files } });
      const warnings = result.warnings.filter(warning => !previous?.detail?.warnings.includes(warning));
      if (warnings.length) session.record({ source: { key: "commitWarnings" }, repository: repositoryId, title: { key: "commitWarnings" }, details: warnings, level: "warning" });
    } catch (reason) {
      const error = String(reason instanceof Error ? reason.message : reason);
      cache.set(id, { loading: false, detail: previous?.detail, error, restoreFileCount: previous?.restoreFileCount });
      session.record({ source: { key: "commitChanges" }, repository: repositoryId, title: { key: "commitChanges" }, details: [error], level: "error" });
    }
    notify();
  };
  useEffect(() => {
    if (!active || !snapshotId) return;
    let slots = 3 - [...cache.values()].filter(value => value.loading).length;
    for (const { row } of commits) {
      if (slots <= 0) break;
      const current = expanded[row.oid];
      if (!current) continue;
      const loaded = cache.get(key(row.oid, current.parent));
      if (!loaded?.detail && !loaded?.loading && !loaded?.error) { void load(row.oid, current.parent); slots--; }
    }
  }, [expanded, commits, cache, active, snapshotId, revision]);

  const items = useMemo(() => {
    const result: HistoryItem[] = [];
    for (const commit of commits) {
      const oid = commit.row.oid, expansion = expanded[oid];
      const data = expansion && cache.get(key(oid, expansion.parent));
      const base = { ...commit, expansion, read: data };
      result.push({ ...base, key: oid });
      if (!expansion) continue;
      const comparison = key(oid, data?.detail?.selectedParent ?? expansion.parent);
      const append = (child: Child, id: string) => result.push({ ...base, child, key: comparison + "/" + id });
      if (expansion.info && data?.detail) append({ kind: "info" }, "info");
      const detail = data?.detail;
      if (detail && detail.objectParents.length > 1) append({ kind: "parents" }, "parents");
      if (detail) {
        const visit = (node: PathNode<HistoryFileEntry>, depth: number) => {
          // Display paths with decoding errors can collide. Keep those rows bound to their file token.
          const id = node.kind === "directory" ? "d/" + node.path
            : node.entry.pathEncodingWarning ? "raw/" + node.entry.token : "f/" + node.path;
          append({ kind: "path", node, depth }, id);
          if (node.kind === "directory" && !expansion.collapsed?.includes(node.path)) node.children.forEach(child => visit(child, depth + 1));
        };
        buildPathTree(detail.files, view === "list", compact).forEach(node => visit(node, 0));
      }
      if (!detail || data?.error || detail.warnings.length || !detail.files.length) append({ kind: "status" }, "status");
      if (detail?.filesCursor) append({ kind: "more" }, "more");
    }
    return result;
  }, [commits, expanded, cache, view, compact, revision]);
  const change = (oid: string, transform: (state: Expansion) => Expansion) => setExpanded(all => ({ ...all, [oid]: transform(all[oid] ?? {}) }));
  return { items, selected, expanded, selectFile: setSelected,
    restoreExpansion(previous: typeof expanded, selection?: string) { setExpanded(previous); setSelected(selection); },
    toggle(oid: string) { setSelected(oid); setExpanded(all => { const next = { ...all }; if (next[oid]) delete next[oid]; else next[oid] = {}; return next; }); },
    toggleInfo(oid: string) { change(oid, state => ({ ...state, info: !state.info })); },
    parent(oid: string, parent: string) { change(oid, state => ({ ...state, parent, collapsed: [] })); },
    directory(oid: string, path: string) { change(oid, state => { const paths = state.collapsed ?? []; return { ...state, collapsed: paths.includes(path) ? paths.filter(p => p !== path) : [...paths, path] }; }); },
    more(item: HistoryItem) { void load(item.row.oid, item.expansion?.parent, item.read?.detail?.filesCursor ?? undefined); },
  };
}

function hasExactPath(node: PathNode<HistoryFileEntry>, length: number): boolean {
  if (node.kind === "directory") return node.children.every(child => hasExactPath(child, length));
  const { path, pathEncodingWarning, exactPathPrefixLength } = node.entry;
  // Older snapshots only identify the presence of a decoding warning.
  const limit = exactPathPrefixLength ?? (pathEncodingWarning ? path.indexOf("\uFFFD") : -1);
  return limit < 0 || length <= limit;
}

export function CommitChild({ item, changes, scope, colors, touch, openFile }: {
  item: HistoryItem; changes: ReturnType<typeof useCommitChanges>; scope: { workspaceId: string; repositoryId: string; repositoryPath: string };
  colors: PluginTheme["colors"]; touch: boolean; openFile(request: HistoryDiffRequest): void;
}) {
  const { t: translate, locale } = useGitTreeTranslation();
  const pathMenu = usePathMenu();
  const { child, row, read, expansion } = item;
  if (!child || !expansion) return null;
  const detail = read?.detail, text = { color: colors.foreground, fontSize: 13 }, muted = { color: colors.foregroundMuted, fontSize: 12 };
  const button = textButtonStyle(colors, touch);
  let body;
  if (child.kind === "path" && detail) {
    const { node, depth } = child;
    const directory = node.kind === "directory";
    const collapsed = expansion.collapsed?.includes(node.path);
    const entry = node.kind === "file" ? node.entry : null;
    const label = entry ? (translate("historyChanges.inspectHistoryFile")) : collapsed ? (translate("historyChanges.expandFolder")) : (translate("historyChanges.collapseFolder"));
    const status = entry && changeStatus(entry.status, colors, translate);
    const selected = entry ? changes.selected === item.key : undefined;
    const indent = depth * 12 + 5;
    body = <FeedbackButton colors={colors} accessibilityRole="button" accessibilityLabel={label + ": " + node.path + (status ? " · " + status.name : "")} aria-expanded={directory ? !collapsed : undefined}
      aria-pressed={selected} accessibilityState={Platform.OS !== "web" && entry ? { selected } : undefined}
      onPress={() => {
        if (!entry) return changes.directory(row.oid, node.path);
        changes.selectFile(item.key);
        openFile({ ...scope, group: "history", path: entry.path, snapshotId: detail.snapshotId, oid: row.oid, parent: detail.selectedParent, fileToken: entry.token });
      }}
      style={{ flexDirection: "row", alignItems: "center", minHeight: touch ? 44 : 24, paddingLeft: indent, gap: 5, paddingRight: 6 }}>
      {Array.from({ length: depth + 1 }, (_, i) => <View key={i} style={{ position: "absolute", top: 0, bottom: 0, left: i * 12, width: 1, backgroundColor: colors.border }} />)}
      {directory ? <Icon name={collapsed ? "ChevronRight" : "ChevronDown"} size={12} color={colors.foregroundMuted} /> : <View style={{ width: 12 }} />}
      {directory ? <Icon name={collapsed ? "Folder" : "FolderOpen"} size={15} color={colors.foregroundMuted} /> : <FileIcon path={node.path} />}
      <Text selectable={false} numberOfLines={1} style={{ ...text, flex: 1 }}>{visibleGitText(entry?.originalPath ? entry.originalPath + " → " + node.name : node.name)}</Text>
      {entry && status && <Text aria-hidden style={{ fontSize: 12, fontWeight: "600", color: status.color }}>{entry.status}</Text>}
    </FeedbackButton>;
  } else if (child.kind === "parents" && detail) {
    body = <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>{detail.objectParents.map((oid, i) => {
      const label = `${translate("historyChanges.comparedWithParent")} ${formatNumber(locale, i + 1)} ·`;
      const short = oid.slice(0, 8);
      return <FeedbackButton key={oid + i} colors={colors} accessibilityRole="button" accessibilityLabel={`${label} ${short}`} aria-pressed={detail.selectedParent === oid} style={button} onPress={() => changes.parent(row.oid, oid)}>
        <GitValue label={label} value={short} style={muted} />
      </FeedbackButton>;
    })}</View>;
  } else if (child.kind === "info" && detail) {
    const person = (value: typeof detail.author) => value ? visibleGitText(value.name + " <" + value.email + ">") : "—";
    const timestamp = detail.author && new Date(detail.author.timestamp * 1000);
    body = <View style={{ padding: 6, gap: 4 }}>
      <Text selectable style={text}>{visibleGitText((detail.body ?? detail.subject).replace(/\r?\n$/, ""))}</Text>
      <Text selectable style={muted}>{translate("historyChanges.author")}: {person(detail.author)}{timestamp && Number.isFinite(+timestamp) ? " · " + timestamp.toLocaleString(locale, { timeZone: "UTC", timeZoneName: "short" }) + " (" + detail.author!.timezone + ")" : ""}</Text>
      <Text selectable style={muted}>{translate("historyChanges.committer")}: {person(detail.committer)}</Text>
      <Text selectable style={{ ...muted, fontFamily: "monospace" }}>{row.oid}</Text>
      {!detail.selectedParent && <Text style={muted}>{detail.boundary ? translate("historyChanges.shallowBoundary") : translate("historyChanges.rootCommit")}</Text>}
      {detail.encodingWarning && <Text style={muted}>{translate("historyChanges.commitEncodingCouldNotBeDisplayedExactly")}</Text>}
    </View>;
  } else if (child.kind === "more") {
    body = <FeedbackButton colors={colors} accessibilityRole="button" style={button} disabled={read?.loading} onPress={() => changes.more(item)}><Text style={text}>{translate("historyChanges.loadMoreFiles")}</Text></FeedbackButton>;
  } else {
    const status = read?.error ? translate("historyChanges.loadChangesFailed")
      : !detail ? translate("historyChanges.loadingChanges")
      : detail.filesState === "tooLarge" ? translate("historyChanges.changedFilesTooLarge")
      : detail.filesState === "unavailable" ? translate("historyChanges.changedFilesUnavailable")
      : detail.warnings.length ? translate("historyChanges.changedFilesWarnings") : translate("historyChanges.noChangedFiles");
    body = <View style={{ padding: 4 }}><Text selectable style={muted}>{status}</Text>{read?.error && <FeedbackButton colors={colors} accessibilityRole="button" onPress={() => changes.more(item)}><Text style={text}>{translate("historyChanges.retry")}</Text></FeedbackButton>}</View>;
  }
  let menu;
  if (child.kind === "path") {
    const { node } = child;
    const exact = !node.path.includes("\uFFFD") || hasExactPath(node, node.path.length);
    menu = pathMenu(scope.repositoryPath, exact ? node.path : null);
  }
  return <View {...menu} testID={`gittree-history-child-${row.oid}`} style={{ flexDirection: "row" }}><ThroughTracks row={item.tracks} /><View style={{ flex: 1, minWidth: 0 }}>{body}</View></View>;
}
