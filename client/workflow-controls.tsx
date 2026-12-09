import { GitValue } from "./git-value.tsx";
import { useGitTreeTranslation, workflowActionLabel } from "./i18n/index.ts";
import { FeedbackButton, hasVisibleFocus, textButtonStyle } from "./button.tsx";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import type { Change, Repository } from "../shared/discovery.ts";
import { previewSchema } from "../shared/workflow-data.ts";
import type { WorkflowAction, WorkflowCatalog, WorkflowPreview, WorkflowResult } from "../shared/workflow-data.ts";
import { workflowPreviewRpc, workflowRunRpc } from "../shared/workflows.ts";
import { JobInteraction } from "./job-interaction.tsx";
import { useTrackedJob } from "./use-job.ts";
import { changeRowIndent } from "./change-row.tsx";
import { ScmIconButton } from "./scm-controls.tsx";
import { ActionMenu } from "./action-menu.tsx";
import { refreshRepositoryRpc } from "../shared/rpc.ts";
import { useWorkflowCatalog } from "./use-workflow-catalog.ts";
import { useSessionState } from "./session-context.tsx";
import { IssueDetails, useDiagnostic, LogNotice } from "./diagnostics.tsx";
import { SaveStashDialog, ManageStashesDialog } from "./stash-dialog.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { BranchesDialog } from "./branches-dialog.tsx";
import { useTooltip, useTooltipDismiss } from "./tooltip.tsx";

export interface WorkflowControlsProps {
  workspaceId: string;
  repository: Repository;
  colors: PluginTheme["colors"];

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
type Section = "commit" | "branches" | "stashSave" | "stashManage" | "integration" | "remotes";
const hasStaged = (change: Change) => change.kind !== "conflict" && change.kind !== "untracked" && ![".", "?", " "].includes(change.indexStatus);

export function WorkflowControls({ workspaceId, repository, colors, touch = false, available = true, onOpenConflict, onSelectGraph, renderHeader, collapsed = false, visible = true, onDetail, children }: WorkflowControlsProps) {
  const { t: translate } = useGitTreeTranslation();

  const refreshRepo = useRpc(refreshRepositoryRpc);
  const preview = useRpc(workflowPreviewRpc);
  const runWorkflow = useRpc(workflowRunRpc);
  const job = useTrackedJob(`workflow:${repository.id}`, { key: "gitWorkflow" }, repository.path);
  const trackedPlan = useMemo(() => previewSchema.safeParse(job.metadata).data, [job.metadata]);
  const localCommit = trackedPlan?.action.kind === "commit" && trackedPlan.action.after === undefined;
  const [message, setMessage] = useSessionState(`commit-message:${repository.id}`, "");
  const [width, setWidth] = useState(380);
  const [pendingAfter, setPendingAfter] = useState<"push" | "sync" | null>(null);
  const [retryRemote, setRetryRemote] = useState<WorkflowAction | null>(null);
  const [section, setSection] = useState<Section | null>(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [branchRef, setBranchRef] = useState("");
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
  useEffect(() => {
    if (job.connectionError && activeAction === "stash.drop") setSection(current => current === "stashManage" ? null : current);
  }, [job.connectionError, activeAction]);
  const menuActive = dropdownOpen || section !== null || review !== null;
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
    if (!trackedPlan) return;
    const committed = !!value.committedOid || value.steps.some(step => step.name === "commit" && step.state === "succeeded");
    if (committed || value.state === "succeeded" && trackedPlan.action.kind === "amend" && !trackedPlan.action.reuseMessage) setMessage("");
    if (committed && value.state !== "succeeded" && trackedPlan.action.kind === "commit" && trackedPlan.action.after) {
      const action = trackedPlan.action;
      setRetryRemote(action.publish ? { kind: "publish", remote: action.publish.remote, localBranch: trackedPlan.branch!, remoteBranch: action.publish.remoteBranch } : action.after === "sync" && !value.steps.some(step => step.name === "pull" && step.state === "succeeded") ? { kind: "sync" } : { kind: "push" });
    }
  }, [job.snapshot, job.busy, trackedPlan]);

  const execute = async (plan: ReviewedOperation, confirmed: boolean) => {
    if (plan.action.kind !== "stash.drop") setSection(null);
    setReview(null); setError(null); setResult(null); setActiveAction(plan.action.kind);
    try {
      const completed = await job.run(() => runWorkflow({ ...input, previewId: plan.previewId, confirmed }), plan, { ...input, previewId: plan.previewId });
      if (!mounted.current) return;
      if (completed.result?.type !== "workflow") throw new Error(completed.error ?? "Git operation ended without a workflow result. Refresh to inspect the repository.");
      const value = completed.result.result;
      setResult(value);
      const committed = !!value.committedOid || value.steps.some(step => step.name === "commit" && step.state === "succeeded");
      if ((value.state === "succeeded" && (plan.action.kind === "commit" || plan.action.kind === "amend" && !plan.action.reuseMessage)) || committed) setMessage("");
      if (committed && value.state !== "succeeded" && plan.action.kind === "commit" && plan.action.after) {
        const action = plan.action;
        setRetryRemote(action.publish ? { kind: "publish", remote: action.publish.remote, localBranch: plan.branch!, remoteBranch: action.publish.remoteBranch } : action.after === "sync" && !value.steps.some(step => step.name === "pull" && step.state === "succeeded") ? { kind: "sync" } : { kind: "push" });
      }
      if (plan.action.kind === "stash.drop" && value.state !== "succeeded") setSection(null);
      if (value.error || completed.error) setError(value.error ?? completed.error ?? null);
    } catch (reason) {
      if (mounted.current) {
        if (plan.action.kind === "stash.drop") setSection(null);
        setError(String(reason instanceof Error ? reason.message : reason));
      }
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
        if (action.kind !== "stash.drop" && section !== "branches") setSection(null);
        setReview(plan); setPreparing(false); locked.current = false;
      } else {
        await execute(plan, false);
      }
    } catch (reason) {
      if (mounted.current) { const message = String(reason instanceof Error ? reason.message : reason); setSection(null); setError(message); setReadError(message); setPreparing(false); }
      locked.current = false;
    }
  };

  const reviewAction = review?.action;
  const staleStash = (reviewAction?.kind === "stash.drop" || reviewAction?.kind === "stash.restore") && reviewAction.listToken !== catalog?.stashToken;
  const confirm = () => {
    if (!review || staleStash || review.blockers.length || locked.current || busy || !ready || readyCatalog.current !== catalog) return;
    locked.current = true; setPreparing(true);
    void execute(review, true);
  };
  const prepareCommit = (after: "push" | "sync") => {
    void catalogQuery.load().then(value => {
      if (!value.upstream) { setPendingAfter(after); setSection("remotes"); return; }
      void prepare({ kind: "commit", message, after });
    }).catch(reason => setError(String(reason instanceof Error ? reason.message : reason)));
  };

  useDiagnostic(readError || catalogError, "gitWorkflow", repository.path);
  const selectedBranch = catalog?.branches.find((branch) => branch.ref === branchRef);
  const selectedRemote = catalog?.remotes.find((remote) => remote.name === remoteName);
  const status = repository.status ?? catalog?.status;
  const branchName = status?.branch ?? translate("workflow.detached");
  const branchTip = useTooltip(branchName);
  const dismissTooltip = useTooltipDismiss();
  const openSection = (key: Section) => { dismissTooltip?.(); setSection(key); };
  const conflicts = status?.changes.filter(change => change.kind === "conflict").map(change => change.path) ?? [];
  const operation = status?.operation;
  const hasIndex = status?.changes.some(hasStaged) ?? false;
  const hasMessage = !!message.trim();
  const text = { color: colors.foreground, fontSize: 12 };
  const muted = { color: colors.foregroundMuted, fontSize: 12 };
  const height = touch ? 44 : 26;
  const buttonStyle = textButtonStyle(colors, touch);
  const fieldStyle = { ...text, minHeight: height, borderWidth: 1, borderColor: colors.border, borderRadius: 4, paddingHorizontal: 8, paddingVertical: touch ? 10 : 5 };
  const row = { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6, alignItems: "center" as const };
  const button = (label: string, action: () => void, disabled = false, primary = false) => <FeedbackButton colors={colors} primary={primary} key={label} accessibilityRole="button" disabled={busy || !ready || disabled} style={{ ...buttonStyle, opacity: busy || !ready || disabled ? 0.45 : 1, backgroundColor: primary ? colors.accent : colors.surface1 }} onPress={action}><Text style={{ ...text, color: primary ? colors.accentForeground : colors.foreground }}>{label}</Text></FeedbackButton>;
  const actionName = (action: WorkflowAction) => action.kind === "amend" && action.reuseMessage ? translate("workflow.commitAmendReuse") : action.kind === "commit" && action.after ? action.after === "push" ? translate("workflow.commitPush") : translate("workflow.commitSync") : (workflowActionLabel(translate, action.kind) ?? action.kind);
  const sectionTitles = { commit: translate("workflow.commitOptions"), branches: translate("workflow.branches"), stashSave: translate("workflowControls.saveStash"), stashManage: translate("workflowControls.manageStashes"), integration: translate("workflow.integrationMenu"), remotes: translate("workflow.remoteOperations") };
  const branchChoices = () => catalog?.branches.length ? catalog.branches.map((branch) => <FeedbackButton colors={colors} key={branch.ref} accessibilityRole="radio" aria-checked={branchRef === branch.ref} accessibilityLabel={`${branch.name}${branch.remote ? ` (${translate("workflow.remoteRef")})` : ""}`} accessibilityState={{ checked: branchRef === branch.ref, disabled: busy }} disabled={busy} style={{ ...buttonStyle, gap: 2, flexDirection: "column", alignItems: "flex-start" }} onPress={() => setBranchRef(branch.ref)}>
    <View style={row}><Icon name="GitBranch" size={14} color={colors.foregroundMuted} /><Text style={{ ...text, color: branchRef === branch.ref ? colors.accent : colors.foreground }}>{branch.name}{branch.current ? ` (${translate("workflow.current")})` : ""}{branch.remote ? ` (${translate("workflow.remoteRef")})` : ""}</Text></View><Text selectable numberOfLines={1} style={{ ...muted, fontSize: 10 }}>{branch.oid}</Text>
  </FeedbackButton>) : <Text style={muted}>{translate("workflow.noBranches")}</Text>;
  const remoteChoices = () => <View style={row}>{catalog?.remotes.map((remote) => <FeedbackButton colors={colors} key={remote.name} accessibilityRole="radio" accessibilityLabel={remote.name} aria-checked={remoteName === remote.name} accessibilityState={{ checked: remoteName === remote.name, disabled: busy }} disabled={busy} style={{ ...buttonStyle, borderColor: colors.border }} onPress={() => setRemoteName(remote.name)}><Text style={{ ...text, color: remoteName === remote.name ? colors.accent : colors.foreground }}>{remote.name}</Text></FeedbackButton>)}</View>;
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
      case "commit": return `${action.message}${action.publish ? `\n${translate("workflow.publishShort")}: ${action.publish.remote}/${action.publish.remoteBranch}` : ""}`;
      case "amend": return action.reuseMessage ? translate("workflow.reuseHeadMessage") : action.message;
      case "stash.save": return action.message;
      default: return catalog?.upstream ?? "";
    }
  };
  const operationButtons = () => operation ? <View style={row}>
    <Text style={muted}>{operation}</Text>
    {button(translate("workflow.actions.continue"), () => void prepare({ kind: "continue", operation }), !!conflicts.length)}
    {button(translate("workflow.actions.abort"), () => void prepare({ kind: "abort", operation }, true))}
  </View> : null;

  const refresh = () => { void refreshRepo(input).catch(reason => setReadError(String(reason instanceof Error ? reason.message : reason))); };
  const sync = () => { void catalogQuery.load().then(value => value.upstream ? void prepare({ kind: "sync" }) : setSection("remotes")).catch(reason => setError(String(reason instanceof Error ? reason.message : reason))); };
  const toolbar = <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 0 }}>
    <View ref={branchTip.anchor} collapsable={false}
      onPointerEnter={event => { if (event.nativeEvent.pointerType !== "touch") branchTip.show(); }} onPointerLeave={branchTip.hide}>
      <FeedbackButton colors={colors} accessibilityRole="button" accessibilityLabel={translate("workflow.openBranches")} accessibilityHint={branchName}
        onFocus={event => { if (hasVisibleFocus(event.currentTarget)) branchTip.show(); }} onBlur={branchTip.hide}
        disabled={busy || !available} onPress={() => openSection("branches")} style={{ minHeight: touch ? 44 : 24, maxWidth: width < 460 ? 76 : 140, flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 4 }}>
        <Icon name="GitBranch" size={14} color={colors.foregroundMuted} /><Text numberOfLines={1} style={{ ...muted, flexShrink: 1, fontSize: 11 }}>{branchName}{status?.changes.length ? "*" : ""}</Text>
      </FeedbackButton>
    </View>
    {width >= 360 ? <ScmIconButton colors={colors} icon={repository.status?.upstream ? "ArrowDownUp" : "CloudUpload"} label={repository.status?.upstream ? translate("workflow.syncShort") : translate("workflow.publishShort")} touch={touch} disabled={busy || !available} onPress={sync} /> : null}
    {width >= 550 ? <ScmIconButton colors={colors} icon="Download" label={translate("workflow.actions.fetch")} touch={touch} disabled={busy || !available} onPress={() => void prepare({ kind: "fetch" })} /> : null}
    {width >= 550 && collapsed && hasMessage ? <ScmIconButton colors={colors} icon="GitCommitHorizontal" label={translate("workflow.commit")} touch={touch} disabled={busy || !available || !repository.status} onPress={() => void prepare({ kind: "commit", message })} /> : null}
    {width >= 460 ? <ScmIconButton colors={colors} icon="RefreshCw" label={translate("workflow.refresh")} touch={touch} disabled={busy || loading} onPress={refresh} /> : null}
    <ActionMenu colors={colors} label={translate("workflow.more")} touch={touch} ellipsis disabled={busy || !available} onOpenChange={setDropdownOpen} items={[
      ...(["branches", "stashSave", "stashManage", "integration", "remotes", "commit"] as const).map(key => ({ label: sectionTitles[key], onPress: () => openSection(key) })),
      { label: status?.upstream ? translate("workflow.syncShort") : translate("workflow.publishShort"), onPress: sync, disabled: busy || !available, divider: true },
      { label: translate("workflow.actions.fetch"), onPress: () => void prepare({ kind: "fetch" }), disabled: !ready || !catalog?.remotes.length },
      { label: translate("workflow.refresh"), onPress: refresh, disabled: busy || loading },
    ]} />
  </View>;
  const dialogProps = { colors, repositoryName: repository.path.split("/").filter(Boolean).at(-1) ?? repository.path,
    testID: `gittree-workflow-menu-${repository.id}`, busy, ready, onClose: () => setSection(null) };
  const stashProps = { ...dialogProps,
    onAction: (action: WorkflowAction) => void prepare(action, action.kind === "stash.drop") };
  return <View testID={`gittree-workflow-${repository.id}`} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    {renderHeader ? renderHeader(toolbar) : toolbar}
    <View style={{ display: collapsed ? "none" : "flex" }}>
    <View testID={`gittree-commit-controls-${repository.id}`} style={{ gap: 8, paddingLeft: changeRowIndent(1), paddingRight: 8, paddingTop: 8, paddingBottom: 6 }}>
    <TextInput testID={`gittree-commit-message-${repository.id}`} accessibilityLabel={translate("workflow.message")} accessibilityHint={hasIndex ? translate("workflow.stagedOnly") : translate("workflow.smartCommit")} placeholder={translate("workflow.message")} placeholderTextColor={colors.foregroundMuted} multiline editable={!busy} value={message} onFocus={onSelectGraph} onPressIn={onSelectGraph} onChangeText={setMessage} style={{ ...fieldStyle, height: 48, minHeight: 48, maxHeight: 48, textAlignVertical: "top" }} />
    <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: colors.accent, borderRadius: 4 }}>
      <FeedbackButton colors={colors} primary accessibilityRole="button" accessibilityLabel={translate("workflow.commit")} disabled={busy || !available || !repository.status || !hasMessage} onPress={() => void prepare({ kind: "commit", message })} style={{ flex: 1, minHeight: touch ? 44 : 30, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, opacity: busy || !available || !repository.status || !hasMessage ? 0.4 : 1 }}><Icon name="GitCommitHorizontal" size={16} color={colors.accentForeground} /><Text style={{ ...text, color: colors.accentForeground }}>{translate("workflow.commit")}</Text></FeedbackButton>
      <ActionMenu colors={colors} touch={touch} label={translate("workflow.commitOptions")} disabled={busy || !available || !repository.status} items={[
        { label: translate("workflow.commit"), onPress: () => void prepare({ kind: "commit", message }), disabled: !hasMessage },
        { label: translate("workflow.commitAmend"), onPress: () => void prepare({ kind: "amend", message }), disabled: !repository.status?.head || !hasMessage },
        { label: translate("workflow.commitAmendReuse"), onPress: () => void prepare({ kind: "amend", reuseMessage: true }), disabled: !repository.status?.head },
        { label: translate("workflow.commitPush"), onPress: () => void prepareCommit("push"), disabled: !hasMessage },
        { label: translate("workflow.commitSync"), onPress: () => void prepareCommit("sync"), disabled: !hasMessage },
      ]} />
    </View>
    <LogNotice error={catalogError || error} colors={colors} />
    <JobInteraction job={job} colors={colors} repositoryPath={repository.path} compact touch={touch} showCancel={!localCommit} />
    {retryRemote ? button(translate("workflow.retryRemote"), () => void prepare(retryRemote, retryRemote.kind === "publish")) : null}
    {operationButtons()}
    {conflicts.length ? <FeedbackButton colors={colors} accessibilityRole="button" onPress={() => setSection("integration")} style={{ minHeight: height, justifyContent: "center" }}><Text style={{ ...text, color: colors.statusWarning }}>{translate("quantities.conflictedFiles", { count: conflicts.length })}</Text></FeedbackButton> : null}
    </View>
    <View style={{ paddingBottom: 12 }}>{children}</View>
    </View>

    <Modal title={section ? sectionTitles[section] : translate("workflow.more")} icon={<Icon name="GitBranch" size={18} color={colors.foreground} />} open={section === "commit" || section === "integration" || section === "remotes"} onOpenChange={open => { if (!open && !busy) setSection(null); }}>
      <Modal.Content contentContainerStyle={{ padding: 16, gap: 10 }}>
        <View testID={`gittree-workflow-menu-${repository.id}`} style={{ gap: 10 }}>
          {section === "commit" ? <>
            <Text style={muted}>{hasIndex ? translate("workflow.stagedOnly") : translate("workflow.smartCommit")}</Text>
            <Text style={muted}>{translate("workflow.amendWarning")}</Text>
            {button(translate("workflow.amend"), () => void prepare({ kind: "amend", message }), !catalog?.head || !message.trim())}
            {button(translate("workflow.commitAmendReuse"), () => void prepare({ kind: "amend", reuseMessage: true }), !catalog?.head)}
          </> : null}

          {section === "integration" && catalog ? <>
            {operationButtons()}
            {conflicts.length ? <><Text style={muted}>{translate("workflow.resolveFirst")}</Text>{conflicts.map(path => <FeedbackButton colors={colors} variant="navigation" key={path} accessibilityRole="button" accessibilityLabel={`${translate("workflow.editConflict")}: ${path}`} disabled={busy} style={buttonStyle} onPress={() => { setSection(null); onOpenConflict(path); }}><Text style={text}>{path}</Text></FeedbackButton>)}</> : null}
            {branchChoices()}
            <View style={row}>
              {button(translate("workflow.actions.merge"), () => { if (selectedBranch) void prepare({ kind: "merge", commitOid: selectedBranch.oid }); }, !selectedBranch)}
              {button(translate("workflow.actions.rebase"), () => { if (selectedBranch) void prepare({ kind: "rebase", upstreamOid: selectedBranch.oid }); }, !selectedBranch)}
            </View>
            <TextInput accessibilityLabel={translate("workflow.commitOid")} placeholder={translate("workflow.commitOid")} placeholderTextColor={colors.foregroundMuted} autoCapitalize="none" editable={!busy} value={cherryPickOid} onChangeText={setCherryPickOid} style={fieldStyle} />
            <TextInput accessibilityLabel={translate("workflow.mainline")} placeholder={translate("workflow.mainline")} placeholderTextColor={colors.foregroundMuted} keyboardType="number-pad" editable={!busy} value={mainline} onChangeText={setMainline} style={fieldStyle} />
            {button(translate("workflow.actions.cherry-pick"), () => void prepare({ kind: "cherry-pick", commitOid: cherryPickOid, ...(mainline ? { mainline: Number(mainline) } : {}) }), !/^[a-f\d]{40}(?:[a-f\d]{24})?$/.test(cherryPickOid) || !!mainline && (!Number.isSafeInteger(Number(mainline)) || Number(mainline) < 1))}
          </> : null}

          {section === "remotes" && catalog ? <>
            <Text selectable style={muted}>{translate("workflow.upstream")}: {catalog.upstream ?? translate("workflow.noUpstream")}</Text>
            <Text style={muted}>{translate("workflow.pullConfig")}: {catalog.pull.mode === "unspecified" ? translate("workflow.unspecified") : catalog.pull.mode}{catalog.pull.ff ? ` · ff=${catalog.pull.ff}` : ""}{catalog.pull.autostash ? ` · ${translate("workflow.autoStash")}` : ""}</Text>
            {catalog.remotes.length ? remoteChoices() : <Text style={muted}>{translate("workflow.noRemotes")}</Text>}
            <View style={row}>
              {button(translate("workflow.actions.fetch"), () => void prepare({ kind: "fetch", ...(selectedRemote ? { remote: selectedRemote.name } : {}) }), !catalog.remotes.length)}
              {button(translate("workflow.actions.pull"), () => void prepare({ kind: "pull" }), !catalog.upstream)}
              {button(translate("workflow.actions.push"), () => void prepare({ kind: "push" }), !catalog.upstream)}
              {button(translate("workflow.actions.sync"), () => void prepare({ kind: "sync" }), !catalog.upstream)}
            </View>
            {!catalog.upstream && catalog.branch ? <>
              <GitValue label={`${translate("workflow.localBranch")}:`} value={catalog.branch} style={text} />
              <TextInput accessibilityLabel={translate("workflow.remoteBranch")} placeholder={translate("workflow.remoteBranch")} placeholderTextColor={colors.foregroundMuted} editable={!busy} value={remoteBranch} onChangeText={setRemoteBranch} style={fieldStyle} />
              {button(pendingAfter ? pendingAfter === "push" ? translate("workflow.commitPush") : translate("workflow.commitSync") : translate("workflow.publish"), () => { if (selectedRemote && catalog.branch) { const after = pendingAfter; setPendingAfter(null); void prepare(after ? { kind: "commit", message, after, publish: { remote: selectedRemote.name, remoteBranch } } : { kind: "publish", remote: selectedRemote.name, localBranch: catalog.branch, remoteBranch }, true); } }, !selectedRemote || !remoteBranch)}
            </> : null}
          </> : null}
        </View>
      </Modal.Content>
    </Modal>

    {section === "branches" ? <BranchesDialog {...dialogProps} catalog={catalog} visible={!review} readError={catalogError} retry={() => { void catalogQuery.refresh().catch(() => {}); }}
      onAction={action => void prepare(action, action.kind === "branch.delete")} /> : null}
    {section === "stashSave" ? <SaveStashDialog {...stashProps} /> : null}
    {section === "stashManage" ? <ManageStashesDialog {...stashProps} catalog={catalog} readError={catalogError} retry={() => { void catalogQuery.refresh().catch(() => {}); }} visible={!review} running={job.busy} cancelJob={job.busy && job.canCancel ? () => void job.cancel() : undefined} /> : null}
    {review ? <ConfirmDialog colors={colors} title={translate("workflow.review")} confirmLabel={translate("workflow.confirm")} cancelLabel={translate("workflow.cancel")} onConfirm={confirm} onCancel={() => setReview(null)} busy={busy} disabled={!ready || staleStash || readyCatalog.current !== catalog || !!review.blockers.length} testID={`gittree-workflow-review-${repository.id}`}>
          <Text selectable style={muted}>{repository.path}</Text>
          <Text style={{ ...text, fontWeight: "600" }}>{actionName(review.action)}</Text>
          <Text selectable style={text}>{reviewDetails(review.action)}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <GitValue label={`${translate("workflow.branch")}:`} value={review.branch ?? translate("workflow.detached")} style={muted} />
            <GitValue label={`${translate("workflow.head")}:`} value={review.head ?? translate("workflow.noHead")} style={muted} />
          </View>
          {review.confirmations.includes("stage-all") ? <Text style={{ color: colors.statusWarning }}>{translate("workflow.smartCommit")}</Text> : null}
          {review.confirmations.includes("amend") ? <Text style={{ color: colors.statusWarning }}>{translate("workflow.amendWarning")}</Text> : null}
          {review.action.kind === "branch.delete" ? <Text style={{ color: colors.statusWarning }}>{translate("workflow.deleteBranchWarning")}</Text> : null}
          {review.action.kind === "stash.drop" ? <Text style={{ color: colors.statusWarning }}>{translate("workflow.dropStashWarning")}</Text> : null}
          {review.action.kind === "abort" ? <Text style={{ color: colors.statusWarning }}>{translate("workflow.abortWarning")}</Text> : null}
          {staleStash ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{translate("workflowControls.theStashListChangedSelectTheEntryAgain")}</Text> : null}
          {review.blockers.length ? <View accessibilityRole="alert"><Text style={{ color: colors.statusDanger }}>{translate("workflow.blockers")}</Text>{review.blockers.map((blocker, index) => <IssueDetails key={index} issue={review.blockerIssues?.[index] ?? undefined} fallback={blocker} diagnostic={review.blockerIssues?.[index]?.code === "FILE_BLOCKER" ? blocker : undefined} style={{ color: colors.statusDanger }} />)}</View> : null}
          {review.warnings.length ? <View><Text style={text}>{translate("workflow.warnings")}</Text>{review.warnings.map((warning, index) => <IssueDetails key={index} issue={review.warningIssues?.[index] ?? undefined} fallback={warning} style={muted} />)}</View> : null}
          <Text style={{ ...text, fontWeight: "600" }}>{review.stageAll ? translate("workflow.stageAll") : translate("workflow.scope")}</Text>
          {review.paths.length ? review.paths.map(path => <Text selectable key={path} style={text}>{path}</Text>) : <Text style={muted}>{translate("workflow.noPaths")}</Text>}
    </ConfirmDialog> : null}
  </View>;
}
