import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { conflictDeleteRpc, conflictReadRpc, conflictSaveRpc, resolutionApplyRpc, resolutionPreviewRpc, type ConflictView, type ResolutionReview } from "../shared/conflicts.ts";
import { JobInteraction } from "./job-interaction.tsx";
import { useTrackedJob } from "./use-job.ts";

export interface ConflictRequest { workspaceId: string; repositoryId: string; path: string }
type Props = { request: ConflictRequest; colors: PluginTheme["colors"]; language: "en" | "zh-CN"; available?: boolean; onClose(): void };

export function ConflictEditor({ request, colors, language, available = true, onClose }: Props) {
  const zh = language === "zh-CN";
  const read = useRpc(conflictReadRpc), save = useRpc(conflictSaveRpc), remove = useRpc(conflictDeleteRpc);
  const preview = useRpc(resolutionPreviewRpc), resolve = useRpc(resolutionApplyRpc);
  const job = useTrackedJob();
  const [view, setView] = useState<ConflictView | null>(null);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [review, setReview] = useState<ResolutionReview | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const editable = view?.kind === "text" || view?.kind === "missing";
  const dirty = draft !== (view?.content ?? "");
  const busy = job.busy || loading || !available;
  const text = { color: colors.foreground };
  const button = { minHeight: 44, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 6 };
  useEffect(() => {
    let live = true;
    setLoading(true); setError(null); setReview(null); setConfirmDelete(false);
    void read(request).then(value => { if (live) { setView(value); setDraft(value.content ?? ""); } }, reason => { if (live) { setView(null); setError(String(reason instanceof Error ? reason.message : reason)); } }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [read, request.workspaceId, request.repositoryId, request.path, revision]);
  const close = () => { if (job.busy) return; if (dirty) setConfirmClose(true); else onClose(); };
  const report = (reason: unknown) => setError(String(reason instanceof Error ? reason.message : reason));
  const saveDraft = async () => {
    if (!view || !editable || busy) return;
    setError(null); setNotice(null);
    const content = view.lineEnding === "crlf" ? draft.replace(/\r?\n/g, "\r\n") : draft;
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      const result = await job.run(() => save({ ...request, requestId, fingerprint: view.fingerprint, content }));
      if (result.status !== "succeeded" || result.result?.type !== "conflict" || result.result.action !== "saved") throw new Error(result.error ?? "The conflict file was not saved. Refresh its actual state.");
      setNotice(zh ? "文件已保存，尚未标记解决。请检查内容后显式标记。" : "Saved. This does not mark the conflict resolved; review the content and mark it explicitly.");
      setRevision(value => value + 1);
    } catch (reason) { report(reason); }
  };
  const reviewResolution = async () => {
    if (!view || dirty || busy) return;
    setLoading(true); setError(null);
    try { setReview(await preview({ workspaceId: request.workspaceId, repositoryId: request.repositoryId, paths: [request.path], expectedView: { path: request.path, fingerprint: view.fingerprint } })); }
    catch (reason) { report(reason); }
    finally { setLoading(false); }
  };
  const applyResolution = async () => {
    if (!review || busy) return;
    const value = review; setReview(null); setError(null);
    try {
      const result = await job.run(() => resolve({ workspaceId: request.workspaceId, repositoryId: request.repositoryId, previewId: value.previewId }));
      if (result.status !== "succeeded" || result.result?.type !== "conflict" || result.result.action !== "resolved" || !result.result.results?.length || result.result.results.some(item => !item.ok)) throw new Error(result.error ?? (result.result?.type === "conflict" ? result.result.results?.filter(item => !item.ok).map(item => `${item.path}: ${item.error}`).join("\n") : "Conflict resolution did not complete."));
      onClose();
    } catch (reason) { report(reason); }
  };
  const deleteFile = async () => {
    if (!view || busy) return;
    setConfirmDelete(false); setError(null);
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      const result = await job.run(() => remove({ ...request, requestId, fingerprint: view.fingerprint, confirmed: true }));
      if (result.status !== "succeeded" || result.result?.type !== "conflict" || result.result.action !== "resolved" || !result.result.results?.length || result.result.results.some(item => !item.ok)) throw new Error(result.error ?? "Could not mark the deletion resolved.");
      onClose();
    } catch (reason) { report(reason); }
  };
  return <Modal visible animationType="fade" onRequestClose={close}>
    <ScrollView testID="gittree-conflict-editor" style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled">
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <Text selectable style={{ ...text, fontSize: 18, flexGrow: 1 }}>{zh ? "编辑冲突" : "Edit conflict"}: {request.path}</Text>
        <Pressable accessibilityRole="button" disabled={job.busy} style={button} onPress={() => { if (dirty) setConfirmReload(true); else setRevision(value => value + 1); }}><Text style={text}>{zh ? "重新读取文件" : "Reload conflict file"}</Text></Pressable>
        <Pressable accessibilityRole="button" disabled={job.busy} style={button} onPress={close}><Text style={text}>{zh ? "关闭冲突编辑器" : "Close conflict editor"}</Text></Pressable>
      </View>
      <Text style={{ color: colors.foregroundMuted }}>{zh ? "手动编辑并保存，再显式标记解决；保存本身不会暂存或继续当前操作。" : "Edit and save, then explicitly mark resolved. Saving does not stage the file or continue the Git operation."}</Text>
      {error ? <Text accessibilityRole="alert" selectable style={text}>{error}</Text> : null}
      {notice ? <Text accessibilityLiveRegion="polite" style={text}>{notice}</Text> : null}
      {!available ? <Text accessibilityLiveRegion="polite" style={text}>{zh ? "正在恢复连接，Git 操作暂不可用；编辑草稿会保留。" : "Reconnecting. Git actions are unavailable; your editor draft is preserved."}</Text> : null}
      {loading ? <Text style={text}>{zh ? "正在读取冲突状态…" : "Reading conflict state…"}</Text> : null}
      <JobInteraction job={job} colors={colors} language={language} />
      {confirmClose || confirmReload ? <View style={{ padding: 12, borderWidth: 1, borderColor: colors.border, gap: 8 }}>
        <Text style={text}>{zh ? "编辑草稿尚未保存。丢弃草稿不会修改磁盘上的文件或暂存区。" : "The editor draft is unsaved. Discarding this draft does not change the file on disk or the index."}</Text>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}><Pressable accessibilityRole="button" style={button} onPress={() => { const reload = confirmReload; setConfirmClose(false); setConfirmReload(false); if (reload) setRevision(value => value + 1); else onClose(); }}><Text style={text}>{zh ? "丢弃编辑草稿" : "Discard editor draft"}</Text></Pressable><Pressable accessibilityRole="button" style={button} onPress={() => { setConfirmClose(false); setConfirmReload(false); }}><Text style={text}>{zh ? "继续编辑" : "Keep editing"}</Text></Pressable></View>
      </View> : null}
      {view ? <>
        {view.reason ? <Text selectable style={text}>{view.reason}</Text> : null}
        {view.markers ? <Text style={{ color: colors.statusWarning }}>{zh ? "文件仍有冲突标记，请手动检查。" : "Conflict markers remain; inspect and edit them manually."}</Text> : null}
        {editable ? <TextInput testID="gittree-conflict-content" accessibilityLabel={zh ? "冲突文件内容" : "Conflict file content"} multiline value={draft} onChangeText={setDraft} editable={!job.busy && !loading} autoCapitalize="none" autoCorrect={false} style={{ ...text, fontFamily: "monospace", minHeight: 260, textAlignVertical: "top", padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 6 }} /> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {editable ? <Pressable accessibilityRole="button" disabled={busy || !dirty} style={button} onPress={() => void saveDraft()}><Text style={text}>{zh ? "保存冲突文件" : "Save conflict file"}</Text></Pressable> : null}
          <Pressable accessibilityRole="button" disabled={busy || dirty} style={button} onPress={() => void reviewResolution()}><Text style={text}>{zh ? "标记已解决…" : "Mark resolved…"}</Text></Pressable>
          {view.kind !== "submodule" ? <Pressable accessibilityRole="button" disabled={busy || dirty} style={button} onPress={() => setConfirmDelete(true)}><Text style={{ color: colors.statusDanger }}>{zh ? "采用删除并标记解决…" : "Use deletion and mark resolved…"}</Text></Pressable> : null}
        </View>
        {dirty ? <Text style={text}>{zh ? "请先保存草稿，再标记解决。" : "Save the draft before marking it resolved."}</Text> : null}
        {review ? <View style={{ borderWidth: 1, borderColor: colors.border, padding: 12, gap: 8 }}>
          <Text style={text}>{zh ? "将把当前磁盘内容暂存为解决结果，不会自动修改冲突内容。" : "Stage the current file on disk as the resolution. No conflict content is changed automatically."}</Text>
          {review.targets.map(target => <Text selectable key={target.path} style={text}>{target.path}{target.missing ? zh ? " — 文件已删除，将标记删除解决" : " — file deleted; stage its deletion" : ""}{target.markers ? zh ? " — 仍包含冲突标记" : " — conflict markers remain" : ""}</Text>)}
          {review.issues.map(issue => <Text key={issue.path} style={text}>{issue.path}: {issue.error}</Text>)}
          <View style={{ flexDirection: "row", gap: 8 }}><Pressable accessibilityRole="button" disabled={busy || !review.targets.length} style={button} onPress={() => void applyResolution()}><Text style={text}>{zh ? "确认标记解决" : "Confirm mark resolved"}</Text></Pressable><Pressable accessibilityRole="button" style={button} onPress={() => setReview(null)}><Text style={text}>{zh ? "取消" : "Cancel"}</Text></Pressable></View>
        </View> : null}
        {confirmDelete ? <View style={{ borderWidth: 1, borderColor: colors.border, padding: 12, gap: 8 }}>
          <Text style={text}>{zh ? "此操作删除以下冲突文件并把删除暂存为解决结果，现有内容会丢失。" : "Delete this conflicted file and stage its deletion as the resolution. Its current contents will be lost."}</Text><Text selectable style={text}>{request.path}</Text>
          <View style={{ flexDirection: "row", gap: 8 }}><Pressable accessibilityRole="button" disabled={busy} style={button} onPress={() => void deleteFile()}><Text style={text}>{zh ? "确认删除冲突文件" : "Confirm delete conflict file"}</Text></Pressable><Pressable accessibilityRole="button" style={button} onPress={() => setConfirmDelete(false)}><Text style={text}>{zh ? "取消" : "Cancel"}</Text></Pressable></View>
        </View> : null}
      </> : null}
    </ScrollView>
  </Modal>;
}
