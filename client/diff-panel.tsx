import { GitValue } from "./git-value.tsx";
import { useGitTreeTranslation, formatNumber, issueMessage } from "./i18n/index.ts";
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
export function DiffPanel({ request, colors, onClose, onFileAction, touch = false, available = true, onBusyChange, externalBusy = false, refreshRevision = 0 }: {
  request: DiffRequest; colors: PluginTheme["colors"];
  onClose(): void; onFileAction(action: "stage" | "unstage" | "discard", paths: string[], expectedDiff: { path: string; fingerprint: string }): void;
  touch?: boolean; available?: boolean;
  onBusyChange?(busy: boolean): void;
  externalBusy?: boolean; refreshRevision?: number | string;
}) {
  const { t: translate, locale } = useGitTreeTranslation();
  const read = useRpc(diffRpc);
  const apply = useRpc(selectionRpc);
  const job = useTrackedJob(`diff-selection:${request.repositoryId}:${request.group}:${request.path}`, { key: "diffSelection", values: { path: request.path } }, request.repositoryPath ?? request.repositoryId);
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [full, setFull] = useState(true);
  const [appliedHunk, setAppliedHunk] = useState<AppliedHunk>();
  const [confirm, setConfirm] = useState<{ hunkIds: string[] } | null>(null);
  useDiagnostic(readError, "fileDiff", request.repositoryPath ?? request.repositoryId);
  useDiagnostic(busy && !job.busy ? "Reading diff" : null, "fileDiff", request.repositoryPath ?? request.repositoryId, "info", "readingDiff");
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
  const actionLabel = action === "stage" ? translate("diffPanel.stageFile") : translate("diffPanel.unstageFile");
  const execute = async (selection: { hunkIds: string[] }, operation: "stage" | "unstage" | "discard") => {
    if (!diff || blocked) return;
    setBusy(true); setError(null);
    try {
      const completed = await job.run(() => apply({ ...request, fingerprint: diff.fingerprint, selection, action: operation }), null, request);
      if (completed.status !== "succeeded" || completed.result?.type !== "selection") throw new Error(completed.error ?? (translate("diffPanel.operationCancelledRefreshToInspectTheActualState")));
      setConfirm(null); setAppliedHunk({ snapshot: diff, hunkId: selection.hunkIds[0] }); setRevision(value => value + 1);
    } catch (reason) { setError(String(reason instanceof Error ? reason.message : reason)); }
    finally { setBusy(false); }
  };
  const modes = diff?.kind === "text" ? <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: 4 }}>
    {([true, false] as const).map(value => <FeedbackButton colors={colors} key={String(value)} accessibilityRole="tab" aria-selected={full === value} onPress={() => setFull(value)} style={button}><Text style={{ ...text, color: full === value ? colors.accent : colors.foreground }}>{value ? translate("diffPanel.fullFile") : translate("diffPanel.changesOnly")}</Text></FeedbackButton>)}
  </View> : null;
  const source = diff ? <>
    {diff.reason ? <Text selectable style={text}>{issueMessage(translate, diff.issue) ?? diff.reason} ({translate("diffPanel.byteRange", { old: formatNumber(locale, diff.oldBytes), new: formatNumber(locale, diff.newBytes) })})</Text> : null}
    {diff.kind === "text" && !diff.hunks.length ? <Text style={text}>{translate("diffPanel.noTextChanges")}</Text> : null}
    {diff.kind === "text" ? <DiffCode diff={diff} full={full} colors={colors} touch={touch} blocked={blocked} appliedHunk={appliedHunk} onApply={hunkId => void execute({ hunkIds: [hunkId] }, action)} onDiscard={hunkId => setConfirm({ hunkIds: [hunkId] })} /> : null}
  </> : null;
  const content = <View testID="gittree-diff" style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0, padding: 10, gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text selectable style={{ ...text, flexGrow: 1, fontWeight: "600" }}>{diff?.originalPath ? `${diff.originalPath} → ` : ""}{request.path}</Text>
        <ScmIconButton colors={colors} touch={touch} icon="RefreshCw" label={translate("diffPanel.refreshDiff")} disabled={blocked} onPress={() => setRevision(value => value + 1)} />
        <ScmIconButton colors={colors} touch={touch} icon="X" label={translate("diffPanel.closeDiff")} disabled={job.busy || externalBusy} onPress={onClose} />
      </View>
      <View style={{ height: touch ? 44 : 26, flexDirection: "row", alignItems: "center" }}>
        <Text numberOfLines={1} style={{ flex: 1, color: colors.foregroundMuted }}>{request.group === "index" ? translate("diffPanel.headToIndex") : translate("diffPanel.indexToWorktree")}</Text>
        <JobInteraction inline job={job} error={error} colors={colors} touch={touch} />
      </View>
      {diff ? <>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <ScmIconButton colors={colors} touch={touch} icon={action === "stage" ? "Plus" : "Minus"} label={actionLabel} disabled={blocked} onPress={() => onFileAction(action, [request.path], { path: request.path, fingerprint: diff.fingerprint })} />
          {request.group === "worktree" ? <ScmIconButton colors={colors} touch={touch} icon="Undo2" label={translate("diffPanel.discardFile")} danger disabled={blocked} onPress={() => onFileAction("discard", [request.path], { path: request.path, fingerprint: diff.fingerprint })} /> : null}
          {!diff.image ? modes : null}
        </View>
        {confirm ? <ConfirmDialog colors={colors} title={translate("diffPanel.confirmDiscardSelection")} confirmLabel={translate("diffPanel.confirmDiscardSelection")} cancelLabel={translate("diffPanel.cancel")} onConfirm={() => void execute(confirm, "discard")} onCancel={() => setConfirm(null)} busy={busy || job.busy} disabled={!available} testID="gittree-selection-review">
          <Text selectable style={text}>{translate("diffPanel.discardTheSelectedUnstagedContentInThisFile")}</Text>
          <GitValue label={translate("quantities.hunks", { count: confirm.hunkIds.length })} value={request.path} style={text} />
          {request.group === "worktree" && !diff.oldExists && diff.newExists && diff.hunks.every(hunk => confirm.hunkIds.includes(hunk.id)) ? <GitValue label={`${translate("diffPanel.thisUntrackedFileWillBeDeleted")}:`} value={request.path} style={{ color: colors.statusDanger }} /> : null}
        </ConfirmDialog> : null}
        {diff.image ? <FileImagePreview key={JSON.stringify([request.repositoryId, request.group, request.path])} image={diff.image} scope={request} colors={colors} touch={touch}>
          {modes}{source}
        </FileImagePreview> : source}
      </> : null}
    </View>;
  return content;
}
