import { GitValue } from "./git-value.tsx";
import { useGitTreeTranslation } from "./i18n/index.ts";
import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings, useTabState } from "@getpaseo/plugin/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { HistoryDiffPanel } from "./history-diff.tsx";
import { applyChangesRpc, previewChangesRpc, type ChangePreview } from "../shared/changes.ts";
import { preferences } from "../shared/preferences.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { DiffPanel } from "./diff-panel.tsx";
import { diffRequestSchema, sameTarget, type createDiffNavigation } from "./diff-navigation.ts";
import { JobInteraction } from "./job-interaction.tsx";
import { useTrackedJob } from "./use-job.ts";
import { IssueDetails, useDiagnostic } from "./diagnostics.tsx";
import { useRepositories } from "./use-repositories.ts";
import { useControlDensity } from "./button.tsx";
import { TooltipHost } from "./tooltip.tsx";

const requestSchema = diffRequestSchema.nullable();

export function DiffView({ requests, onBack, ...props }: PluginWorkspacePanelProps & { requests: ReturnType<typeof createDiffNavigation>; onBack(): void }) {
  const { t: translate } = useGitTreeTranslation();
  const { workspaceId, host, theme, layout, tab } = props;
  const colors = theme.colors;
  const settings = useSettings(preferences);
  const touch = useControlDensity(layout);
  const pending = useSyncExternalStore(requests.subscribe, () => requests.get(host.id, workspaceId));
  const [saved, save] = useTabState(tab, requestSchema, null);
  const request = pending ?? (saved?.workspaceId === workspaceId ? saved : null);
  useEffect(() => { if (pending && (!saved || !sameTarget(saved, pending))) save(pending); }, [pending, saved, save]);
  const preview = useRpc(previewChangesRpc), apply = useRpc(applyChangesRpc);
  const job = useTrackedJob(`diff-files:${request?.repositoryId}:${request?.group}:${request?.path}`, { key: "diffFiles" }, request?.repositoryPath ?? request?.repositoryId);
  const [revision, setRevision] = useState(0);
  const [selectionBusy, setSelectionBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [review, setReview] = useState<ChangePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  useEffect(() => { setError(null); setReadError(null); setReview(null); }, [pending]);
  useDiagnostic(readError, "diffResult", request?.repositoryPath ?? request?.repositoryId);
  const exclusions = settings.status === "ready" ? settings.values.workspaces[workspaceId]?.exclusions ?? [] : [];
  const { state: scan, ready } = useRepositories(workspaceId, exclusions, request ? { id: request.repositoryId, path: request.repositoryPath, ...(request.group === "history" ? {} : { file: request.path, group: request.group }) } : undefined, false, { summary: true });
  const repository = scan?.repositories.find(repository => repository.id === request?.repositoryId);
  const available = !!repository && ready(repository);
  const busy = job.busy || selectionBusy || preparing;
  useEffect(() => {
    requests.setBusy(host.id, workspaceId, busy);
    tab.setModified(busy);
    return () => { requests.setBusy(host.id, workspaceId, false); tab.setModified(false); };
  }, [busy, requests, host.id, workspaceId, tab.setModified]);
  const execute = async (plan: ChangePreview) => {
    if (!request || !available || job.busy) return;
    setReview(null); setError(null);
    try {
      const result = await job.run(() => apply({ workspaceId, repositoryId: request.repositoryId, previewId: plan.previewId }), null, { workspaceId, repositoryId: request.repositoryId, previewId: plan.previewId });
      if (result.result?.type !== "changes") throw new Error(result.error ?? "The operation did not return its actual file result.");
      setRevision(value => value + 1);
    } catch (reason) { setError(String(reason instanceof Error ? reason.message : reason)); }
  };
  if (!request) return <Text style={{ color: colors.foreground, padding: 16 }}>{translate("diffView.selectAFileFromGittreeChanges")}</Text>;
  return <TooltipHost colors={colors} touch={touch}><View testID="gittree-diff-view" style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}>
    <View style={{ height: touch ? 44 : 28, paddingHorizontal: 10, flexDirection: "row", alignItems: "center" }}>
      <Text selectable numberOfLines={1} style={{ flex: 1, color: colors.foregroundMuted, fontSize: 12 }}>{repository?.path ?? request.repositoryPath ?? ""}</Text>
      <JobInteraction inline job={job} error={error} colors={colors} touch={touch} />
    </View>
    {request.group === "history" ? <HistoryDiffPanel key={request.fileToken} request={request} colors={colors} touch={touch} available={available} onBack={onBack} /> : <DiffPanel key={JSON.stringify([request.repositoryId, request.group, request.path])} request={request} colors={colors} touch={touch} available={available} externalBusy={preparing || job.busy} refreshRevision={JSON.stringify([revision, requests.revision(host.id, workspaceId), scan?.diffVersion])} onBusyChange={setSelectionBusy} onClose={onBack}
      onFileAction={async (action, paths, expectedDiff) => {
        if (busy || !available) return;
        setPreparing(true); setError(null); setReadError(null);
        try {
          const plan = await preview({ ...request, paths, action, expectedDiff });
          if (action === "discard") setReview(plan); else await execute(plan);
        } catch (reason) { const message = String(reason instanceof Error ? reason.message : reason); setError(message); setReadError(message); }
        finally { setPreparing(false); }
      }} />}
    {review ? <ConfirmDialog colors={colors} title={translate("discardChanges.confirmDiscardUnstagedChanges")} confirmLabel={translate("discardChanges.confirmDiscardTheseFiles")} cancelLabel={translate("discardChanges.cancel")} onCancel={() => setReview(null)} onConfirm={() => void execute(review)} disabled={!available || !review.targets.length} testID="gittree-discard-review">
      <Text style={{ color: colors.foreground }}>{translate("discardChanges.stagedContentIsPreservedListedUntrackedFilesWill")}</Text>
      {review.targets.map(target => <GitValue key={target.path} label={target.deleteUntracked ? translate("discardChanges.deleteUntrackedFile") : undefined} value={target.path} style={{ color: colors.foreground }} />)}
      {review.issues.map(issue => <IssueDetails key={issue.path} issue={issue.code} path={issue.path} fallback={issue.error} diagnostic={issue.code === "GIT_EXIT" ? issue.error : undefined} style={{ color: colors.statusDanger }} />)}
    </ConfirmDialog> : null}
  </View></TooltipHost>;
}
