import { GitValue } from "./git-value.tsx";
import { useGitTreeTranslation, issueMessage } from "./i18n/index.ts";
import { FeedbackButton, textButtonStyle, useTouchControls } from "./button.tsx";
import { IssueDetails, useDiagnostic, LogNotice, ViewLogButton } from "./diagnostics.tsx";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import { Modal, ScrollView, Text, TextInput, View } from "react-native";
import { conflictFindRpc, conflictDeleteRpc, conflictReadRpc, conflictSaveRpc, resolutionApplyRpc, resolutionPreviewRpc, type ConflictView, type ResolutionReview } from "../shared/conflicts.ts";
import { JobInteraction } from "./job-interaction.tsx";
import { useSessionState } from "./session-context.tsx";
import { useTrackedJob } from "./use-job.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";

export interface ConflictRequest { workspaceId: string; repositoryId: string; path: string }
type Props = { request: ConflictRequest; colors: PluginTheme["colors"]; available?: boolean; onClose(): void };

export function ConflictEditor({ request, colors, available = true, onClose }: Props) {
  const { t: translate } = useGitTreeTranslation();
  const find = useRpc(conflictFindRpc);
  const read = useRpc(conflictReadRpc), save = useRpc(conflictSaveRpc), remove = useRpc(conflictDeleteRpc);
  const preview = useRpc(resolutionPreviewRpc), resolve = useRpc(resolutionApplyRpc);
  const job = useTrackedJob(`conflict:${request.repositoryId}:${request.path}`, { key: "conflictEdit", values: { path: request.path } }, request.repositoryId);
  const [view, setView] = useSessionState<ConflictView | null>(`conflict-view:${request.repositoryId}:${request.path}`, null);
  const [draft, setDraft] = useSessionState(`conflict-draft:${request.repositoryId}:${request.path}`, "");
  const edits = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [review, setReview] = useState<ResolutionReview | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  useDiagnostic(readError, "conflictEditor", request.repositoryId);
  const editable = view?.kind === "text" || view?.kind === "missing";
  const dirty = draft !== (view?.content ?? "");
  const busy = job.busy || loading || !available;
  const savedJob = job.snapshot?.status === "succeeded" && job.snapshot.result?.type === "conflict" && job.snapshot.result.action === "saved" ? job.snapshot.id : null;
  const text = { color: colors.foreground };
  const button = textButtonStyle(colors, useTouchControls());
  useEffect(() => {
    let live = true;
    const atStart = edits.current;
    setLoading(true); setError(null); setReadError(null); setReview(null); setConfirmDelete(false);
    void read(request).then(value => {
      if (live && (!dirty || revision > 0 || value.content === draft)) {
        setView(value);
        if (atStart === edits.current) setDraft(value.content ?? "");
      }
    }, reason => { if (live) { const message = String(reason instanceof Error ? reason.message : reason); setError(message); setReadError(message); } }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [read, request.workspaceId, request.repositoryId, request.path, revision, savedJob]);
  const close = () => { if (job.busy) return; if (dirty) setConfirmClose(true); else onClose(); };
  const reload = () => { setLoading(true); setRevision(value => value + 1); };
  const report = (reason: unknown) => setError(String(reason instanceof Error ? reason.message : reason));
  const saveDraft = async () => {
    if (!view || !editable || busy) return;
    setError(null);
    const content = view.lineEnding === "crlf" ? draft.replace(/\r?\n/g, "\r\n") : draft;
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      const input = { ...request, requestId, fingerprint: view.fingerprint, content };
      const result = await job.run(() => save(input), { completedNotes: [{ key: "conflictSaved" }] }, request, () => find(input));
      if (result.status !== "succeeded" || result.result?.type !== "conflict" || result.result.action !== "saved") throw new Error(result.error ?? "The conflict file was not saved. Refresh its actual state.");
    } catch (reason) { report(reason); }
  };
  const reviewResolution = async () => {
    if (!view || dirty || busy) return;
    setLoading(true); setError(null);
    try { setReview(await preview({ workspaceId: request.workspaceId, repositoryId: request.repositoryId, paths: [request.path], expectedView: { path: request.path, fingerprint: view.fingerprint } })); }
    catch (reason) { report(reason); setReadError(String(reason instanceof Error ? reason.message : reason)); }
    finally { setLoading(false); }
  };
  const applyResolution = async () => {
    if (!review || busy) return;
    const value = review; setReview(null); setError(null);
    try {
      const result = await job.run(() => resolve({ workspaceId: request.workspaceId, repositoryId: request.repositoryId, previewId: value.previewId }), null, { workspaceId: request.workspaceId, repositoryId: request.repositoryId, previewId: value.previewId });
      if (result.status !== "succeeded" || result.result?.type !== "conflict" || result.result.action !== "resolved" || !result.result.results?.length || result.result.results.some(item => !item.ok)) throw new Error(result.error ?? (result.result?.type === "conflict" ? result.result.results?.filter(item => !item.ok).map(item => `${item.path}: ${item.error}`).join("\n") : "Conflict resolution did not complete."));
      onClose();
    } catch (reason) { report(reason); }
  };
  const deleteFile = async () => {
    if (!view || busy) return;
    setConfirmDelete(false); setError(null);
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      const input = { ...request, requestId, fingerprint: view.fingerprint, confirmed: true as const };
      const result = await job.run(() => remove(input), null, request, () => find(input));
      if (result.status !== "succeeded" || result.result?.type !== "conflict" || result.result.action !== "resolved" || !result.result.results?.length || result.result.results.some(item => !item.ok)) throw new Error(result.error ?? "Could not mark the deletion resolved.");
      onClose();
    } catch (reason) { report(reason); }
  };
  return <Modal visible animationType="fade" onRequestClose={close}>
    <ScrollView testID="gittree-conflict-editor" style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled">
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <View style={{ flex: 1 }}><GitValue label={`${translate("conflictEditor.editConflict")}:`} value={request.path} style={{ ...text, fontSize: 18 }} /></View>
        <ViewLogButton colors={colors} beforeOpen={onClose} />
        <FeedbackButton colors={colors} accessibilityRole="button" disabled={busy} style={button} onPress={() => { if (dirty) setConfirmReload(true); else reload(); }}><Text style={text}>{translate("conflictEditor.reloadConflictFile")}</Text></FeedbackButton>
        <FeedbackButton colors={colors} accessibilityRole="button" disabled={job.busy} style={button} onPress={close}><Text style={text}>{translate("conflictEditor.closeConflictEditor")}</Text></FeedbackButton>
      </View>
      <Text style={{ color: colors.foregroundMuted }}>{translate("conflictEditor.editAndSaveThenExplicitlyMarkResolvedSaving")}</Text>
      <LogNotice error={error} colors={colors} beforeOpen={onClose} />
      <JobInteraction job={job} colors={colors} beforeOpenLog={onClose} />
      {confirmClose || confirmReload ? <ConfirmDialog colors={colors} title={translate("conflictEditor.discardUnsavedDraft")} confirmLabel={translate("conflictEditor.discardEditorDraft")} cancelLabel={translate("conflictEditor.keepEditing")} onConfirm={() => { const reread = confirmReload; setConfirmClose(false); setConfirmReload(false); if (reread) reload(); else { setDraft(view?.content ?? ""); onClose(); } }} onCancel={() => { setConfirmClose(false); setConfirmReload(false); }}>
        <Text style={text}>{translate("conflictEditor.theEditorDraftIsUnsavedDiscardingThisDraft")}</Text>
      </ConfirmDialog> : null}
      {view ? <>
        {view.reason ? <Text selectable style={text}>{issueMessage(translate, view.issue) ?? view.reason}</Text> : null}
        {view.markers ? <Text style={{ color: colors.statusWarning }}>{translate("conflictEditor.conflictMarkersRemainInspectAndEditThemManually")}</Text> : null}
        {editable ? <TextInput testID="gittree-conflict-content" accessibilityLabel={translate("conflictEditor.conflictFileContent")} multiline value={draft} onChangeText={value => { edits.current++; setDraft(value); }} editable={!busy} autoCapitalize="none" autoCorrect={false} style={{ ...text, fontFamily: "monospace", minHeight: 260, textAlignVertical: "top", padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 6 }} /> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {editable ? <FeedbackButton colors={colors} accessibilityRole="button" disabled={busy || !dirty} style={button} onPress={() => void saveDraft()}><Text style={text}>{translate("conflictEditor.saveConflictFile")}</Text></FeedbackButton> : null}
          <FeedbackButton colors={colors} accessibilityRole="button" disabled={busy || dirty} style={button} onPress={() => void reviewResolution()}><Text style={text}>{translate("conflictEditor.markResolved")}</Text></FeedbackButton>
          {view.kind !== "submodule" ? <FeedbackButton colors={colors} accessibilityRole="button" disabled={busy || dirty} style={button} onPress={() => setConfirmDelete(true)}><Text style={{ color: colors.statusDanger }}>{translate("conflictEditor.useDeletionAndMarkResolved")}</Text></FeedbackButton> : null}
        </View>
        {dirty ? <Text style={text}>{translate("conflictEditor.saveTheDraftBeforeMarkingItResolved")}</Text> : null}
        {review ? <ConfirmDialog colors={colors} title={translate("conflictEditor.markConflictResolved")} confirmLabel={translate("conflictEditor.confirmMarkResolved")} cancelLabel={translate("conflictEditor.cancel")} onConfirm={() => void applyResolution()} onCancel={() => setReview(null)} busy={job.busy} disabled={busy || !review.targets.length}>
          <Text style={text}>{translate("conflictEditor.stageTheCurrentFileOnDiskAsThe")}</Text>
          {review.targets.map(target => <Text selectable key={target.path} style={text}>{target.path}{target.missing ? translate("conflictEditor.fileDeletedStageItsDeletion") : ""}{target.markers ? translate("conflictEditor.conflictMarkersRemain") : ""}</Text>)}
          {review.issues.map(issue => <IssueDetails key={issue.path} issue={issue.code} path={issue.path} fallback={issue.error} diagnostic={issue.code === "GIT_EXIT" ? issue.error : undefined} style={text} />)}
        </ConfirmDialog> : null}
        {confirmDelete ? <ConfirmDialog colors={colors} title={translate("conflictEditor.deleteConflictedFile")} confirmLabel={translate("conflictEditor.confirmDeleteConflictFile")} cancelLabel={translate("conflictEditor.cancel")} onConfirm={() => void deleteFile()} onCancel={() => setConfirmDelete(false)} busy={job.busy} disabled={busy}>
          <Text style={text}>{translate("conflictEditor.deleteThisConflictedFileAndStageItsDeletion")}</Text><Text selectable style={text}>{request.path}</Text>
        </ConfirmDialog> : null}
      </> : null}
    </ScrollView>
  </Modal>;
}
