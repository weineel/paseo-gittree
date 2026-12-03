import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { diffRpc, selectionRpc, type FileDiff } from "../shared/changes.ts";
import { useTrackedJob } from "./use-job.ts";
import { useDiagnostic, LogNotice } from "./diagnostics.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";

export interface DiffRequest { workspaceId: string; repositoryId: string; path: string; group: "index" | "worktree"; repositoryPath?: string }
export function DiffPanel({ request, colors, language, onClose, onFileAction, touch = false, available = true, onBusyChange, externalBusy = false, refreshRevision = 0 }: {
  request: DiffRequest; colors: PluginTheme["colors"]; language: "en" | "zh-CN";
  onClose(): void; onFileAction(action: "stage" | "unstage" | "discard", paths: string[], expectedDiff: { path: string; fingerprint: string }): void;
  touch?: boolean; available?: boolean;
  onBusyChange?(busy: boolean): void;
  externalBusy?: boolean; refreshRevision?: number;
}) {
  const zh = language === "zh-CN";
  const read = useRpc(diffRpc);
  const apply = useRpc(selectionRpc);
  const job = useTrackedJob(`diff-selection:${request.repositoryId}:${request.group}:${request.path}`, `Diff selection · ${request.path}`, request.repositoryPath ?? request.repositoryId);
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<{ hunkIds?: string[]; lineIds?: string[] } | null>(null);
  useDiagnostic(readError, "File diff", request.repositoryPath ?? request.repositoryId);
  useDiagnostic(busy && !job.busy ? "Reading diff" : null, "File diff", request.repositoryPath ?? request.repositoryId, "info");
  const blocked = busy || job.busy || externalBusy || !available;
  useEffect(() => { onBusyChange?.(job.busy); return () => onBusyChange?.(false); }, [job.busy, onBusyChange]);
  useEffect(() => {
    let live = true;
    setBusy(true); setError(null); setReadError(null); setSelected([]); setConfirm(null);
    if (!available) { setBusy(false); return; }
    void read(request).then(value => { if (live) setDiff(value); }, reason => { if (live) { const message = String(reason?.message ?? reason); setError(message); setReadError(message); } }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [read, request.workspaceId, request.repositoryId, request.path, request.group, revision, refreshRevision, available]);
  const button = { minHeight: touch ? 44 : 28, paddingHorizontal: 8, paddingVertical: touch ? 10 : 4, borderWidth: 1, borderColor: colors.border, borderRadius: 4 };
  const text = { color: colors.foreground };
  const action = request.group === "index" ? "unstage" : "stage";
  const actionLabel = action === "stage" ? zh ? "暂存" : "Stage" : zh ? "取消暂存" : "Unstage";
  const discardLabel = zh ? "丢弃" : "Discard";
  const execute = async (selection: { hunkIds?: string[]; lineIds?: string[] }, operation: "stage" | "unstage" | "discard") => {
    if (!diff || blocked) return;
    setBusy(true); setError(null);
    try {
      const completed = await job.run(() => apply({ ...request, fingerprint: diff.fingerprint, selection, action: operation }));
      if (completed.status !== "succeeded" || completed.result?.type !== "selection") throw new Error(completed.error ?? (zh ? "操作已取消，请刷新检查实际状态。" : "Operation cancelled; refresh to inspect the actual state."));
      setConfirm(null); setRevision(value => value + 1);
    } catch (reason) { setError(String(reason instanceof Error ? reason.message : reason)); }
    finally { setBusy(false); }
  };
  const content = <View testID="gittree-diff" style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0, padding: 10, gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text selectable style={{ ...text, flexGrow: 1, fontWeight: "600" }}>{request.path}</Text>
        <Pressable accessibilityRole="button" disabled={blocked} style={button} onPress={() => setRevision(value => value + 1)}><Text style={text}>{zh ? "刷新 diff" : "Refresh diff"}</Text></Pressable>
        <Pressable accessibilityRole="button" disabled={job.busy || externalBusy} style={button} onPress={onClose}><Text style={text}>{zh ? "关闭 diff" : "Close diff"}</Text></Pressable>
      </View>
      <Text style={{ color: colors.foregroundMuted }}>{request.group === "index" ? "HEAD → Index" : "Index → Working tree"}</Text>
      <LogNotice error={error} colors={colors} language={language} />
      {job.busy && job.canCancel ? <Pressable accessibilityRole="button" style={button} onPress={() => void job.cancel()}><Text style={text}>{zh ? "取消 Git 操作" : "Cancel Git operation"}</Text></Pressable> : null}
      <LogNotice error={job.cancelError || job.connectionError} colors={colors} language={language} />
      {job.connectionError ? <Pressable accessibilityRole="button" style={button} onPress={job.retry}><Text style={text}>{zh ? "重新连接操作" : "Reconnect operation"}</Text></Pressable> : null}
      {diff ? <>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Pressable accessibilityRole="button" disabled={blocked} style={button} onPress={() => onFileAction(action, [request.path], { path: request.path, fingerprint: diff.fingerprint })}><Text style={text}>{actionLabel} {zh ? "文件" : "file"}</Text></Pressable>
          {request.group === "worktree" ? <Pressable accessibilityRole="button" disabled={blocked} style={button} onPress={() => onFileAction("discard", [request.path], { path: request.path, fingerprint: diff.fingerprint })}><Text style={text}>{discardLabel} {zh ? "文件…" : "file…"}</Text></Pressable> : null}
          {diff.kind === "text" ? <>
            <Pressable accessibilityRole="button" disabled={blocked || !selected.length} style={button} onPress={() => void execute({ lineIds: selected }, action)}><Text style={text}>{actionLabel} {zh ? "选中行" : "selected lines"} ({selected.length})</Text></Pressable>
            {request.group === "worktree" ? <Pressable accessibilityRole="button" disabled={blocked || !selected.length} style={button} onPress={() => setConfirm({ lineIds: [...selected] })}><Text style={text}>{discardLabel} {zh ? "选中行…" : "selected lines…"}</Text></Pressable> : null}
          </> : null}
        </View>
        {confirm ? <ConfirmDialog colors={colors} title={zh ? "确认丢弃选定内容" : "Confirm discard selection"} confirmLabel={zh ? "确认丢弃选定内容" : "Confirm discard selection"} cancelLabel={zh ? "取消" : "Cancel"} onConfirm={() => void execute(confirm, "discard")} onCancel={() => setConfirm(null)} busy={busy || job.busy} disabled={!available} testID="gittree-selection-review">
          <Text selectable style={text}>{zh ? "确认丢弃以下文件的选定未暂存内容；已暂存内容会保留。" : "Discard the selected unstaged content in this file? Staged content is preserved."}</Text>
          <Text selectable style={text}>{request.path} · {confirm.hunkIds ? `${confirm.hunkIds.length} ${zh ? "块" : "hunk(s)"}` : `${confirm.lineIds?.length ?? 0} ${zh ? "行" : "line(s)"}`}</Text>
          {request.group === "worktree" && !diff.oldExists && diff.newExists && diff.hunks.every(hunk => hunk.lines.filter(line => line.type !== "context").every(line => confirm.hunkIds?.includes(hunk.id) || confirm.lineIds?.includes(line.id))) ? <Text selectable style={{ color: colors.statusDanger }}>{zh ? "此未跟踪文件将被删除" : "This untracked file will be deleted"}: {request.path}</Text> : null}
        </ConfirmDialog> : null}
        {diff.reason ? <Text selectable style={text}>{diff.reason} ({diff.oldBytes} → {diff.newBytes} bytes)</Text> : null}
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 12 }}>
          {diff.hunks.map(hunk => <View key={hunk.id} style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 6, overflow: "hidden" }}>
            <View style={{ padding: 8, gap: 8, backgroundColor: colors.surface1, flexDirection: "row", flexWrap: "wrap", alignItems: "center" }}>
              <Text style={{ ...text, flexGrow: 1 }}>@@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@</Text>
              <Pressable accessibilityRole="button" disabled={blocked} style={button} onPress={() => void execute({ hunkIds: [hunk.id] }, action)}><Text style={text}>{actionLabel} {zh ? "此块" : "hunk"}</Text></Pressable>
              {request.group === "worktree" ? <Pressable accessibilityRole="button" disabled={blocked} style={button} onPress={() => setConfirm({ hunkIds: [hunk.id] })}><Text style={text}>{discardLabel} {zh ? "此块…" : "hunk…"}</Text></Pressable> : null}
            </View>
            <ScrollView horizontal><View>{hunk.lines.map(line => {
              const checked = selected.includes(line.id);
              const content = <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
                <Text selectable style={{ color: colors.foregroundMuted, fontFamily: "monospace", fontSize: 13, width: 44, textAlign: "right", paddingRight: 8 }}>{line.oldLine ?? ""}</Text>
                <Text selectable style={{ color: colors.foregroundMuted, fontFamily: "monospace", fontSize: 13, width: 44, textAlign: "right", paddingRight: 8 }}>{line.newLine ?? ""}</Text>
                <Text style={{ ...text, fontFamily: "monospace", fontSize: 13, width: 18 }}>{line.type === "add" ? "+" : line.type === "delete" ? "−" : " "}</Text>
                <Text selectable style={{ ...text, fontFamily: "monospace", fontSize: 13, flexShrink: 0 }}>{line.text}{line.ending === "none" ? `  (${zh ? "无结尾换行" : "no final newline"})` : ""}</Text>
              </View>;
              return line.type === "context" ? <View key={line.id} style={{ minHeight: touch ? 44 : 22, paddingHorizontal: 8, paddingLeft: 36, justifyContent: "center" }}>{content}</View> : <Pressable key={line.id} accessibilityRole="checkbox" aria-checked={checked} accessibilityState={{ checked }} accessibilityLabel={`${zh ? "选择行" : "Select line"} ${line.oldLine ?? line.newLine}: ${line.text}`} disabled={blocked} onPress={() => setSelected(values => checked ? values.filter(id => id !== line.id) : [...values, line.id])} style={{ minHeight: touch ? 44 : 22, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", backgroundColor: checked ? colors.surface1 : colors.surface0 }}><Text style={{ ...text, width: 28 }}>{checked ? "☑" : "☐"}</Text>{content}</Pressable>;
            })}</View></ScrollView>
          </View>)}
          {diff.kind === "text" && !diff.hunks.length ? <Text style={text}>{zh ? "没有可显示的文本变更。" : "No text changes to display."}</Text> : null}
        </ScrollView>
      </> : null}
    </View>;
  return content;
}
