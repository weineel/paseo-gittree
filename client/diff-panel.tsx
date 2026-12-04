import { FeedbackButton, textButtonStyle } from "./button.tsx";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { diffRpc, selectionRpc, type FileDiff } from "../shared/changes.ts";
import { useTrackedJob } from "./use-job.ts";
import { JobInteraction } from "./job-interaction.tsx";
import { useDiagnostic } from "./diagnostics.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { DiffCode } from "./diff-code.tsx";
import { ScmIconButton } from "./scm-controls.tsx";
import type { AppliedHunk } from "./diff-position.ts";
import { FileImagePreview } from "./image-diff.tsx";

export interface DiffRequest { workspaceId: string; repositoryId: string; path: string; group: "index" | "worktree"; repositoryPath?: string }
export function DiffPanel({ request, colors, language, onClose, onFileAction, touch = false, available = true, onBusyChange, externalBusy = false, refreshRevision = 0 }: {
  request: DiffRequest; colors: PluginTheme["colors"]; language: "en" | "zh-CN";
  onClose(): void; onFileAction(action: "stage" | "unstage" | "discard", paths: string[], expectedDiff: { path: string; fingerprint: string }): void;
  touch?: boolean; available?: boolean;
  onBusyChange?(busy: boolean): void;
  externalBusy?: boolean; refreshRevision?: number | string;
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
  const [full, setFull] = useState(true);
  const [appliedHunk, setAppliedHunk] = useState<AppliedHunk>();
  const [confirm, setConfirm] = useState<{ hunkIds: string[] } | null>(null);
  useDiagnostic(readError, "File diff", request.repositoryPath ?? request.repositoryId);
  useDiagnostic(busy && !job.busy ? "Reading diff" : null, "File diff", request.repositoryPath ?? request.repositoryId, "info");
  const blocked = busy || job.busy || externalBusy || !available;
  useEffect(() => { onBusyChange?.(job.busy); return () => onBusyChange?.(false); }, [job.busy, onBusyChange]);
  useEffect(() => {
    let live = true;
    setBusy(true); setError(null); setReadError(null); setConfirm(null);
    if (!available) { setBusy(false); return; }
    void read(request).then(value => { if (live) setDiff(value); }, reason => { if (live) { const message = String(reason?.message ?? reason); setError(message); setReadError(message); } }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [read, request.workspaceId, request.repositoryId, request.path, request.group, revision, refreshRevision, available]);
  const button = textButtonStyle(colors, touch);
  const text = { color: colors.foreground };
  const action = request.group === "index" ? "unstage" : "stage";
  const actionLabel = action === "stage" ? zh ? "暂存" : "Stage" : zh ? "取消暂存" : "Unstage";
  const discardLabel = zh ? "丢弃" : "Discard";
  const execute = async (selection: { hunkIds: string[] }, operation: "stage" | "unstage" | "discard") => {
    if (!diff || blocked) return;
    setBusy(true); setError(null);
    try {
      const completed = await job.run(() => apply({ ...request, fingerprint: diff.fingerprint, selection, action: operation }), null, request);
      if (completed.status !== "succeeded" || completed.result?.type !== "selection") throw new Error(completed.error ?? (zh ? "操作已取消，请刷新检查实际状态。" : "Operation cancelled; refresh to inspect the actual state."));
      setConfirm(null); setAppliedHunk({ snapshot: diff, hunkId: selection.hunkIds[0] }); setRevision(value => value + 1);
    } catch (reason) { setError(String(reason instanceof Error ? reason.message : reason)); }
    finally { setBusy(false); }
  };
  const modes = diff?.kind === "text" ? <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: 4 }}>
    {([true, false] as const).map(value => <FeedbackButton colors={colors} key={String(value)} accessibilityRole="tab" aria-selected={full === value} onPress={() => setFull(value)} style={button}><Text style={{ ...text, color: full === value ? colors.accent : colors.foreground }}>{value ? zh ? "完整文件" : "Full file" : zh ? "仅看变更" : "Changes only"}</Text></FeedbackButton>)}
  </View> : null;
  const source = diff ? <>
    {diff.reason ? <Text selectable style={text}>{diff.reason} ({diff.oldBytes} → {diff.newBytes} bytes)</Text> : null}
    {diff.kind === "text" && !diff.hunks.length ? <Text style={text}>{zh ? "没有文本变更。" : "No text changes."}</Text> : null}
    {diff.kind === "text" ? <DiffCode diff={diff} full={full} colors={colors} language={language} touch={touch} blocked={blocked} appliedHunk={appliedHunk} onApply={hunkId => void execute({ hunkIds: [hunkId] }, action)} onDiscard={hunkId => setConfirm({ hunkIds: [hunkId] })} /> : null}
  </> : null;
  const content = <View testID="gittree-diff" style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0, padding: 10, gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text selectable style={{ ...text, flexGrow: 1, fontWeight: "600" }}>{diff?.originalPath ? `${diff.originalPath} → ` : ""}{request.path}</Text>
        <ScmIconButton colors={colors} touch={touch} icon="RefreshCw" label={zh ? "刷新 diff" : "Refresh diff"} disabled={blocked} onPress={() => setRevision(value => value + 1)} />
        <ScmIconButton colors={colors} touch={touch} icon="X" label={zh ? "关闭 diff" : "Close diff"} disabled={job.busy || externalBusy} onPress={onClose} />
      </View>
      <View style={{ height: touch ? 44 : 26, flexDirection: "row", alignItems: "center" }}>
        <Text numberOfLines={1} style={{ flex: 1, color: colors.foregroundMuted }}>{request.group === "index" ? "HEAD → Index" : "Index → Working tree"}</Text>
        <JobInteraction inline job={job} error={error} colors={colors} language={language} touch={touch} />
      </View>
      {diff ? <>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <ScmIconButton colors={colors} touch={touch} icon={action === "stage" ? "Plus" : "Minus"} label={`${actionLabel} ${zh ? "文件" : "file"}`} disabled={blocked} onPress={() => onFileAction(action, [request.path], { path: request.path, fingerprint: diff.fingerprint })} />
          {request.group === "worktree" ? <ScmIconButton colors={colors} touch={touch} icon="Undo2" label={`${discardLabel} ${zh ? "文件…" : "file…"}`} danger disabled={blocked} onPress={() => onFileAction("discard", [request.path], { path: request.path, fingerprint: diff.fingerprint })} /> : null}
          {!diff.image ? modes : null}
        </View>
        {confirm ? <ConfirmDialog colors={colors} title={zh ? "确认丢弃选定内容" : "Confirm discard selection"} confirmLabel={zh ? "确认丢弃选定内容" : "Confirm discard selection"} cancelLabel={zh ? "取消" : "Cancel"} onConfirm={() => void execute(confirm, "discard")} onCancel={() => setConfirm(null)} busy={busy || job.busy} disabled={!available} testID="gittree-selection-review">
          <Text selectable style={text}>{zh ? "确认丢弃以下文件的选定未暂存内容；已暂存内容会保留。" : "Discard the selected unstaged content in this file? Staged content is preserved."}</Text>
          <Text selectable style={text}>{request.path} · {confirm.hunkIds.length} {zh ? "块" : "hunk(s)"}</Text>
          {request.group === "worktree" && !diff.oldExists && diff.newExists && diff.hunks.every(hunk => confirm.hunkIds.includes(hunk.id)) ? <Text selectable style={{ color: colors.statusDanger }}>{zh ? "此未跟踪文件将被删除" : "This untracked file will be deleted"}: {request.path}</Text> : null}
        </ConfirmDialog> : null}
        {diff.image ? <FileImagePreview key={JSON.stringify([request.repositoryId, request.group, request.path])} image={diff.image} scope={request} colors={colors} language={language} touch={touch}>
          {modes}{source}
        </FileImagePreview> : source}
      </> : null}
    </View>;
  return content;
}
