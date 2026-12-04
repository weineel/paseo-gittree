import { FeedbackButton, textButtonStyle, useTouchControls } from "./button.tsx";
import { useDiagnostic, LogNotice, ViewLogButton } from "./diagnostics.tsx";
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
type Props = { request: ConflictRequest; colors: PluginTheme["colors"]; language: "en" | "zh-CN"; available?: boolean; onClose(): void };

export function ConflictEditor({ request, colors, language, available = true, onClose }: Props) {
  const zh = language === "zh-CN";
  const find = useRpc(conflictFindRpc);
  const read = useRpc(conflictReadRpc), save = useRpc(conflictSaveRpc), remove = useRpc(conflictDeleteRpc);
  const preview = useRpc(resolutionPreviewRpc), resolve = useRpc(resolutionApplyRpc);
  const job = useTrackedJob(`conflict:${request.repositoryId}:${request.path}`, `Conflict edit · ${request.path}`, request.repositoryId);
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
  useDiagnostic(readError, "Conflict editor", request.repositoryId);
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
      const result = await job.run(() => save(input), { completedNotes: [zh ? "文件已保存，尚未标记解决。请检查内容后显式标记。" : "Saved. This does not mark the conflict resolved; review the content and mark it explicitly."] }, request, () => find(input));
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
        <Text selectable style={{ ...text, fontSize: 18, flexGrow: 1 }}>{zh ? "编辑冲突" : "Edit conflict"}: {request.path}</Text>
        <ViewLogButton colors={colors} language={language} beforeOpen={onClose} />
        <FeedbackButton colors={colors} accessibilityRole="button" disabled={busy} style={button} onPress={() => { if (dirty) setConfirmReload(true); else reload(); }}><Text style={text}>{zh ? "重新读取文件" : "Reload conflict file"}</Text></FeedbackButton>
        <FeedbackButton colors={colors} accessibilityRole="button" disabled={job.busy} style={button} onPress={close}><Text style={text}>{zh ? "关闭冲突编辑器" : "Close conflict editor"}</Text></FeedbackButton>
      </View>
      <Text style={{ color: colors.foregroundMuted }}>{zh ? "手动编辑并保存，再显式标记解决；保存本身不会暂存或继续当前操作。" : "Edit and save, then explicitly mark resolved. Saving does not stage the file or continue the Git operation."}</Text>
      <LogNotice error={error} colors={colors} language={language} beforeOpen={onClose} />
      <JobInteraction job={job} colors={colors} language={language} beforeOpenLog={onClose} />
      {confirmClose || confirmReload ? <ConfirmDialog colors={colors} title={zh ? "丢弃未保存草稿？" : "Discard unsaved draft?"} confirmLabel={zh ? "丢弃编辑草稿" : "Discard editor draft"} cancelLabel={zh ? "继续编辑" : "Keep editing"} onConfirm={() => { const reread = confirmReload; setConfirmClose(false); setConfirmReload(false); if (reread) reload(); else { setDraft(view?.content ?? ""); onClose(); } }} onCancel={() => { setConfirmClose(false); setConfirmReload(false); }}>
        <Text style={text}>{zh ? "编辑草稿尚未保存。丢弃草稿不会修改磁盘上的文件或暂存区。" : "The editor draft is unsaved. Discarding this draft does not change the file on disk or the index."}</Text>
      </ConfirmDialog> : null}
      {view ? <>
        {view.reason ? <Text selectable style={text}>{view.reason}</Text> : null}
        {view.markers ? <Text style={{ color: colors.statusWarning }}>{zh ? "文件仍有冲突标记，请手动检查。" : "Conflict markers remain; inspect and edit them manually."}</Text> : null}
        {editable ? <TextInput testID="gittree-conflict-content" accessibilityLabel={zh ? "冲突文件内容" : "Conflict file content"} multiline value={draft} onChangeText={value => { edits.current++; setDraft(value); }} editable={!busy} autoCapitalize="none" autoCorrect={false} style={{ ...text, fontFamily: "monospace", minHeight: 260, textAlignVertical: "top", padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 6 }} /> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {editable ? <FeedbackButton colors={colors} accessibilityRole="button" disabled={busy || !dirty} style={button} onPress={() => void saveDraft()}><Text style={text}>{zh ? "保存冲突文件" : "Save conflict file"}</Text></FeedbackButton> : null}
          <FeedbackButton colors={colors} accessibilityRole="button" disabled={busy || dirty} style={button} onPress={() => void reviewResolution()}><Text style={text}>{zh ? "标记已解决…" : "Mark resolved…"}</Text></FeedbackButton>
          {view.kind !== "submodule" ? <FeedbackButton colors={colors} accessibilityRole="button" disabled={busy || dirty} style={button} onPress={() => setConfirmDelete(true)}><Text style={{ color: colors.statusDanger }}>{zh ? "采用删除并标记解决…" : "Use deletion and mark resolved…"}</Text></FeedbackButton> : null}
        </View>
        {dirty ? <Text style={text}>{zh ? "请先保存草稿，再标记解决。" : "Save the draft before marking it resolved."}</Text> : null}
        {review ? <ConfirmDialog colors={colors} title={zh ? "标记冲突已解决" : "Mark conflict resolved"} confirmLabel={zh ? "确认标记解决" : "Confirm mark resolved"} cancelLabel={zh ? "取消" : "Cancel"} onConfirm={() => void applyResolution()} onCancel={() => setReview(null)} busy={job.busy} disabled={busy || !review.targets.length}>
          <Text style={text}>{zh ? "将把当前磁盘内容暂存为解决结果，不会自动修改冲突内容。" : "Stage the current file on disk as the resolution. No conflict content is changed automatically."}</Text>
          {review.targets.map(target => <Text selectable key={target.path} style={text}>{target.path}{target.missing ? zh ? " — 文件已删除，将标记删除解决" : " — file deleted; stage its deletion" : ""}{target.markers ? zh ? " — 仍包含冲突标记" : " — conflict markers remain" : ""}</Text>)}
          {review.issues.map(issue => <Text key={issue.path} style={text}>{issue.path}: {issue.error}</Text>)}
        </ConfirmDialog> : null}
        {confirmDelete ? <ConfirmDialog colors={colors} title={zh ? "删除冲突文件" : "Delete conflicted file"} confirmLabel={zh ? "确认删除冲突文件" : "Confirm delete conflict file"} cancelLabel={zh ? "取消" : "Cancel"} onConfirm={() => void deleteFile()} onCancel={() => setConfirmDelete(false)} busy={job.busy} disabled={busy}>
          <Text style={text}>{zh ? "此操作删除以下冲突文件并把删除暂存为解决结果，现有内容会丢失。" : "Delete this conflicted file and stage its deletion as the resolution. Its current contents will be lost."}</Text><Text selectable style={text}>{request.path}</Text>
        </ConfirmDialog> : null}
      </> : null}
    </ScrollView>
  </Modal>;
}
