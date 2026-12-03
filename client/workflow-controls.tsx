import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { Change, Repository } from "../shared/discovery.ts";
import { previewSchema } from "../shared/workflow-data.ts";
import type { WorkflowAction, WorkflowCatalog, WorkflowPreview, WorkflowResult } from "../shared/workflow-data.ts";
import { catalogRpc, workflowPreviewRpc, workflowRunRpc } from "../shared/workflows.ts";
import { JobInteraction } from "./job-interaction.tsx";
import { useTrackedJob } from "./use-job.ts";
import { workflowChinese, workflowEnglish } from "./workflow-messages.ts";
import { ScmIconButton } from "./scm-controls.tsx";
import { ActionMenu } from "./action-menu.tsx";
import { refreshRepositoryRpc } from "../shared/rpc.ts";
import { useWorkflowCatalog } from "./use-workflow-catalog.ts";
import { useSessionState } from "./session-context.tsx";
import { useDiagnostic, LogNotice } from "./diagnostics.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";

export interface WorkflowControlsProps {
  workspaceId: string;
  repository: Repository;
  colors: PluginTheme["colors"];
  language: "en" | "zh-CN";
  touch?: boolean;
  available?: boolean;
  onOpenConflict(path: string): void;
  onSelectGraph?(): void;
  renderHeader?(toolbar: ReactNode): ReactNode;
  collapsed?: boolean;
  visible?: boolean;
  onDetail?(id: string, enabled: boolean): void;
  children?: ReactNode;
}

type ReviewedOperation = WorkflowPreview & { previewId: string };
type Section = "menu" | "commit" | "branches" | "stash" | "integration" | "remotes";
const hasStaged = (change: Change) => change.kind !== "conflict" && change.kind !== "untracked" && ![".", "?", " "].includes(change.indexStatus);

export function WorkflowControls({ workspaceId, repository, colors, language, touch = false, available = true, onOpenConflict, onSelectGraph, renderHeader, collapsed = false, visible = true, onDetail, children }: WorkflowControlsProps) {
  const t = language === "zh-CN" ? workflowChinese : workflowEnglish;
  const refreshRepo = useRpc(refreshRepositoryRpc);
  const preview = useRpc(workflowPreviewRpc);
  const runWorkflow = useRpc(workflowRunRpc);
  const job = useTrackedJob(`workflow:${repository.id}`, "Git workflow", repository.path);
  const [message, setMessage] = useSessionState(`commit-message:${repository.id}`, "");
  const [width, setWidth] = useState(380);
  const [pendingAfter, setPendingAfter] = useState<"push" | "sync" | null>(null);
  const [retryRemote, setRetryRemote] = useState<WorkflowAction | null>(null);
  const [section, setSection] = useState<Section | null>(null);
  const [branchRef, setBranchRef] = useState("");
  const [newBranchName, setNewBranchName] = useState("");
  const [renamedBranch, setRenamedBranch] = useState("");
  const [checkoutNew, setCheckoutNew] = useState(true);
  const [stashMessage, setStashMessage] = useState("");
  const [includeUntracked, setIncludeUntracked] = useState(false);
  const [restoreIndex, setRestoreIndex] = useState(false);
  const [stashOid, setStashOid] = useState("");
  const [remoteName, setRemoteName] = useState("");
  const [remoteBranch, setRemoteBranch] = useState("");
  const [cherryPickOid, setCherryPickOid] = useState("");
  const [mainline, setMainline] = useState("");
  const [review, setReview] = useState<ReviewedOperation | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [result, setResult] = useState<WorkflowResult | null>(null);
  const [activeAction, setActiveAction] = useState<WorkflowAction["kind"] | null>(null);
  const locked = useRef(false);
  const mounted = useRef(true);
  const readyCatalog = useRef<WorkflowCatalog | null>(null);
  const busy = preparing || job.busy;
  const menuActive = section !== null || review !== null;
  useEffect(() => {
    if (!visible || !collapsed || !menuActive || !onDetail) return;
    onDetail(repository.id, true);
    return () => onDetail(repository.id, false);
  }, [visible, collapsed, menuActive, onDetail, repository.id]);
  const catalogQuery = useWorkflowCatalog(workspaceId, repository, available, visible && (menuActive || job.busy || !collapsed && (result !== null || retryRemote !== null || !!repository.status?.operation || !!message.trim())));
  const { catalog, loading, error: catalogError, ready } = catalogQuery;
  readyCatalog.current = ready ? catalog : null;
  const input = { workspaceId, repositoryId: repository.id };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!catalog) return;
    setBranchRef(previous => catalog.branches.some(branch => branch.ref === previous) ? previous : catalog.branches.find(branch => branch.current && !branch.remote)?.ref ?? "");
    setStashOid(previous => catalog.stashes.some(stash => stash.oid === previous) ? previous : "");
    setRemoteName(previous => catalog.remotes.some(remote => remote.name === previous) ? previous : "");
  }, [catalog]);

  useEffect(() => { setRemoteBranch(catalog?.branch ?? ""); }, [catalog?.branch]);
  useEffect(() => { if (section !== "remotes") setPendingAfter(null); }, [section]);
  useEffect(() => {
    if (job.busy && activeAction === "commit" && job.snapshot?.status === "running" && job.snapshot.progress?.steps.some(step => step.name === "commit" && step.state === "succeeded")) setMessage("");
  }, [job.busy, job.snapshot, activeAction]);

  useEffect(() => {
    const completed = job.snapshot?.result;
    if (job.busy || completed?.type !== "workflow") return;
    const value = completed.result;
    setResult(value);
    const previous = previewSchema.safeParse(job.metadata);
    if (!previous.success) return;
    const plan = previous.data;
    const committed = !!value.committedOid || value.steps.some(step => step.name === "commit" && step.state === "succeeded");
    if (committed || value.state === "succeeded" && plan.action.kind === "amend") setMessage("");
    if (committed && value.state !== "succeeded" && plan.action.kind === "commit" && plan.action.after) {
      const action = plan.action;
      setRetryRemote(action.publish ? { kind: "publish", remote: action.publish.remote, localBranch: plan.branch!, remoteBranch: action.publish.remoteBranch } : action.after === "sync" && !value.steps.some(step => step.name === "pull" && step.state === "succeeded") ? { kind: "sync" } : { kind: "push" });
    }
  }, [job.snapshot, job.busy]);

  const execute = async (plan: ReviewedOperation, confirmed: boolean) => {
    setSection(null); setReview(null); setError(null); setResult(null); setActiveAction(plan.action.kind);
    try {
      const completed = await job.run(() => runWorkflow({ ...input, previewId: plan.previewId, confirmed }), plan, { ...input, previewId: plan.previewId });
      if (!mounted.current) return;
      if (completed.result?.type !== "workflow") throw new Error(completed.error ?? "Git operation ended without a workflow result. Refresh to inspect the repository.");
      const value = completed.result.result;
      setResult(value);
      const committed = !!value.committedOid || value.steps.some(step => step.name === "commit" && step.state === "succeeded");
      if ((value.state === "succeeded" && (plan.action.kind === "commit" || plan.action.kind === "amend")) || committed) setMessage("");
      if (committed && value.state !== "succeeded" && plan.action.kind === "commit" && plan.action.after) {
        const action = plan.action;
        setRetryRemote(action.publish ? { kind: "publish", remote: action.publish.remote, localBranch: plan.branch!, remoteBranch: action.publish.remoteBranch } : action.after === "sync" && !value.steps.some(step => step.name === "pull" && step.state === "succeeded") ? { kind: "sync" } : { kind: "push" });
      }
      if (value.error || completed.error) setError(value.error ?? completed.error ?? null);
    } catch (reason) {
      if (mounted.current) setError(String(reason instanceof Error ? reason.message : reason));
    } finally {
      // A completed operation invalidates the refs used by its old controls.
      // Block old event closures before unlocking, including any earlier read.
      readyCatalog.current = null;
      locked.current = false;
      if (mounted.current) { setPreparing(false); catalogQuery.invalidate(); }
    }
  };

  const prepare = async (action: WorkflowAction, forceReview = false) => {
    if (locked.current || busy || !available || !repository.status) return;
    locked.current = true; setPreparing(true); setError(null); setReadError(null); setResult(null); setRetryRemote(null); setActiveAction(action.kind);
    try {
      await catalogQuery.load();
      const plan = await preview({ ...input, action });
      if (!mounted.current) return;
      if (plan.blockers.length || plan.confirmations.length || forceReview) {
        setSection(null); setReview(plan); setPreparing(false); locked.current = false;
      } else {
        await execute(plan, false);
      }
    } catch (reason) {
      if (mounted.current) { const message = String(reason instanceof Error ? reason.message : reason); setSection(null); setError(message); setReadError(message); setPreparing(false); }
      locked.current = false;
    }
  };

  const confirm = () => {
    if (!review || review.blockers.length || locked.current || busy || !ready || readyCatalog.current !== catalog) return;
    locked.current = true; setPreparing(true);
    void execute(review, true);
  };
  const prepareCommit = (after: "push" | "sync") => {
    void catalogQuery.load().then(value => {
      if (!value.upstream) { setPendingAfter(after); setSection("remotes"); return; }
      void prepare({ kind: "commit", message, after });
    }).catch(reason => setError(String(reason instanceof Error ? reason.message : reason)));
  };

  useDiagnostic(readError || catalogError, "Git workflow", repository.path);
  const selectedBranch = catalog?.branches.find((branch) => branch.ref === branchRef);
  const selectedStash = catalog?.stashes.find((stash) => stash.oid === stashOid);
  const selectedRemote = catalog?.remotes.find((remote) => remote.name === remoteName);
  const selectedLocal = selectedBranch && !selectedBranch.remote ? selectedBranch : undefined;
  const status = repository.status ?? catalog?.status;
  const conflicts = status?.changes.filter(change => change.kind === "conflict").map(change => change.path) ?? [];
  const operation = status?.operation;
  const hasIndex = status?.changes.some(hasStaged) ?? false;
  const text = { color: colors.foreground, fontSize: 12 };
  const muted = { color: colors.foregroundMuted, fontSize: 12 };
  const height = touch ? 44 : 28;
  const buttonStyle = { minHeight: height, paddingHorizontal: 10, paddingVertical: touch ? 9 : 4, borderRadius: 4, borderWidth: 1, borderColor: colors.border, justifyContent: "center" as const };
  const fieldStyle = { ...text, minHeight: height, borderWidth: 1, borderColor: colors.border, borderRadius: 4, paddingHorizontal: 8, paddingVertical: touch ? 10 : 5 };
  const row = { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6, alignItems: "center" as const };
  const button = (label: string, action: () => void, disabled = false, primary = false) => <Pressable key={label} accessibilityRole="button" disabled={busy || !ready || disabled} style={{ ...buttonStyle, opacity: busy || !ready || disabled ? 0.45 : 1, backgroundColor: primary ? colors.accent : colors.surface1 }} onPress={action}><Text style={{ ...text, color: primary ? colors.accentForeground : colors.foreground }}>{label}</Text></Pressable>;
  const checkbox = (label: string, value: boolean, change: () => void) => <Pressable accessibilityRole="checkbox" aria-checked={value} accessibilityState={{ checked: value, disabled: busy }} disabled={busy} style={{ ...buttonStyle, ...row }} onPress={change}><Icon name={value ? "SquareCheck" : "Square"} size={15} color={colors.foregroundMuted} /><Text style={text}>{label}</Text></Pressable>;
  const actionName = (action: WorkflowAction) => action.kind === "commit" && action.after ? action.after === "push" ? t.commitPush : t.commitSync : t.actions[action.kind];
  const sectionTitles = { menu: t.more, commit: t.commitOptions, branches: t.branches, stash: t.stash, integration: t.integrationMenu, remotes: t.remoteOperations };
  const branchChoices = () => catalog?.branches.length ? catalog.branches.map((branch) => <Pressable key={branch.ref} accessibilityRole="radio" aria-checked={branchRef === branch.ref} accessibilityLabel={`${branch.name}${branch.remote ? ` (${t.remoteRef})` : ""}`} accessibilityState={{ checked: branchRef === branch.ref, disabled: busy }} disabled={busy} style={{ ...buttonStyle, gap: 2, borderColor: branchRef === branch.ref ? colors.accent : colors.border }} onPress={() => setBranchRef(branch.ref)}>
    <View style={row}><Icon name="GitBranch" size={14} color={colors.foregroundMuted} /><Text style={text}>{branch.name}{branch.current ? ` (${t.current})` : ""}{branch.remote ? ` (${t.remoteRef})` : ""}</Text></View><Text selectable numberOfLines={1} style={{ ...muted, fontSize: 10 }}>{branch.oid}</Text>
  </Pressable>) : <Text style={muted}>{t.noBranches}</Text>;
  const remoteChoices = () => <View style={row}>{catalog?.remotes.map((remote) => <Pressable key={remote.name} accessibilityRole="radio" accessibilityLabel={remote.name} aria-checked={remoteName === remote.name} accessibilityState={{ checked: remoteName === remote.name, disabled: busy }} disabled={busy} style={{ ...buttonStyle, borderColor: remoteName === remote.name ? colors.accent : colors.border }} onPress={() => setRemoteName(remote.name)}><Text style={text}>{remote.name}</Text></Pressable>)}</View>;
  const reviewDetails = (action: WorkflowAction) => {
    switch (action.kind) {
      case "branch.switch": case "branch.delete": return `${action.branch} · ${action.expectedOid}`;
      case "branch.rename": return `${action.branch} → ${action.name} · ${action.expectedOid}`;
      case "branch.create": return `${action.name} · ${action.startOid}`;
      case "stash.restore": case "stash.drop": return `${action.selector} · ${action.oid}`;
      case "merge": return action.commitOid;
      case "rebase": return action.upstreamOid;
      case "cherry-pick": return action.commitOid;
      case "publish": return `${action.localBranch} → ${action.remote}/${action.remoteBranch}`;
      case "fetch": return action.remote ?? "";
      case "continue": case "abort": return action.operation;
      case "commit": return `${action.message}${action.publish ? `\n${t.publishShort}: ${action.publish.remote}/${action.publish.remoteBranch}` : ""}`;
      case "amend": return action.message;
      case "stash.save": return action.message;
      default: return catalog?.upstream ?? "";
    }
  };
  const operationButtons = () => operation ? <View style={row}>
    <Text style={muted}>{operation}</Text>
    {button(t.actions.continue, () => void prepare({ kind: "continue", operation }), !!conflicts.length)}
    {button(t.actions.abort, () => void prepare({ kind: "abort", operation }, true))}
  </View> : null;

  const refresh = () => { void refreshRepo(input).catch(reason => setReadError(String(reason instanceof Error ? reason.message : reason))); };
  const sync = () => { void catalogQuery.load().then(value => value.upstream ? void prepare({ kind: "sync" }) : setSection("remotes")).catch(reason => setError(String(reason instanceof Error ? reason.message : reason))); };
  const toolbar = <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 0 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={t.openBranches} disabled={busy || !available} onPress={() => setSection("branches")} style={{ minHeight: height, maxWidth: width < 460 ? 76 : 140, flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 4 }}><Icon name="GitBranch" size={14} color={colors.foregroundMuted} /><Text numberOfLines={1} style={{ ...muted, flexShrink: 1, fontSize: 11 }}>{repository.status?.branch ?? catalog?.branch ?? t.detached}{status?.changes.length ? "*" : ""}</Text></Pressable>
    {width >= 360 ? <ScmIconButton colors={colors} icon={repository.status?.upstream ? "RefreshCw" : "CloudUpload"} label={repository.status?.upstream ? t.syncShort : t.publishShort} touch={touch} disabled={busy || !available} onPress={sync} /> : null}
    {width >= 550 ? <><ScmIconButton colors={colors} icon="Download" label={t.actions.fetch} touch={touch} disabled={busy || !available} onPress={() => void prepare({ kind: "fetch" })} /><ScmIconButton colors={colors} icon="Check" label={t.commit} touch={touch} disabled={busy || !available || !repository.status || !message.trim()} onPress={() => void prepare({ kind: "commit", message })} /></> : null}
    {width >= 460 ? <ScmIconButton colors={colors} icon="RefreshCw" label={t.refresh} touch={touch} disabled={busy || loading} onPress={refresh} /> : null}
    <ScmIconButton colors={colors} icon="Ellipsis" label={t.more} touch={touch} disabled={busy || !available} onPress={() => setSection("menu")} />
  </View>;
  return <View testID={`gittree-workflow-${repository.id}`} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    {renderHeader ? renderHeader(toolbar) : toolbar}
    <View style={{ display: collapsed ? "none" : "flex" }}>
    <View testID={`gittree-commit-controls-${repository.id}`} style={{ gap: 8, paddingLeft: 20, paddingRight: 8, paddingTop: 8, paddingBottom: 6 }}>
    <TextInput testID={`gittree-commit-message-${repository.id}`} accessibilityLabel={t.message} accessibilityHint={hasIndex ? t.stagedOnly : t.smartCommit} placeholder={t.message} placeholderTextColor={colors.foregroundMuted} multiline editable={!busy} value={message} onFocus={onSelectGraph} onPressIn={onSelectGraph} onChangeText={setMessage} style={{ ...fieldStyle, height: 48, minHeight: 48, maxHeight: 48, textAlignVertical: "top" }} />
    <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: colors.accent, borderRadius: 4 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={t.commit} disabled={busy || !available || !repository.status || !message.trim()} onPress={() => void prepare({ kind: "commit", message })} style={{ flex: 1, minHeight: touch ? 44 : 30, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, opacity: busy || !ready || !message.trim() ? 0.4 : 1 }}><Icon name="Check" size={16} color={colors.accentForeground} /><Text style={{ ...text, color: colors.accentForeground }}>{t.commit}</Text></Pressable>
      <ActionMenu colors={colors} touch={touch} label={t.commitOptions} disabled={busy || !available || !repository.status || !message.trim()} items={[
        { label: t.commit, onPress: () => void prepare({ kind: "commit", message }) },
        { label: t.commitAmend, onPress: () => void prepare({ kind: "amend", message }), disabled: !repository.status?.head },
        { label: t.commitPush, onPress: () => void prepareCommit("push") },
        { label: t.commitSync, onPress: () => void prepareCommit("sync") },
      ]} />
    </View>
    <LogNotice error={catalogError || error} colors={colors} language={language} />
    <JobInteraction job={job} colors={colors} language={language} repositoryPath={repository.path} compact touch={touch} />
    {retryRemote ? button(t.retryRemote, () => void prepare(retryRemote, retryRemote.kind === "publish")) : null}
    {operationButtons()}
    {conflicts.length ? <Pressable accessibilityRole="button" onPress={() => setSection("integration")} style={{ minHeight: height, justifyContent: "center" }}><Text style={{ ...text, color: colors.statusWarning }}>{t.conflicts} · {conflicts.length}</Text></Pressable> : null}
    </View>
    <View style={{ paddingLeft: 20, paddingBottom: 12 }}>{children}</View>
    </View>

    <Modal title={section ? sectionTitles[section] : t.more} icon={<Icon name="GitBranch" size={18} color={colors.foreground} />} open={section !== null} onOpenChange={open => { if (!open && !busy) setSection(null); }}>
      <Modal.Content contentContainerStyle={{ padding: 16, gap: 10 }}>
        <View testID={`gittree-workflow-menu-${repository.id}`} style={{ gap: 10 }}>
          {section !== "menu" ? <Pressable accessibilityRole="button" accessibilityLabel={t.back} onPress={() => setSection("menu")} style={{ minHeight: height, ...row }}><Icon name="ArrowLeft" size={15} color={colors.foregroundMuted} /><Text style={muted}>{t.back}</Text></Pressable> : null}
          {section === "menu" ? <>{([
            ["branches", "GitBranch", t.branches], ["stash", "Archive", t.stash], ["integration", "GitMerge", t.integrationMenu], ["remotes", "ArrowDownUp", t.remoteOperations], ["commit", "GitCommitHorizontal", t.commitOptions],
          ] as const).map(([destination, icon, label]) => <Pressable key={destination} accessibilityRole="button" accessibilityLabel={label} onPress={() => setSection(destination)} style={{ ...buttonStyle, ...row, paddingHorizontal: 10 }}><Icon name={icon} size={16} color={colors.foregroundMuted} /><Text style={{ ...text, flex: 1 }}>{label}</Text><Icon name="ChevronRight" size={14} color={colors.foregroundMuted} /></Pressable>)}<View style={row}>{button(catalog?.upstream ? t.syncShort : t.publishShort, sync)}{button(t.actions.fetch, () => void prepare({ kind: "fetch" }), !catalog?.remotes.length)}<Pressable accessibilityRole="button" disabled={busy || loading} style={buttonStyle} onPress={() => { setSection(null); refresh(); }}><Text style={text}>{t.refresh}</Text></Pressable></View></> : null}

          {section === "commit" ? <>
            <Text style={muted}>{hasIndex ? t.stagedOnly : t.smartCommit}</Text>
            <Text style={muted}>{t.amendWarning}</Text>
            {button(t.amend, () => void prepare({ kind: "amend", message }), !catalog?.head || !message.trim())}
          </> : null}

          {section === "branches" && catalog ? <>
            {branchChoices()}
            <View style={row}>
              {button(t.actions["branch.switch"], () => { if (selectedLocal) void prepare({ kind: "branch.switch", branch: selectedLocal.name, expectedOid: selectedLocal.oid }); }, !selectedLocal || selectedLocal.current)}
              {button(t.actions["branch.delete"], () => { if (selectedLocal) void prepare({ kind: "branch.delete", branch: selectedLocal.name, expectedOid: selectedLocal.oid }, true); }, !selectedLocal || selectedLocal.current)}
            </View>
            <TextInput accessibilityLabel={t.renameBranch} placeholder={t.renameBranch} placeholderTextColor={colors.foregroundMuted} editable={!busy} value={renamedBranch} onChangeText={setRenamedBranch} style={fieldStyle} />
            {button(t.actions["branch.rename"], () => { if (selectedLocal) void prepare({ kind: "branch.rename", branch: selectedLocal.name, name: renamedBranch, expectedOid: selectedLocal.oid }); }, !selectedLocal || !renamedBranch)}
            <TextInput accessibilityLabel={t.newBranch} placeholder={t.newBranch} placeholderTextColor={colors.foregroundMuted} editable={!busy} value={newBranchName} onChangeText={setNewBranchName} style={fieldStyle} />
            <Text selectable numberOfLines={1} style={muted}>{catalog.head ? `${t.startAtHead}: ${catalog.head}` : t.needHead}</Text>
            {checkbox(t.checkoutNew, checkoutNew, () => setCheckoutNew(value => !value))}
            {button(t.actions["branch.create"], () => { if (catalog.head) void prepare({ kind: "branch.create", name: newBranchName, startOid: catalog.head, expectedHead: catalog.head, checkout: checkoutNew }); }, !catalog.head || !newBranchName)}
          </> : null}

          {section === "stash" && catalog ? <>
            <TextInput accessibilityLabel={t.stashMessage} placeholder={t.stashMessage} placeholderTextColor={colors.foregroundMuted} editable={!busy} value={stashMessage} onChangeText={setStashMessage} style={fieldStyle} />
            {checkbox(t.includeUntracked, includeUntracked, () => setIncludeUntracked(value => !value))}
            {button(t.actions["stash.save"], () => void prepare({ kind: "stash.save", message: stashMessage, includeUntracked }))}
            {catalog.stashes.length ? catalog.stashes.map(stash => <Pressable key={`${stash.selector}:${stash.oid}`} accessibilityRole="radio" aria-checked={stashOid === stash.oid} accessibilityLabel={`${stash.selector}: ${stash.subject}`} accessibilityState={{ checked: stashOid === stash.oid, disabled: busy }} disabled={busy} style={{ ...buttonStyle, gap: 2, borderColor: stashOid === stash.oid ? colors.accent : colors.border }} onPress={() => setStashOid(stash.oid)}><Text style={text}>{stash.selector}: {stash.subject}</Text><Text selectable numberOfLines={1} style={{ ...muted, fontSize: 10 }}>{stash.oid}</Text></Pressable>) : <Text style={muted}>{t.noStashes}</Text>}
            <Text style={muted}>{t.keepStash}</Text>
            {checkbox(t.restoreIndex, restoreIndex, () => setRestoreIndex(value => !value))}
            <View style={row}>
              {button(t.actions["stash.restore"], () => { if (selectedStash) void prepare({ kind: "stash.restore", selector: selectedStash.selector, oid: selectedStash.oid, listToken: catalog.stashToken, restoreIndex }); }, !selectedStash)}
              {button(t.actions["stash.drop"], () => { if (selectedStash) void prepare({ kind: "stash.drop", selector: selectedStash.selector, oid: selectedStash.oid, listToken: catalog.stashToken }, true); }, !selectedStash)}
            </View>
          </> : null}

          {section === "integration" && catalog ? <>
            {operationButtons()}
            {conflicts.length ? <><Text style={muted}>{t.resolveFirst}</Text>{conflicts.map(path => <Pressable key={path} accessibilityRole="button" accessibilityLabel={`${t.editConflict}: ${path}`} disabled={busy} style={buttonStyle} onPress={() => { setSection(null); onOpenConflict(path); }}><Text style={text}>{path}</Text></Pressable>)}</> : null}
            {branchChoices()}
            <View style={row}>
              {button(t.actions.merge, () => { if (selectedBranch) void prepare({ kind: "merge", commitOid: selectedBranch.oid }); }, !selectedBranch)}
              {button(t.actions.rebase, () => { if (selectedBranch) void prepare({ kind: "rebase", upstreamOid: selectedBranch.oid }); }, !selectedBranch)}
            </View>
            <TextInput accessibilityLabel={t.commitOid} placeholder={t.commitOid} placeholderTextColor={colors.foregroundMuted} autoCapitalize="none" editable={!busy} value={cherryPickOid} onChangeText={setCherryPickOid} style={fieldStyle} />
            <TextInput accessibilityLabel={t.mainline} placeholder={t.mainline} placeholderTextColor={colors.foregroundMuted} keyboardType="number-pad" editable={!busy} value={mainline} onChangeText={setMainline} style={fieldStyle} />
            {button(t.actions["cherry-pick"], () => void prepare({ kind: "cherry-pick", commitOid: cherryPickOid, ...(mainline ? { mainline: Number(mainline) } : {}) }), !/^[a-f\d]{40}(?:[a-f\d]{24})?$/.test(cherryPickOid) || !!mainline && (!Number.isSafeInteger(Number(mainline)) || Number(mainline) < 1))}
          </> : null}

          {section === "remotes" && catalog ? <>
            <Text selectable style={muted}>{t.upstream}: {catalog.upstream ?? t.noUpstream}</Text>
            <Text style={muted}>{t.pullConfig}: {catalog.pull.mode === "unspecified" ? t.unspecified : catalog.pull.mode}{catalog.pull.ff ? ` · ff=${catalog.pull.ff}` : ""}{catalog.pull.autostash ? ` · ${t.autoStash}` : ""}</Text>
            {catalog.remotes.length ? remoteChoices() : <Text style={muted}>{t.noRemotes}</Text>}
            <View style={row}>
              {button(t.actions.fetch, () => void prepare({ kind: "fetch", ...(selectedRemote ? { remote: selectedRemote.name } : {}) }), !catalog.remotes.length)}
              {button(t.actions.pull, () => void prepare({ kind: "pull" }), !catalog.upstream)}
              {button(t.actions.push, () => void prepare({ kind: "push" }), !catalog.upstream)}
              {button(t.actions.sync, () => void prepare({ kind: "sync" }), !catalog.upstream)}
            </View>
            {!catalog.upstream && catalog.branch ? <>
              <Text style={text}>{t.localBranch}: {catalog.branch}</Text>
              <TextInput accessibilityLabel={t.remoteBranch} placeholder={t.remoteBranch} placeholderTextColor={colors.foregroundMuted} editable={!busy} value={remoteBranch} onChangeText={setRemoteBranch} style={fieldStyle} />
              {button(pendingAfter ? pendingAfter === "push" ? t.commitPush : t.commitSync : t.publish, () => { if (selectedRemote && catalog.branch) { const after = pendingAfter; setPendingAfter(null); void prepare(after ? { kind: "commit", message, after, publish: { remote: selectedRemote.name, remoteBranch } } : { kind: "publish", remote: selectedRemote.name, localBranch: catalog.branch, remoteBranch }, true); } }, !selectedRemote || !remoteBranch)}
            </> : null}
          </> : null}
        </View>
      </Modal.Content>
    </Modal>

    {review ? <ConfirmDialog colors={colors} title={t.review} confirmLabel={t.confirm} cancelLabel={t.cancel} onConfirm={confirm} onCancel={() => setReview(null)} busy={busy} disabled={!ready || readyCatalog.current !== catalog || !!review.blockers.length} testID={`gittree-workflow-review-${repository.id}`}>
          <Text selectable style={muted}>{repository.path}</Text>
          <Text style={{ ...text, fontWeight: "600" }}>{actionName(review.action)}</Text>
          <Text selectable style={text}>{reviewDetails(review.action)}</Text>
          <Text selectable style={muted}>{t.branch}: {review.branch ?? t.detached} · {t.head}: {review.head ?? t.noHead}</Text>
          {review.confirmations.includes("stage-all") ? <Text style={{ color: colors.statusWarning }}>{t.smartCommit}</Text> : null}
          {review.confirmations.includes("amend") ? <Text style={{ color: colors.statusWarning }}>{t.amendWarning}</Text> : null}
          {review.action.kind === "branch.delete" ? <Text style={{ color: colors.statusWarning }}>{t.deleteBranchWarning}</Text> : null}
          {review.action.kind === "stash.drop" ? <Text style={{ color: colors.statusWarning }}>{t.dropStashWarning}</Text> : null}
          {review.action.kind === "abort" ? <Text style={{ color: colors.statusWarning }}>{t.abortWarning}</Text> : null}
          {review.blockers.length ? <View accessibilityRole="alert"><Text style={{ color: colors.statusDanger }}>{t.blockers}</Text>{review.blockers.map((blocker, index) => <Text selectable key={index} style={{ color: colors.statusDanger }}>{blocker}</Text>)}</View> : null}
          {review.warnings.length ? <View><Text style={text}>{t.warnings}</Text>{review.warnings.map((warning, index) => <Text selectable key={index} style={muted}>{warning}</Text>)}</View> : null}
          <Text style={{ ...text, fontWeight: "600" }}>{review.stageAll ? t.stageAll : t.scope}</Text>
          {review.paths.length ? review.paths.map(path => <Text selectable key={path} style={text}>{path}</Text>) : <Text style={muted}>{t.noPaths}</Text>}
    </ConfirmDialog> : null}
  </View>;
}
