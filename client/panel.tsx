import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useSettings, useWorkspace } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { preferences, workspacePreferencesSchema, type WorkspacePreferences } from "../shared/preferences.ts";
import type { Repository } from "../shared/discovery.ts";
import { chinese, english } from "./messages.ts";
import type { DiffRequest } from "./diff-panel.tsx";
import { WorkflowControls } from "./workflow-controls.tsx";
import { ConflictEditor, type ConflictRequest } from "./conflict-editor.tsx";
import { ResolutionReviewPanel, type ResolutionRequest } from "./resolution-review.tsx";
import { Icon, Modal as HostModal } from "@getpaseo/plugin/client/ui";
import { ScmCount, ScmIconButton } from "./scm-controls.tsx";
import { HistoryPanel } from "./history-panel.tsx";
import { TitleInfo, TooltipHost, useTooltipDismiss } from "./tooltip.tsx";
import { useRepositories } from "./use-repositories.ts";
import { useLogSnapshot, useWorkspaceSession } from "./session-context.tsx";
import { useDiagnostic } from "./diagnostics.tsx";
import { LogContent } from "./log-group.tsx";
import { RepositoryChanges } from "./repository-changes.tsx";
import { WorkspaceLayout } from "./workspace-layout.tsx";

export function GitTreePanel(props: PluginWorkspacePanelProps & { onOpenDiff(request: DiffRequest): boolean }) {
  const workspace = useWorkspace(props.workspaceId, w => ({ directory: w.directory, name: w.name }));
  const settings = useSettings(preferences);
  const colors = props.theme.colors;
  useDiagnostic(settings.status === "error" || settings.status === "invalid" ? String(settings.error) : null, "Workspace settings");
  if (!workspace?.directory) return <View style={{ flex: 1 }} />;
  if (settings.status !== "ready") return <View style={{ flex: 1, backgroundColor: colors.surface0 }}>{settings.status !== "loading" ? <Pressable accessibilityRole="button" onPress={() => void settings.reload()}><Text style={{ color: colors.foreground }}>{english.retry}</Text></Pressable> : null}</View>;
  const current = settings.values.workspaces[props.workspaceId] ?? workspacePreferencesSchema.parse({});
  return <TooltipHost colors={colors}><WorkspacePanel key={`${props.host.id}:${props.workspaceId}`} {...props} directory={workspace.directory} workspaceName={workspace.name} preferences={current} preferencesRevision={settings.revision} language={settings.values.language} saving={settings.saving} saveError={settings.saveError ? String(settings.saveError) : null}
    savePreferences={value => settings.save({ ...settings.values, workspaces: { ...settings.values.workspaces, [props.workspaceId]: value } }, settings.revision)}
    toggleLanguage={() => settings.save({ ...settings.values, language: settings.values.language === "en" ? "zh-CN" : "en" }, settings.revision)} /></TooltipHost>;
}

interface WorkspacePanelProps extends PluginWorkspacePanelProps {
  onOpenDiff(request: DiffRequest): boolean;
  directory: string; workspaceName: string; preferences: WorkspacePreferences; language: "en" | "zh-CN";
  preferencesRevision: string;
  saving: boolean; saveError: string | null;
  savePreferences(value: WorkspacePreferences): Promise<boolean>;
  toggleLanguage(): Promise<boolean>;
}

function WorkspacePanel({ workspaceId, directory, workspaceName, theme, layout, preferences: prefs, preferencesRevision, saving, saveError, savePreferences, language, toggleLanguage, onOpenDiff }: WorkspacePanelProps) {
  const t = language === "zh-CN" ? chinese : english;
  const { session } = useWorkspaceSession();
  const log = useLogSnapshot();
  const [changesExpanded, setChangesExpanded] = useState(true);
  useDiagnostic(saveError, "Preferences");
  const colors = theme.colors;
  const dismissTooltip = useTooltipDismiss();
  const [paneWidth, setPaneWidth] = useState<number | null>(null);
  const touch = layout.platform !== "web" || layout.compact;
  const wide = !layout.compact && paneWidth !== null && paneWidth >= 920;
  const [repositoryPicker, setRepositoryPicker] = useState(false);
  const [showFilter, setShowFilter] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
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
  const inFlightPreference = useRef<{ revision: string; acknowledged: boolean } | null>(null);
  const [settledPreference, setSettledPreference] = useState(0);
  const markGraphDirty = () => { preferenceIntent.current++; setGraphDirty(true); };
  const [openedHistories, setOpenedHistories] = useState<string[]>([]);
  const [conflictRequest, setConflictRequest] = useState<ConflictRequest | null>(null);
  const [resolutionRequest, setResolutionRequest] = useState<ResolutionRequest | null>(null);
  const [exclusionsDraft, setExclusionsDraft] = useState(prefs.exclusions.join("\n"));
  const exclusionsKey = JSON.stringify(prefs.exclusions);
  const exclusions = useMemo(() => [...prefs.exclusions], [exclusionsKey]);
  const preferred = useRef(prefs.selectedRepositories);
  const { state, available: scanAvailable, refresh, ready: repositoryReady } = useRepositories(workspaceId, exclusions, undefined, true, { summary: true, preferred: preferred.current });
  const selected = prefs.selectionInitialized ? prefs.selectedRepositories : state?.repositories.map(repo => repo.id) ?? [];
  const [menuDetails, setMenuDetails] = useState<string[]>([]);
  const onMenuDetail = useCallback((id: string, enabled: boolean) => {
    setMenuDetails(previous => enabled ? [...new Set([...previous, id])] : previous.filter(value => value !== id));
  }, []);
  const expandedIds = changesExpanded ? selected.filter(id => {
    const tree = state?.repositories.find(item => item.id === id);
    const term = search.toLocaleLowerCase();
    return tree && (menuDetails.includes(id) || !collapsed.includes(JSON.stringify([id, "repository"]))) &&
      (tree.path.toLocaleLowerCase().includes(term) || tree.status?.branch?.toLocaleLowerCase().includes(term));
  }) : [];
  const detail = useRepositories(workspaceId, exclusions, undefined, false, { details: expandedIds });
  const retainedDetails = useRef(new Map<string, Repository>());
  for (const tree of detail.state?.repositories ?? []) if (tree.ready && tree.status) retainedDetails.current.set(tree.id, tree);
  for (const id of retainedDetails.current.keys()) {
    if (!selected.includes(id) || state?.coverageComplete && !state.repositories.some(tree => tree.id === id)) retainedDetails.current.delete(id);
  }
  const cards = (state?.repositories ?? []).map(summary => {
    const full = retainedDetails.current.get(summary.id);
    if (!full?.status || !summary.ready) return summary;
    return full.status.fingerprint === summary.status?.fingerprint ? full : { ...summary, status: summary.status && { ...summary.status, changes: full.status.changes } };
  });
  useEffect(() => {
    if (state?.phase !== "watching") return;
    const eligible = state.repositories.filter(repository => selected.includes(repository.id));
    const desired = graphDirty ? historyRepositoryId : prefs.graphRepositoryId;
    if (desired && !(state.coverageComplete ?? state.complete) && !eligible.some(repository => repository.id === desired)) return;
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
    const writing = inFlightPreference.current;
    if (writing) {
      // A newer click may select the value from BEFORE the outstanding write.
      // Only compare it with the settings stream once that write has arrived.
      if (!writing.acknowledged || writing.revision === preferencesRevision) return;
      inFlightPreference.current = null;
    }
    const next = { ...prefs, ...(graphDirty ? { graphRepositoryId: historyRepositoryId, graphExpanded } : {}), ...(collapseDirty ? { collapsed } : {}) };
    if (JSON.stringify(next) === JSON.stringify(prefs)) { setGraphDirty(false); setCollapseDirty(false); return; }
    const intent = preferenceIntent.current;
    const attempt = `${intent}:${preferencesRevision}`;
    if (preferenceSave.current === attempt) return;
    preferenceSave.current = attempt;
    const pending = { revision: preferencesRevision, acknowledged: false };
    inFlightPreference.current = pending;
    void savePreferences(next).then(saved => {
      if (saved) pending.acknowledged = true;
      else inFlightPreference.current = null;
    }).finally(() => setSettledPreference(value => value + 1));
  }, [saving, settledPreference, scanAvailable, historyRepositoryId, graphExpanded, graphDirty, collapsed, collapseDirty, preferencesRevision, prefs.graphRepositoryId, prefs.graphExpanded, JSON.stringify(prefs.collapsed)]);
  useEffect(() => {
    if (state?.phase === "watching" && (state.coverageComplete ?? state.complete) && !prefs.selectionInitialized && !saving) {
      void savePreferences({ ...prefs, selectionInitialized: true, selectedRepositories: state.repositories.map(repo => repo.id) });
    }
  }, [state?.phase, state?.coverageComplete, state?.complete, prefs.selectionInitialized, saving]);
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
  const rowHeight = touch ? 44 : 28;
  const nameOf = (repository: Repository) => repository.path.split("/").filter(Boolean).at(-1) ?? repository.path;
  const showDiff = (request: DiffRequest) => { if (!onOpenDiff(request)) session.record({ source: "Diff", title: language === "zh-CN" ? "差异视图中有操作正在运行，请等待完成后切换文件。" : "An operation is running in the diff view. Wait for it to finish before changing files.", level: "warning" }); };
  const openHistory = (id: string) => { dismissTooltip?.(); setHistoryRepositoryId(id); setShowGraph(true); markGraphDirty(); };
  const histories = (state?.repositories ?? []).filter(repository => openedHistories.includes(repository.id));
  const historyViews = histories.map(repository => <View key={repository.id} style={{ flex: 1, minHeight: 0, display: historyRepositoryId === repository.id && (wide ? showGraph : graphExpanded) ? "flex" : "none" }}><HistoryPanel workspaceId={workspaceId} repository={repository} colors={colors} language={language} touch={touch} available={repositoryReady(repository)} modal={false} active={historyRepositoryId === repository.id && (wide ? showGraph : graphExpanded)} onClose={() => { if (wide) setShowGraph(false); else { setGraphExpanded(false); markGraphDirty(); } }} /></View>);
  const toolbar = (<View style={{ flexDirection: "row", alignItems: "center", minHeight: touch ? 48 : 36, paddingHorizontal: 10, borderBottomWidth: 1, borderColor: colors.border }}>
      <Text style={{ ...text, fontSize: 11, fontWeight: "600", letterSpacing: 0.7, flex: 1 }}>{language === "zh-CN" ? "源代码管理" : "SOURCE CONTROL"}</Text>
      <ScmIconButton colors={colors} touch={touch} icon="ListTree" label={t.tree} active={prefs.view === "tree"} disabled={saving} onPress={() => void savePreferences({ ...prefs, view: "tree" })} />
      <ScmIconButton colors={colors} touch={touch} icon="List" label={t.list} active={prefs.view === "list"} disabled={saving} onPress={() => void savePreferences({ ...prefs, view: "list" })} />
      <ScmIconButton colors={colors} touch={touch} icon="Search" label={language === "zh-CN" ? "筛选变更" : "Filter changes"} active={showFilter || !!fileSearch} onPress={() => setShowFilter(value => !value)} />
      <ScmIconButton colors={colors} touch={touch} icon="RefreshCw" label={t.refresh} onPress={refresh} />
      <ScmIconButton colors={colors} touch={touch} icon="Ellipsis" label={language === "zh-CN" ? "源代码管理选项" : "Source Control options"} onPress={() => { setExclusionsDraft(prefs.exclusions.join("\n")); setShowOptions(true); }} />
    </View>);
  const repositoriesHeader = (<TitleInfo language={language} text={`${t.workspace}: ${workspaceName}\n${state?.root ?? directory}`}>{events => <Pressable {...events} accessibilityRole="button" accessibilityLabel={t.repositories} aria-expanded={repositoryPicker} accessibilityState={{ expanded: repositoryPicker }} onPress={() => { dismissTooltip?.(); setRepositoryPicker(value => !value); }} style={{ minHeight: rowHeight, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: colors.surface1 }}>
            <Icon name={repositoryPicker ? "ChevronDown" : "ChevronRight"} size={13} color={colors.foregroundMuted} />
            <Text style={{ ...text, fontSize: 11, fontWeight: "600", flex: 1 }}>{t.repositories.toLocaleUpperCase()}</Text>
            <Text style={{ ...muted, fontSize: 11 }}>{state?.repositories.filter(repository => selected.includes(repository.id)).length ?? 0} {t.selected}</Text>
            <ScmCount colors={colors} count={state?.repositories.length ?? 0} />
          </Pressable>}</TitleInfo>);
  const repositoriesContent = <ScrollView testID="gittree-repositories" style={{ flex: 1, minHeight: 0 }} keyboardShouldPersistTaps="handled">{repositoryPicker ? <View style={{ paddingHorizontal: 8, paddingVertical: 6, gap: 4 }}>
            <TextInput accessibilityLabel={t.search} placeholder={t.search} placeholderTextColor={colors.foregroundMuted} value={search} onChangeText={setSearch} style={{ ...text, minHeight: touch ? 44 : 28, paddingHorizontal: 7, paddingVertical: 4, fontSize: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 3 }} />
            {repositories.map(repository => <Pressable key={repository.id} accessibilityRole="checkbox" accessibilityLabel={repository.path} aria-checked={selected.includes(repository.id)} accessibilityState={{ checked: selected.includes(repository.id), disabled: saving }} disabled={saving} onPress={() => toggle(repository)} style={{ minHeight: rowHeight, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 4 }}>
              <Icon name={selected.includes(repository.id) ? "SquareCheck" : "Square"} size={15} color={selected.includes(repository.id) ? colors.accent : colors.foregroundMuted} />
              <Text numberOfLines={1} style={{ ...text, fontSize: 12, flex: 1 }}>{nameOf(repository)}</Text>
              <Text numberOfLines={1} style={{ ...muted, fontSize: 11, maxWidth: 150 }}>{repository.status?.branch ?? (repository.status?.head ? t.detached : t.unborn)}</Text>
              <ScmCount colors={colors} count={repository.ready === false ? "…" : repository.changeCount ?? repository.status?.changes.length ?? "…"} />
            </Pressable>)}
          </View> : null}</ScrollView>;
  const changesContent = <ScrollView style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ paddingBottom: 16 }} keyboardShouldPersistTaps="handled" onScroll={() => dismissTooltip?.()} scrollEventThrottle={32}>{showFilter ? <View style={{ padding: 8 }}><TextInput accessibilityLabel={language === "zh-CN" ? "搜索变更" : "Search changes"} placeholder={language === "zh-CN" ? "搜索变更" : "Search changes"} placeholderTextColor={colors.foregroundMuted} value={fileSearch} onChangeText={setFileSearch} style={{ ...text, minHeight: touch ? 44 : 28, paddingHorizontal: 7, paddingVertical: 4, fontSize: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 3 }} /></View> : null}

        <View testID="gittree-changes">
          {cards.map(repository => <View key={repository.id} testID={`gittree-repository-${repository.id}`} style={{ display: selected.includes(repository.id) && repositories.some(item => item.id === repository.id) ? "flex" : "none", borderBottomWidth: 1, borderColor: colors.border }}>
            <WorkflowControls visible={changesExpanded && selected.includes(repository.id) && repositories.some(tree => tree.id === repository.id)} onDetail={onMenuDetail} workspaceId={workspaceId} repository={repository} colors={colors} language={language} touch={touch} available={repositoryReady(repository)} collapsed={collapsed.includes(JSON.stringify([repository.id, "repository"]))} onSelectGraph={() => openHistory(repository.id)} onOpenConflict={path => setConflictRequest({ workspaceId, repositoryId: repository.id, path })}
              renderHeader={toolbar => <View testID={`gittree-repository-header-${repository.id}`} style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 4, backgroundColor: historyRepositoryId === repository.id ? colors.surface2 : colors.surface1 }}>
                <Pressable accessibilityRole="button" accessibilityLabel={`${language === "zh-CN" ? "折叠或展开仓库" : "Collapse or expand repository"}: ${repository.path}`} aria-expanded={!collapsed.includes(JSON.stringify([repository.id, "repository"]))} aria-busy={saving || collapseDirty || graphDirty} onPress={() => { openHistory(repository.id); toggleCollapse(JSON.stringify([repository.id, "repository"])); }} style={{ width: touch ? 44 : 24, minHeight: rowHeight, alignItems: "center", justifyContent: "center" }}><Icon name={collapsed.includes(JSON.stringify([repository.id, "repository"])) ? "ChevronRight" : "ChevronDown"} size={13} color={colors.foregroundMuted} /></Pressable>
                <TitleInfo language={language} text={`${repository.path}${repository.source === "parent" ? `\n${t.parent}` : ""}${repository.kind === "worktree" ? `\n${t.worktree}` : repository.kind === "submodule" ? `\n${t.submodule}` : ""}`}>{events => <Pressable {...events} accessibilityRole="button" accessibilityLabel={`${language === "zh-CN" ? "打开历史" : "Open history"}: ${repository.path}`} onPress={() => openHistory(repository.id)} style={{ minHeight: rowHeight, flexDirection: "row", alignItems: "center", gap: 5 }}><Icon name="GitBranch" size={14} color={colors.foregroundMuted} /><Text numberOfLines={1} style={{ ...text, fontSize: 13, fontWeight: "600", flex: 1 }}>{nameOf(repository)}</Text><ScmCount count={repository.ready === false ? "…" : repository.changeCount ?? repository.status?.changes.length ?? "…"} colors={colors} /></Pressable>}</TitleInfo>
                {toolbar}
              </View>}>
              <RepositoryChanges workspaceId={workspaceId} repository={repository} colors={colors} language={language} touch={touch} available={repositoryReady(repository)} preferences={prefs} collapsed={collapsed} search={fileSearch} onToggleCollapse={toggleCollapse} onOpenDiff={showDiff} onOpenConflict={(paths, directory) => { if (paths.length === 1 && !directory) setConflictRequest({ workspaceId, repositoryId: repository.id, path: paths[0] }); else setResolutionRequest({ workspaceId, repositoryId: repository.id, paths, directoryScope: directory }); }} />
            </WorkflowControls>
          </View>)}
          {state?.phase === "watching" && !state.repositories.length ? <Text style={{ ...muted, fontSize: 12, padding: 12 }}>{t.noRepositories}</Text> : null}
          {state?.repositories.length && !selected.length ? <Text style={{ ...muted, fontSize: 12, padding: 12 }}>{t.selectRepositories}</Text> : null}
        </View></ScrollView>;
  const graphHeader = (<Pressable testID="gittree-graph-toggle" accessibilityRole="button" accessibilityLabel={language === "zh-CN" ? "提交图" : "Graph"} aria-expanded={wide ? showGraph : graphExpanded} aria-busy={saving || graphDirty} onPress={() => { const expanded = !(wide ? showGraph : graphExpanded); setShowGraph(expanded); setGraphExpanded(expanded); markGraphDirty(); }} style={{ minHeight: rowHeight, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, backgroundColor: colors.surface1 }}><Icon name={(wide ? showGraph : graphExpanded) ? "ChevronDown" : "ChevronRight"} size={13} color={colors.foregroundMuted} /><Text style={{ ...text, fontSize: 11, fontWeight: "600", flex: 1 }}>{language === "zh-CN" ? "提交图" : "GRAPH"}</Text><Text numberOfLines={1} style={{ ...muted, maxWidth: 160, fontSize: 11 }}>{state?.repositories.find(repository => repository.id === historyRepositoryId) ? nameOf(state.repositories.find(repository => repository.id === historyRepositoryId)!) : ""}</Text></Pressable>);
  const graphContent = <View testID="gittree-editor" style={{ flex: 1, minHeight: 0 }}>{historyViews}
        {(wide || graphExpanded) && (!historyRepositoryId || (wide && !showGraph)) ? <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: 20 }}><Text style={muted}>{language === "zh-CN" ? "选择仓库以查看提交图" : "Select a repository to view its graph"}</Text></View> : null}</View>;
  const changesHeader = <Pressable accessibilityRole="button" accessibilityLabel={language === "zh-CN" ? "仓库变更区" : "Repository changes"} aria-expanded={changesExpanded} onPress={() => setChangesExpanded(value => !value)} style={{ height: rowHeight, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, backgroundColor: colors.surface1 }}><Icon name={changesExpanded ? "ChevronDown" : "ChevronRight"} size={13} color={colors.foregroundMuted} /><Text style={{ ...text, fontSize: 11, fontWeight: "600" }}>{language === "zh-CN" ? "仓库变更" : "CHANGES"}</Text></Pressable>;
  const logHeader = <View style={{ height: rowHeight, flexDirection: "row", alignItems: "center", backgroundColor: colors.surface1 }}><Pressable testID="gittree-log-toggle" accessibilityRole="button" accessibilityLabel={language === "zh-CN" ? "日志" : "Logs"} aria-expanded={log.expanded} onPress={session.toggle} style={{ flex: 1, height: rowHeight, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8 }}><Icon name={log.expanded ? "ChevronDown" : "ChevronRight"} size={13} color={colors.foregroundMuted} /><Text style={{ ...text, fontSize: 11, fontWeight: "600", flex: 1 }}>{language === "zh-CN" ? "日志" : "LOGS"}</Text><ScmCount colors={colors} count={log.records.length} /></Pressable><ScmIconButton colors={colors} label={language === "zh-CN" ? "清空日志" : "Clear logs"} icon="Trash2" touch={touch} onPress={session.clear} /></View>;
  return <View testID="gittree-panel" onLayout={event => setPaneWidth(event.nativeEvent.layout.width)} style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}>
    <WorkspaceLayout wide={wide} touch={touch} colors={colors} header={toolbar} sections={[
      { id: "repositories", header: repositoriesHeader, expanded: repositoryPicker, content: repositoriesContent },
      { id: "changes", header: changesHeader, expanded: changesExpanded, content: changesContent },
      { id: "graph", header: graphHeader, expanded: wide ? showGraph : graphExpanded, content: graphContent },
      { id: "logs", header: logHeader, expanded: log.expanded, content: <LogContent colors={colors} language={language} /> },
    ]} />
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

  </View>;
}
