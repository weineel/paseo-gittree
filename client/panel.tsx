import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings, useSubscription, useWorkspace } from "@getpaseo/plugin/client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { preferences, workspacePreferencesSchema, type WorkspacePreferences } from "../shared/preferences.ts";
import { scanWatch, type ScanState, type Repository } from "../shared/discovery.ts";
import { chinese, english } from "./messages.ts";
import { applyChangesRpc, previewChangesRpc, type ChangePreview } from "../shared/changes.ts";
import { ChangeTree, type ChangeAction } from "./change-tree.tsx";
import { groupChanges, type ChangeGroup } from "./tree-model.ts";
import type { DiffRequest } from "./diff-panel.tsx";
import { useTrackedJob } from "./use-job.ts";
import { WorkflowControls } from "./workflow-controls.tsx";
import { ConflictEditor, type ConflictRequest } from "./conflict-editor.tsx";
import { ResolutionReviewPanel, type ResolutionRequest } from "./resolution-review.tsx";
import { JobInteraction } from "./job-interaction.tsx";
import { Icon, Modal as HostModal } from "@getpaseo/plugin/client/ui";
import { ScmCount, ScmIconButton } from "./scm-controls.tsx";
import { HistoryPanel } from "./history-panel.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { TitleInfo, TooltipHost, useTooltipDismiss } from "./tooltip.tsx";
import type { SourceScan } from "./diff-navigation.ts";

export function GitTreePanel(props: PluginWorkspacePanelProps & { onOpenDiff(request: DiffRequest): boolean; onSourceScan(scan: SourceScan): void }) {
  const workspace = useWorkspace(props.workspaceId, w => ({ directory: w.directory, name: w.name }));
  const settings = useSettings(preferences);
  const colors = props.theme.colors;
  useEffect(() => {
    if (settings.status !== "ready" || !workspace?.directory) props.onSourceScan({ available: false, repositories: [] });
  }, [settings.status, workspace?.directory]);
  if (!workspace?.directory) return <Text style={{ padding: 16, color: colors.foreground }}>{english.waiting}</Text>;
  if (settings.status !== "ready") return <View style={{ padding: 16 }}><Text accessibilityRole={settings.status === "loading" ? undefined : "alert"} style={{ color: colors.foreground }}>{settings.status === "loading" ? english.loading : `${english.settingsError}: ${String(settings.error)}`}</Text><Pressable accessibilityRole="button" onPress={() => void settings.reload()}><Text style={{ color: colors.foreground }}>{english.retry}</Text></Pressable></View>;
  const current = settings.values.workspaces[props.workspaceId] ?? workspacePreferencesSchema.parse({});
  return <TooltipHost colors={colors}><WorkspacePanel key={`${props.host.id}:${props.workspaceId}`} {...props} directory={workspace.directory} workspaceName={workspace.name} preferences={current} preferencesRevision={settings.revision} language={settings.values.language} saving={settings.saving} saveError={settings.saveError ? String(settings.saveError) : null}
    savePreferences={value => settings.save({ ...settings.values, workspaces: { ...settings.values.workspaces, [props.workspaceId]: value } }, settings.revision)}
    toggleLanguage={() => settings.save({ ...settings.values, language: settings.values.language === "en" ? "zh-CN" : "en" }, settings.revision)} /></TooltipHost>;
}

interface WorkspacePanelProps extends PluginWorkspacePanelProps {
  onOpenDiff(request: DiffRequest): boolean;
  onSourceScan(scan: SourceScan): void;
  directory: string; workspaceName: string; preferences: WorkspacePreferences; language: "en" | "zh-CN";
  preferencesRevision: string;
  saving: boolean; saveError: string | null;
  savePreferences(value: WorkspacePreferences): Promise<boolean>;
  toggleLanguage(): Promise<boolean>;
}

function WorkspacePanel({ workspaceId, directory, workspaceName, theme, layout, preferences: prefs, preferencesRevision, saving, saveError, savePreferences, language, toggleLanguage, onOpenDiff, onSourceScan }: WorkspacePanelProps) {
  const t = language === "zh-CN" ? chinese : english;
  const colors = theme.colors;
  const dismissTooltip = useTooltipDismiss();
  const [revision, setRevision] = useState(0);
  const [paneWidth, setPaneWidth] = useState<number | null>(null);
  const touch = layout.platform !== "web" || layout.compact;
  const wide = !layout.compact && paneWidth !== null && paneWidth >= 920;
  const [repositoryPicker, setRepositoryPicker] = useState(false);
  const [showFilter, setShowFilter] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [state, setState] = useState<ScanState | null>(null);
  const [scanRecovering, setScanRecovering] = useState(true);
  const scanFailures = useRef(0);
  const knownRepositories = useRef<Repository[]>([]);
  const [search, setSearch] = useState("");
  const [fileSearch, setFileSearch] = useState("");
  const [historyRepositoryId, setHistoryRepositoryId] = useState<string | null>(prefs.graphRepositoryId);
  const [graphExpanded, setGraphExpanded] = useState(prefs.graphExpanded);
  const [showGraph, setShowGraph] = useState(true);
  const [graphDirty, setGraphDirty] = useState(false);
  const [collapsed, setCollapsed] = useState(prefs.collapsed);
  const [collapseDirty, setCollapseDirty] = useState(false);
  const preferenceIntent = useRef(0);
  const preferenceSave = useRef("");
  const markGraphDirty = () => { preferenceIntent.current++; setGraphDirty(true); };
  const [openedHistories, setOpenedHistories] = useState<string[]>([]);
  const [conflictRequest, setConflictRequest] = useState<ConflictRequest | null>(null);
  const [resolutionRequest, setResolutionRequest] = useState<ResolutionRequest | null>(null);
  const [review, setReview] = useState<(ChangePreview & { repositoryId: string }) | null>(null);
  const [operationBusy, setOperationBusy] = useState(false);
  const [operationMessages, setOperationMessages] = useState<string[]>([]);
  const preview = useRpc(previewChangesRpc);
  const apply = useRpc(applyChangesRpc);
  const operationJob = useTrackedJob();
  const [exclusionsDraft, setExclusionsDraft] = useState(prefs.exclusions.join("\n"));
  const exclusionsKey = JSON.stringify(prefs.exclusions);
  const exclusions = useMemo(() => [...prefs.exclusions], [exclusionsKey]);
  const subscription = useSubscription(scanWatch, { workspaceId, exclusions, revision }, incoming => {
    if (incoming.phase === "watching") { knownRepositories.current = incoming.repositories; scanFailures.current = 0; setScanRecovering(false); }
    else {
      const merged = new Map(knownRepositories.current.map(repository => [repository.id, repository]));
      for (const repository of incoming.repositories) merged.set(repository.id, repository.status ? repository : merged.get(repository.id) ?? repository);
      knownRepositories.current = [...merged.values()];
    }
    setState({ ...incoming, repositories: knownRepositories.current });
  });
  useEffect(() => {
    if (subscription.status === "live") return;
    setScanRecovering(true);
    setState(previous => previous ? { ...previous, phase: "scanning", complete: false } : previous);
    if (subscription.status !== "error" && subscription.status !== "closed") return;
    // SDK 0.18.2 leaves terminal subscriptions closed. Restart only this read;
    // no Git write or initial operation request is replayed on reconnection.
    const delay = Math.min(15_000, 1_000 * 2 ** Math.min(scanFailures.current++, 4));
    const timer = setTimeout(() => setRevision(value => value + 1), delay);
    return () => clearTimeout(timer);
  }, [subscription]);
  const scanAvailable = subscription.status === "live" && !scanRecovering;
  useEffect(() => { onSourceScan({ available: scanAvailable, repositories: (state?.repositories ?? []).map(({ id, path }) => ({ id, path })) }); }, [scanAvailable, state]);
  const selected = prefs.selectionInitialized ? prefs.selectedRepositories : state?.repositories.map(repo => repo.id) ?? [];
  useEffect(() => {
    if (state?.phase !== "watching") return;
    const eligible = state.repositories.filter(repository => selected.includes(repository.id));
    const desired = graphDirty ? historyRepositoryId : prefs.graphRepositoryId;
    if (desired && !state.complete && !eligible.some(repository => repository.id === desired)) return;
    if (!eligible.some(repository => repository.id === desired)) setHistoryRepositoryId(eligible[0]?.id ?? null);
  }, [state, historyRepositoryId, graphDirty, prefs.graphRepositoryId, JSON.stringify(selected)]);
  useEffect(() => {
    if (!graphDirty) { setHistoryRepositoryId(prefs.graphRepositoryId); setGraphExpanded(prefs.graphExpanded); }
  }, [prefs.graphRepositoryId, prefs.graphExpanded, graphDirty]);
  useEffect(() => {
    if (!collapseDirty) setCollapsed(prefs.collapsed);
  }, [JSON.stringify(prefs.collapsed), collapseDirty]);
  useEffect(() => {
    if (historyRepositoryId) setOpenedHistories(values => values.includes(historyRepositoryId) ? values : [...values.slice(-19), historyRepositoryId]);
  }, [historyRepositoryId]);
  useEffect(() => {
    if (!scanAvailable) { preferenceSave.current = ""; return; }
    if ((!graphDirty && !collapseDirty) || saving) return;
    const next = { ...prefs, ...(graphDirty ? { graphRepositoryId: historyRepositoryId, graphExpanded } : {}), ...(collapseDirty ? { collapsed } : {}) };
    if (JSON.stringify(next) === JSON.stringify(prefs)) { setGraphDirty(false); setCollapseDirty(false); return; }
    const intent = preferenceIntent.current;
    const attempt = `${intent}:${preferencesRevision}`;
    if (preferenceSave.current === attempt) return;
    preferenceSave.current = attempt;
    void savePreferences(next).then(saved => {
      if (saved && preferenceIntent.current === intent) { setGraphDirty(false); setCollapseDirty(false); }
    });
  }, [saving, scanAvailable, historyRepositoryId, graphExpanded, graphDirty, collapsed, collapseDirty, preferencesRevision, prefs.graphRepositoryId, prefs.graphExpanded]);
  useEffect(() => {
    if (state?.phase === "watching" && !prefs.selectionInitialized && !saving) {
      void savePreferences({ ...prefs, selectionInitialized: true, selectedRepositories: state.repositories.map(repo => repo.id) });
    }
  }, [state?.phase, prefs.selectionInitialized, saving]);
  const repositories = state?.repositories.filter(repo => repo.path.toLocaleLowerCase().includes(search.toLocaleLowerCase()) || repo.status?.branch?.toLocaleLowerCase().includes(search.toLocaleLowerCase())) ?? [];
  const button = { paddingHorizontal: 12, paddingVertical: 10, minHeight: 44, borderWidth: 1, borderColor: colors.border, borderRadius: 6 };
  const text = { color: colors.foreground };
  const muted = { color: colors.foregroundMuted };
  const toggle = (repository: Repository) => {
    const next = selected.includes(repository.id) ? selected.filter(id => id !== repository.id) : [...selected, repository.id];
    void savePreferences({ ...prefs, selectionInitialized: true, selectedRepositories: next });
  };
  const toggleCollapse = (id: string) => {
    setCollapsed(values => values.includes(id) ? values.filter(value => value !== id) : [...values, id]);
    preferenceIntent.current++;
    setCollapseDirty(true);
  };
  const applyPlan = async (plan: ChangePreview & { repositoryId: string }) => {
    if (!scanAvailable) return;
    setOperationBusy(true);
    try {
      const completed = await operationJob.run(() => apply({ workspaceId, repositoryId: plan.repositoryId, previewId: plan.previewId }));
      const result = completed.result;
      if (result?.type !== "changes") throw new Error(completed.error ?? "Git operation ended without a file result. Refresh to inspect the actual state.");
      setOperationMessages([...result.results.map(item => `${item.ok ? "✓" : "✗"} ${item.path}${item.error ? `: ${item.error}` : ""}`), ...(result.statusError ? [result.statusError] : []), ...(completed.error ? [completed.error] : [])]);
      setReview(null);
    } catch (reason) { setOperationMessages([String(reason instanceof Error ? reason.message : reason)]); setReview(null); }
    finally { setOperationBusy(false); }
  };
  const handleAction = async (repository: Pick<Repository, "id">, group: ChangeGroup, action: ChangeAction, paths: string[], scope?: { directory: string }, expectedDiff?: { path: string; fingerprint: string }) => {
    if (operationBusy || !scanAvailable) return;
    if (group === "conflict") { setResolutionRequest({ workspaceId, repositoryId: repository.id, paths, directoryScope: scope?.directory }); return; }
    setOperationBusy(true); setOperationMessages([]);
    try {
      const plan = { ...await preview({ workspaceId, repositoryId: repository.id, group: group === "index" ? "index" : "worktree", action, paths, directoryScope: scope?.directory, expectedDiff }), repositoryId: repository.id };
      if (action === "discard") setReview(plan);
      else await applyPlan(plan);
    } catch (reason) { setOperationMessages([String(reason instanceof Error ? reason.message : reason)]); }
    finally { setOperationBusy(false); }
  };
  const rowHeight = touch ? 44 : 28;
  const nameOf = (repository: Repository) => repository.path.split("/").filter(Boolean).at(-1) ?? repository.path;
  const refresh = () => { setState(previous => previous ? { ...previous, phase: "scanning", complete: false } : null); setRevision(n => n + 1); };
  const showDiff = (request: DiffRequest) => { if (!onOpenDiff(request)) setOperationMessages([language === "zh-CN" ? "差异视图中有操作正在运行，请等待完成后切换文件。" : "An operation is running in the diff view. Wait for it to finish before changing files."]); };
  const openHistory = (id: string) => { setHistoryRepositoryId(id); setShowGraph(true); markGraphDirty(); };
  const histories = (state?.repositories ?? []).filter(repository => openedHistories.includes(repository.id));
  const historyViews = histories.map(repository => <View key={repository.id} style={{ flex: 1, minHeight: 0, display: historyRepositoryId === repository.id && (wide ? showGraph : graphExpanded) ? "flex" : "none" }}><HistoryPanel workspaceId={workspaceId} repository={repository} colors={colors} language={language} touch={touch} available={scanAvailable} modal={false} active={historyRepositoryId === repository.id} onClose={() => { if (wide) setShowGraph(false); else { setGraphExpanded(false); markGraphDirty(); } }} /></View>);
  return <View testID="gittree-panel" onLayout={event => setPaneWidth(event.nativeEvent.layout.width)} style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}>
    <View style={{ flex: 1, minHeight: 0, flexDirection: wide ? "row" : "column" }}>
    <View testID="gittree-source-control" style={{ width: wide ? 380 : undefined, flex: wide ? undefined : 1, minHeight: 0, borderRightWidth: wide ? 1 : 0, borderColor: colors.border }}>
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: touch ? 48 : 36, paddingHorizontal: 10, borderBottomWidth: 1, borderColor: colors.border }}>
      <Text style={{ ...text, fontSize: 11, fontWeight: "600", letterSpacing: 0.7, flex: 1 }}>{language === "zh-CN" ? "源代码管理" : "SOURCE CONTROL"}</Text>
      <ScmIconButton colors={colors} touch={touch} icon="ListTree" label={t.tree} active={prefs.view === "tree"} disabled={saving} onPress={() => void savePreferences({ ...prefs, view: "tree" })} />
      <ScmIconButton colors={colors} touch={touch} icon="List" label={t.list} active={prefs.view === "list"} disabled={saving} onPress={() => void savePreferences({ ...prefs, view: "list" })} />
      <ScmIconButton colors={colors} touch={touch} icon="Search" label={language === "zh-CN" ? "筛选变更" : "Filter changes"} active={showFilter || !!fileSearch} onPress={() => setShowFilter(value => !value)} />
      <ScmIconButton colors={colors} touch={touch} icon="RefreshCw" label={t.refresh} onPress={refresh} />
      <ScmIconButton colors={colors} touch={touch} icon="Ellipsis" label={language === "zh-CN" ? "源代码管理选项" : "Source Control options"} onPress={() => { setExclusionsDraft(prefs.exclusions.join("\n")); setShowOptions(true); }} />
    </View>
      <ScrollView style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ paddingBottom: 16 }} keyboardShouldPersistTaps="handled" onScroll={() => dismissTooltip?.()} scrollEventThrottle={32}>
        <View testID="gittree-repositories">
          <TitleInfo language={language} text={`${t.workspace}: ${workspaceName}\n${state?.root ?? directory}`}>{events => <Pressable {...events} accessibilityRole="button" accessibilityLabel={t.repositories} aria-expanded={repositoryPicker} accessibilityState={{ expanded: repositoryPicker }} onPress={() => setRepositoryPicker(value => !value)} style={{ minHeight: rowHeight, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: colors.surface1 }}>
            <Icon name={repositoryPicker ? "ChevronDown" : "ChevronRight"} size={13} color={colors.foregroundMuted} />
            <Text style={{ ...text, fontSize: 11, fontWeight: "600", flex: 1 }}>{t.repositories.toLocaleUpperCase()}</Text>
            <Text style={{ ...muted, fontSize: 11 }}>{state?.repositories.filter(repository => selected.includes(repository.id)).length ?? 0} {t.selected}</Text>
            <ScmCount colors={colors} count={state?.repositories.length ?? 0} />
          </Pressable>}</TitleInfo>
          {repositoryPicker ? <View style={{ paddingHorizontal: 8, paddingVertical: 6, gap: 4 }}>
            <TextInput accessibilityLabel={t.search} placeholder={t.search} placeholderTextColor={colors.foregroundMuted} value={search} onChangeText={setSearch} style={{ ...text, minHeight: touch ? 44 : 28, paddingHorizontal: 7, paddingVertical: 4, fontSize: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 3 }} />
            {repositories.map(repository => <Pressable key={repository.id} accessibilityRole="checkbox" accessibilityLabel={repository.path} aria-checked={selected.includes(repository.id)} accessibilityState={{ checked: selected.includes(repository.id), disabled: saving }} disabled={saving} onPress={() => toggle(repository)} style={{ minHeight: rowHeight, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 4 }}>
              <Icon name={selected.includes(repository.id) ? "SquareCheck" : "Square"} size={15} color={selected.includes(repository.id) ? colors.accent : colors.foregroundMuted} />
              <Text numberOfLines={1} style={{ ...text, fontSize: 12, flex: 1 }}>{nameOf(repository)}</Text>
              <Text numberOfLines={1} style={{ ...muted, fontSize: 11, maxWidth: 150 }}>{repository.status?.branch ?? (repository.status?.head ? t.detached : t.unborn)}</Text>
              <ScmCount colors={colors} count={repository.status?.changes.length ?? "…"} />
            </Pressable>)}
          </View> : null}
        </View>
        {showFilter ? <View style={{ padding: 8 }}><TextInput accessibilityLabel={language === "zh-CN" ? "搜索变更" : "Search changes"} placeholder={language === "zh-CN" ? "搜索变更" : "Search changes"} placeholderTextColor={colors.foregroundMuted} value={fileSearch} onChangeText={setFileSearch} style={{ ...text, minHeight: touch ? 44 : 28, paddingHorizontal: 7, paddingVertical: 4, fontSize: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 3 }} /></View> : null}
        {saveError ? <Text accessibilityRole="alert" selectable style={{ ...text, padding: 8, fontSize: 12 }}>{saveError}</Text> : null}
        {subscription.status === "error" ? <Text accessibilityRole="alert" selectable style={{ ...text, padding: 8, fontSize: 12 }}>{subscription.error.message}</Text> : null}
        {!state || state.phase === "scanning" || !state.complete || state.issues.length ? <View style={{ padding: 8, gap: 4 }}>
          <Text accessibilityLiveRegion="polite" style={{ ...muted, fontSize: 11 }}>{!state || state.phase === "scanning" ? t.scanning : !state.complete ? t.incomplete : t.watchLimited}</Text>
          {state?.issues.map((issue, index) => <Text selectable key={`${issue.path}:${index}`} style={{ ...muted, fontSize: 11 }}>{issue.path}: {issue.message}</Text>)}
        </View> : null}
        {scanRecovering ? <Text accessibilityLiveRegion="polite" style={{ ...muted, fontSize: 11, padding: 8 }}>{t.reconnecting}</Text> : null}
        <View testID="gittree-changes">
          {(state?.repositories ?? []).map(repository => <View key={repository.id} testID={`gittree-repository-${repository.id}`} style={{ display: selected.includes(repository.id) && repositories.some(item => item.id === repository.id) ? "flex" : "none", borderBottomWidth: 1, borderColor: colors.border }}>
            <WorkflowControls workspaceId={workspaceId} repository={repository} colors={colors} language={language} touch={touch} available={scanAvailable} collapsed={collapsed.includes(JSON.stringify([repository.id, "repository"]))} onSelectGraph={() => openHistory(repository.id)} onOpenConflict={path => setConflictRequest({ workspaceId, repositoryId: repository.id, path })}
              renderHeader={toolbar => <View testID={`gittree-repository-header-${repository.id}`} style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 4, backgroundColor: historyRepositoryId === repository.id ? colors.surface2 : colors.surface1 }}>
                <Pressable accessibilityRole="button" accessibilityLabel={`${language === "zh-CN" ? "折叠或展开仓库" : "Collapse or expand repository"}: ${repository.path}`} aria-expanded={!collapsed.includes(JSON.stringify([repository.id, "repository"]))} aria-busy={saving || collapseDirty || graphDirty} onPress={() => { openHistory(repository.id); toggleCollapse(JSON.stringify([repository.id, "repository"])); }} style={{ width: touch ? 44 : 24, minHeight: rowHeight, alignItems: "center", justifyContent: "center" }}><Icon name={collapsed.includes(JSON.stringify([repository.id, "repository"])) ? "ChevronRight" : "ChevronDown"} size={13} color={colors.foregroundMuted} /></Pressable>
                <TitleInfo language={language} text={`${repository.path}${repository.source === "parent" ? `\n${t.parent}` : ""}${repository.kind === "worktree" ? `\n${t.worktree}` : repository.kind === "submodule" ? `\n${t.submodule}` : ""}`}>{events => <Pressable {...events} accessibilityRole="button" accessibilityLabel={`${language === "zh-CN" ? "打开历史" : "Open history"}: ${repository.path}`} onPress={() => openHistory(repository.id)} style={{ minHeight: rowHeight, flexDirection: "row", alignItems: "center", gap: 5 }}><Icon name="GitBranch" size={14} color={colors.foregroundMuted} /><Text numberOfLines={1} style={{ ...text, fontSize: 13, fontWeight: "600", flex: 1 }}>{nameOf(repository)}</Text><ScmCount count={repository.status?.changes.length ?? "…"} colors={colors} /></Pressable>}</TitleInfo>
                {toolbar}
              </View>}>
              {repository.statusError ? <Text selectable accessibilityRole="alert" style={{ ...text, fontSize: 12, padding: 8 }}>{repository.statusError}</Text> : !repository.status ? <Text style={{ ...muted, fontSize: 12, padding: 8 }}>{t.loadingStatus}</Text> : !repository.status.changes.length ? <Text style={{ ...muted, fontSize: 12, padding: 10 }}>{t.clean}</Text> : (["conflict", "index", "worktree"] as const).filter(group => groupChanges(repository.status?.changes ?? [])[group].length).map(group => <ChangeTree key={group} colors={colors} repository={repository} disabled={operationBusy || !scanAvailable} touch={touch} group={group} view={prefs.view} compactFolders={prefs.compactFolders} collapsed={collapsed} search={fileSearch} language={language} onToggleCollapse={toggleCollapse} onOpenFile={change => group === "conflict" ? setConflictRequest({ workspaceId, repositoryId: repository.id, path: change.path }) : showDiff({ workspaceId, repositoryId: repository.id, path: change.path, group })} onAction={(action, paths, scope) => void handleAction(repository, group, action, paths, scope)} />)}
            </WorkflowControls>
          </View>)}
          {state?.phase === "watching" && !state.repositories.length ? <Text style={{ ...muted, fontSize: 12, padding: 12 }}>{t.noRepositories}</Text> : null}
          {state?.repositories.length && !selected.length ? <Text style={{ ...muted, fontSize: 12, padding: 12 }}>{t.selectRepositories}</Text> : null}
        </View>
        {operationBusy ? <Text accessibilityLiveRegion="polite" style={{ ...muted, fontSize: 11, padding: 8 }}>{language === "zh-CN" ? "正在执行 Git 操作…" : "Applying Git changes…"}</Text> : null}
        <JobInteraction job={operationJob} colors={colors} language={language} compact touch={touch} />
        {operationMessages.length ? <View accessibilityLiveRegion="polite" style={{ padding: 8 }}>{operationMessages.map((message, index) => <Text selectable key={index} style={{ ...text, fontSize: 11 }}>{message}</Text>)}</View> : null}
        {scanAvailable && state?.phase === "watching" && state.complete && !state.issues.length ? <Text accessibilityLiveRegion="polite" style={{ ...muted, fontSize: 10, padding: 8 }}>{t.watching} · {state.scannedDirectories} {t.directories}</Text> : null}
      </ScrollView>
    </View>
      <View testID="gittree-editor" style={{ flex: wide ? 1 : graphExpanded ? 0.7 : undefined, height: !wide && !graphExpanded ? rowHeight : undefined, minWidth: 0, minHeight: !wide && graphExpanded ? 180 : 0, borderTopWidth: wide ? 0 : 1, borderColor: colors.border }}>
        {!wide ? <Pressable testID="gittree-graph-toggle" accessibilityRole="button" accessibilityLabel={language === "zh-CN" ? "提交图" : "Graph"} aria-expanded={graphExpanded} aria-busy={saving || graphDirty} onPress={() => { setGraphExpanded(value => !value); markGraphDirty(); }} style={{ minHeight: rowHeight, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, backgroundColor: colors.surface1 }}><Icon name={graphExpanded ? "ChevronDown" : "ChevronRight"} size={13} color={colors.foregroundMuted} /><Text style={{ ...text, fontSize: 11, fontWeight: "600", flex: 1 }}>{language === "zh-CN" ? "提交图" : "GRAPH"}</Text><Text numberOfLines={1} style={{ ...muted, maxWidth: 160, fontSize: 11 }}>{state?.repositories.find(repository => repository.id === historyRepositoryId) ? nameOf(state.repositories.find(repository => repository.id === historyRepositoryId)!) : ""}</Text></Pressable> : null}
        {historyViews}
        {(wide || graphExpanded) && (!historyRepositoryId || (wide && !showGraph)) ? <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: 20 }}><Text style={muted}>{language === "zh-CN" ? "选择仓库以查看提交图" : "Select a repository to view its graph"}</Text></View> : null}
      </View>
    </View>
    <HostModal open={showOptions} title={language === "zh-CN" ? "源代码管理选项" : "Source Control options"} onOpenChange={setShowOptions}>
      <HostModal.Content><View style={{ gap: 8 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={language === "zh-CN" ? "紧凑目录" : "Compact folders"} aria-pressed={prefs.compactFolders} disabled={saving} style={{ ...button, flexDirection: "row", gap: 8, alignItems: "center" }} onPress={() => void savePreferences({ ...prefs, compactFolders: !prefs.compactFolders })}><Icon name={prefs.compactFolders ? "SquareCheck" : "Square"} size={16} color={colors.foregroundMuted} /><Text style={text}>{language === "zh-CN" ? "紧凑目录" : "Compact folders"}</Text></Pressable>
        <Pressable accessibilityRole="button" disabled={saving} style={button} onPress={() => void toggleLanguage()}><Text style={text}>{t.language}</Text></Pressable>
        <Text selectable style={{ ...muted, fontSize: 12 }}>{state?.root ?? directory}</Text>
        <Text style={text}>{t.exclusions}</Text><Text style={{ ...muted, fontSize: 12 }}>{t.exclusionsHint}</Text>
        <TextInput accessibilityLabel={t.exclusions} multiline value={exclusionsDraft} onChangeText={setExclusionsDraft} style={{ ...text, minHeight: 72, borderWidth: 1, borderColor: colors.border, padding: 8 }} />
        <Pressable accessibilityRole="button" disabled={saving} style={button} onPress={async () => { const paths = exclusionsDraft.split("\n").filter(Boolean); if (await savePreferences({ ...prefs, exclusions: paths })) { setShowOptions(false); refresh(); } }}><Text style={text}>{t.save}</Text></Pressable>
      </View></HostModal.Content>
    </HostModal>
    {conflictRequest ? <ConflictEditor available={scanAvailable} request={conflictRequest} colors={colors} language={language} onClose={() => setConflictRequest(null)} /> : null}
    {resolutionRequest ? <ResolutionReviewPanel available={scanAvailable} request={resolutionRequest} colors={colors} language={language} onClose={() => setResolutionRequest(null)} /> : null}
    {review ? <ConfirmDialog colors={colors} title={language === "zh-CN" ? "确认丢弃未暂存更改" : "Confirm discard unstaged changes"} confirmLabel={language === "zh-CN" ? "确认丢弃这些文件" : "Confirm discard these files"} cancelLabel={t.cancel} onCancel={() => setReview(null)} onConfirm={() => { const plan = review; setReview(null); void applyPlan(plan); }} busy={operationBusy} disabled={!scanAvailable || !review.targets.length} testID="gittree-discard-review">
      <Text style={text}>{language === "zh-CN" ? "只处理以下文件，保留已暂存部分。标记为未跟踪的文件将被删除。" : "Only the files listed below are affected. Staged content is preserved. Listed untracked files will be deleted."}</Text>
      <Text selectable style={muted}>{state?.repositories.find(repository => repository.id === review.repositoryId)?.path}</Text>{review.targets.map(target => <Text selectable key={target.path} style={{ ...text, paddingVertical: 8 }}>{target.deleteUntracked ? `${language === "zh-CN" ? "删除未跟踪文件" : "Delete untracked file"}: ` : ""}{target.originalPath ? `${target.originalPath} → ` : ""}{target.path}</Text>)}{review.issues.map(issue => <Text selectable key={issue.path} style={text}>{issue.path}: {issue.error}</Text>)}
    </ConfirmDialog> : null}
  </View>;
}
