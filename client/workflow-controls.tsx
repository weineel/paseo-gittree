import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Change, Repository } from "../shared/discovery.ts";
import type { WorkflowAction, WorkflowCatalog, WorkflowPreview, WorkflowResult } from "../shared/workflow-data.ts";
import { catalogRpc, workflowPreviewRpc, workflowRunRpc } from "../shared/workflows.ts";
import { JobInteraction } from "./job-interaction.tsx";
import { useTrackedJob } from "./use-job.ts";
import { workflowChinese, workflowEnglish } from "./workflow-messages.ts";
import { ScmIconButton } from "./scm-controls.tsx";

export interface WorkflowControlsProps {
  workspaceId: string;
  repository: Repository;
  colors: PluginTheme["colors"];
  language: "en" | "zh-CN";
  touch?: boolean;
  available?: boolean;
  onOpenConflict(path: string): void;
}

type ReviewedOperation = WorkflowPreview & { previewId: string };
type Section = "menu" | "commit" | "branches" | "stash" | "integration" | "remotes";
const hasStaged = (change: Change) => change.kind !== "conflict" && change.kind !== "untracked" && ![".", "?", " "].includes(change.indexStatus);

export function WorkflowControls({ workspaceId, repository, colors, language, touch = false, available = true, onOpenConflict }: WorkflowControlsProps) {
  const t = language === "zh-CN" ? workflowChinese : workflowEnglish;
  const readCatalog = useRpc(catalogRpc);
  const preview = useRpc(workflowPreviewRpc);
  const runWorkflow = useRpc(workflowRunRpc);
  const job = useTrackedJob();
  const [catalog, setCatalog] = useState<WorkflowCatalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState("");
  const [section, setSection] = useState<Section | null>(null);
  const [details, setDetails] = useState(false);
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
  const [notices, setNotices] = useState<string[]>([]);
  const [result, setResult] = useState<WorkflowResult | null>(null);
  const [activeAction, setActiveAction] = useState<WorkflowAction["kind"] | null>(null);
  const locked = useRef(false);
  const mounted = useRef(true);
  const catalogEpoch = useRef(0);
  const readyCatalog = useRef<WorkflowCatalog | null>(null);
  const busy = preparing || job.busy;
  const ready = available && !!repository.status && !!catalog && !loading && !catalogError;
  const input = { workspaceId, repositoryId: repository.id };

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    // Discovery can deliver the identity before its first status/scope snapshot.
    // Keep this component and its drafts mounted while that read completes.
    if (!repository.status || !available) { readyCatalog.current = null; return; }
    let current = true;
    const request = ++catalogEpoch.current;
    let resolved: WorkflowCatalog | null = null;
    readyCatalog.current = null;
    setLoading(true);
    void readCatalog({ workspaceId, repositoryId: repository.id }).then((value) => {
      if (!current || request !== catalogEpoch.current) return;
      resolved = value;
      setCatalog(value); setCatalogError(null);
      setBranchRef((previous) => value.branches.some((branch) => branch.ref === previous) ? previous : value.branches.find((branch) => branch.current && !branch.remote)?.ref ?? "");
      setStashOid((previous) => value.stashes.some((stash) => stash.oid === previous) ? previous : "");
      setRemoteName((previous) => value.remotes.some((remote) => remote.name === previous) ? previous : "");
    }, (reason) => { if (current && request === catalogEpoch.current) setCatalogError(String(reason instanceof Error ? reason.message : reason)); })
      .finally(() => {
        if (current && request === catalogEpoch.current) { readyCatalog.current = resolved; setLoading(false); }
      });
    return () => { current = false; if (request === catalogEpoch.current) readyCatalog.current = null; };
  }, [readCatalog, workspaceId, repository, revision, available]);

  useEffect(() => { setRemoteBranch(catalog?.branch ?? ""); }, [catalog?.branch]);

  const execute = async (plan: ReviewedOperation, confirmed: boolean) => {
    setSection(null); setReview(null); setError(null); setResult(null); setActiveAction(plan.action.kind);
    try {
      const completed = await job.run(() => runWorkflow({ ...input, previewId: plan.previewId, confirmed }));
      if (!mounted.current) return;
      if (completed.result?.type !== "workflow") throw new Error(completed.error ?? "Git operation ended without a workflow result. Refresh to inspect the repository.");
      const value = completed.result.result;
      setResult(value);
      if (value.state === "succeeded" && (plan.action.kind === "commit" || plan.action.kind === "amend")) setMessage("");
      if (value.error || completed.error) { setError(value.error ?? completed.error ?? null); setDetails(true); }
    } catch (reason) {
      if (mounted.current) { setError(String(reason instanceof Error ? reason.message : reason)); setDetails(true); }
    } finally {
      // A completed operation invalidates the refs used by its old controls.
      // Block old event closures before unlocking, including any earlier read.
      readyCatalog.current = null;
      catalogEpoch.current++;
      if (mounted.current) setLoading(true);
      locked.current = false;
      if (mounted.current) { setPreparing(false); setRevision((value) => value + 1); }
    }
  };

  const prepare = async (action: WorkflowAction, forceReview = false) => {
    if (locked.current || busy || !ready || readyCatalog.current !== catalog) return;
    locked.current = true; setPreparing(true); setError(null); setResult(null); setNotices([]); setDetails(false); setActiveAction(action.kind);
    try {
      const plan = await preview({ ...input, action });
      if (!mounted.current) return;
      setNotices(plan.warnings);
      if (plan.blockers.length || plan.confirmations.length || forceReview) {
        setSection(null); setReview(plan); setPreparing(false); locked.current = false;
      } else {
        await execute(plan, false);
      }
    } catch (reason) {
      if (mounted.current) { setSection(null); setError(String(reason instanceof Error ? reason.message : reason)); setDetails(true); setPreparing(false); }
      locked.current = false;
    }
  };

  const confirm = () => {
    if (!review || review.blockers.length || locked.current || busy || !ready || readyCatalog.current !== catalog) return;
    locked.current = true; setPreparing(true);
    void execute(review, true);
  };

  const selectedBranch = catalog?.branches.find((branch) => branch.ref === branchRef);
  const selectedStash = catalog?.stashes.find((stash) => stash.oid === stashOid);
  const selectedRemote = catalog?.remotes.find((remote) => remote.name === remoteName);
  const selectedLocal = selectedBranch && !selectedBranch.remote ? selectedBranch : undefined;
  const status = catalog?.status ?? repository.status;
  const hasIndex = status?.changes.some(hasStaged) ?? false;
  const steps = result?.steps ?? [];
  const text = { color: colors.foreground, fontSize: 12 };
  const muted = { color: colors.foregroundMuted, fontSize: 12 };
  const height = touch ? 44 : 28;
  const buttonStyle = { minHeight: height, paddingHorizontal: 10, paddingVertical: touch ? 9 : 4, borderRadius: 4, borderWidth: 1, borderColor: colors.border, justifyContent: "center" as const };
  const fieldStyle = { ...text, minHeight: height, borderWidth: 1, borderColor: colors.border, borderRadius: 4, paddingHorizontal: 8, paddingVertical: touch ? 10 : 5 };
  const row = { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6, alignItems: "center" as const };
  const button = (label: string, action: () => void, disabled = false, primary = false) => <Pressable key={label} accessibilityRole="button" disabled={busy || !ready || disabled} style={{ ...buttonStyle, opacity: busy || !ready || disabled ? 0.45 : 1, backgroundColor: primary ? colors.accent : colors.surface1 }} onPress={action}><Text style={{ ...text, color: primary ? colors.accentForeground : colors.foreground }}>{label}</Text></Pressable>;
  const checkbox = (label: string, value: boolean, change: () => void) => <Pressable accessibilityRole="checkbox" aria-checked={value} accessibilityState={{ checked: value, disabled: busy }} disabled={busy} style={{ ...buttonStyle, ...row }} onPress={change}><Icon name={value ? "SquareCheck" : "Square"} size={15} color={colors.foregroundMuted} /><Text style={text}>{label}</Text></Pressable>;
  const actionName = (action: WorkflowAction) => t.actions[action.kind];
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
      case "commit": case "amend": return action.message;
      case "stash.save": return action.message;
      default: return catalog?.upstream ?? "";
    }
  };
  const operationButtons = () => catalog?.operation ? <View style={row}>
    <Text style={muted}>{catalog.operation}</Text>
    {button(t.actions.continue, () => { if (catalog.operation) void prepare({ kind: "continue", operation: catalog.operation }); }, !!catalog.conflicts.length)}
    {button(t.actions.abort, () => { if (catalog.operation) void prepare({ kind: "abort", operation: catalog.operation }, true); })}
  </View> : null;
  const visibleSteps = job.busy ? job.snapshot?.progress?.steps ?? [] : steps;
  const hasDetails = !!(catalogError || error || notices.length || visibleSteps.length);

  return <View testID={`gittree-workflow-${repository.id}`} style={{ gap: 4 }}>
    <TextInput testID={`gittree-commit-message-${repository.id}`} accessibilityLabel={t.message} accessibilityHint={hasIndex ? t.stagedOnly : t.smartCommit} placeholder={t.message} placeholderTextColor={colors.foregroundMuted} multiline editable={!busy} value={message} onChangeText={setMessage} style={{ ...fieldStyle, height: 48, minHeight: 48, maxHeight: 48, textAlignVertical: "top" }} />
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      {button(t.commit, () => void prepare({ kind: "commit", message }), !message.trim() || !catalog, true)}
      {catalog?.upstream ? button(t.syncShort, () => void prepare({ kind: "sync" })) : button(t.publishShort, () => setSection("remotes"), !catalog)}
      <View style={{ flex: 1 }} />
      <ScmIconButton colors={colors} icon="GitBranch" label={t.openBranches} touch={touch} disabled={busy || !ready} onPress={() => { if (readyCatalog.current === catalog) setSection("branches"); }} />
      <ScmIconButton colors={colors} icon="RefreshCw" label={t.refresh} touch={touch} disabled={busy || loading} onPress={() => { readyCatalog.current = null; catalogEpoch.current++; setLoading(true); setRevision(value => value + 1); }} />
      <ScmIconButton colors={colors} icon="Ellipsis" label={t.more} touch={touch} disabled={busy || !ready} onPress={() => { if (readyCatalog.current === catalog) setSection("menu"); }} />
    </View>
    {catalogError || error ? <Text accessibilityRole="alert" selectable numberOfLines={details ? undefined : 2} style={{ ...text, color: colors.statusDanger }}>{error ?? catalogError}</Text> : null}
    <JobInteraction job={job} colors={colors} language={language} repositoryPath={repository.path} compact touch={touch} />
    {preparing ? <Text accessibilityLiveRegion="polite" style={muted}>{t.running}{activeAction ? `: ${t.actions[activeAction]}` : "…"}</Text> : null}
    {result || hasDetails ? <View style={row}>
      {result ? <Text accessibilityLiveRegion="polite" style={{ ...text, flexShrink: 1, color: result.state === "succeeded" ? colors.statusSuccess : result.state === "needs-resolution" ? colors.statusWarning : colors.statusDanger }}>{t.resultStates[result.state]}</Text> : null}
      {hasDetails ? <Pressable accessibilityRole="button" accessibilityLabel={details ? t.hideDetails : t.showDetails} onPress={() => setDetails(value => !value)} style={{ minHeight: height, justifyContent: "center" }}><View style={row}><Icon name={details ? "ChevronUp" : "ChevronDown"} size={14} color={colors.foregroundMuted} /><Text style={muted}>{details ? t.hideDetails : t.showDetails}</Text></View></Pressable> : null}
    </View> : null}
    {details ? <View style={{ gap: 4 }}>
      {notices.map((notice, index) => <Text selectable key={`notice:${index}`} style={muted}>{notice}</Text>)}
      {visibleSteps.length ? <View testID={`gittree-workflow-steps-${repository.id}`} style={{ gap: 3 }}>{visibleSteps.map((step, index) => <Text selectable key={`${index}:${step.name}`} style={step.state === "failed" ? { ...text, color: colors.statusDanger } : muted}>{t.stepStates[step.state]} · {step.name}{step.message ? `: ${step.message}` : ""}</Text>)}</View> : null}
    </View> : null}
    {operationButtons()}
    {catalog?.conflicts.length ? <Pressable accessibilityRole="button" onPress={() => setSection("integration")} style={{ minHeight: height, justifyContent: "center" }}><Text style={{ ...text, color: colors.statusWarning }}>{t.conflicts} · {catalog.conflicts.length}</Text></Pressable> : null}

    <Modal title={section ? sectionTitles[section] : t.more} icon={<Icon name="GitBranch" size={18} color={colors.foreground} />} open={section !== null} onOpenChange={open => { if (!open && !busy) setSection(null); }}>
      <Modal.Content contentContainerStyle={{ padding: 16, gap: 10 }}>
        <View testID={`gittree-workflow-menu-${repository.id}`} style={{ gap: 10 }}>
          {!available ? <Text accessibilityLiveRegion="polite" style={muted}>{t.reconnecting}</Text> : null}
          {section !== "menu" ? <Pressable accessibilityRole="button" accessibilityLabel={t.back} onPress={() => setSection("menu")} style={{ minHeight: height, ...row }}><Icon name="ArrowLeft" size={15} color={colors.foregroundMuted} /><Text style={muted}>{t.back}</Text></Pressable> : null}
          {loading ? <Text style={muted}>{t.loading}</Text> : null}
          {section === "menu" ? <>{([
            ["branches", "GitBranch", t.branches], ["stash", "Archive", t.stash], ["integration", "GitMerge", t.integrationMenu], ["remotes", "ArrowDownUp", t.remoteOperations], ["commit", "GitCommitHorizontal", t.commitOptions],
          ] as const).map(([destination, icon, label]) => <Pressable key={destination} accessibilityRole="button" accessibilityLabel={label} onPress={() => setSection(destination)} style={{ ...buttonStyle, ...row, paddingHorizontal: 10 }}><Icon name={icon} size={16} color={colors.foregroundMuted} /><Text style={{ ...text, flex: 1 }}>{label}</Text><Icon name="ChevronRight" size={14} color={colors.foregroundMuted} /></Pressable>)}</> : null}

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
            {catalog.conflicts.length ? <><Text style={muted}>{t.resolveFirst}</Text>{catalog.conflicts.map(path => <Pressable key={path} accessibilityRole="button" accessibilityLabel={`${t.editConflict}: ${path}`} disabled={busy} style={buttonStyle} onPress={() => { setSection(null); onOpenConflict(path); }}><Text style={text}>{path}</Text></Pressable>)}</> : null}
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
              {button(t.publish, () => { if (selectedRemote && catalog.branch) void prepare({ kind: "publish", remote: selectedRemote.name, localBranch: catalog.branch, remoteBranch }, true); }, !selectedRemote || !remoteBranch)}
            </> : null}
          </> : null}
        </View>
      </Modal.Content>
    </Modal>

    <Modal title={t.review} open={!!review} onOpenChange={open => { if (!open && !busy) setReview(null); }}>
      <Modal.Content contentContainerStyle={{ padding: 16, gap: 10 }}>
        {review ? <View testID={`gittree-workflow-review-${repository.id}`} style={{ gap: 10 }}>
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
          <View style={row}>{button(t.confirm, confirm, !!review.blockers.length, true)}<Pressable accessibilityRole="button" disabled={busy} style={buttonStyle} onPress={() => setReview(null)}><Text style={text}>{t.cancel}</Text></Pressable></View>
        </View> : null}
      </Modal.Content>
    </Modal>
  </View>;
}
