import { useGitTreeTranslation } from "./i18n/index.ts";
import { IssueDetails, useDiagnostic, LogNotice, ViewLogButton } from "./diagnostics.tsx";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Text } from "react-native";
import { resolutionApplyRpc, resolutionPreviewRpc, type ResolutionReview } from "../shared/conflicts.ts";
import { useTrackedJob } from "./use-job.ts";
import { JobInteraction } from "./job-interaction.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";

export interface ResolutionRequest { workspaceId: string; repositoryId: string; paths: string[]; directoryScope?: string }
export function ResolutionReviewPanel({ request, colors, available = true, onClose }: { request: ResolutionRequest; colors: PluginTheme["colors"]; available?: boolean; onClose(): void }) {
  const { t: translate } = useGitTreeTranslation();
  const preview = useRpc(resolutionPreviewRpc), apply = useRpc(resolutionApplyRpc);
  const job = useTrackedJob(`resolution:${request.repositoryId}`, { key: "resolveConflicts" }, request.repositoryId);
  const [review, setReview] = useState<ResolutionReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  useDiagnostic(readError, "conflictResolution", request.repositoryId);
  const text = { color: colors.foreground };
  useEffect(() => {
    let live = true;
    void preview(request).then(value => { if (live) setReview(value); }, reason => { if (live) { const message = String(reason instanceof Error ? reason.message : reason); setError(message); setReadError(message); } });
    return () => { live = false; };
  }, [preview, request]);
  const execute = async () => {
    if (!review || job.busy || !available) return;
    const plan = review; setReview(null); setError(null);
    try {
      const completed = await job.run(() => apply({ workspaceId: request.workspaceId, repositoryId: request.repositoryId, previewId: plan.previewId }), null, { workspaceId: request.workspaceId, repositoryId: request.repositoryId, previewId: plan.previewId });
      if (completed.result?.type !== "conflict" || completed.result.action !== "resolved") throw new Error(completed.error ?? "The conflict operation did not return its actual result.");
    } catch (reason) { setError(String(reason instanceof Error ? reason.message : reason)); }
  };
  return <ConfirmDialog colors={colors} title={translate("resolutionReview.markConflictsResolved")} confirmLabel={review ? translate("resolutionReview.confirmMarkTheseFilesResolved") : undefined} cancelLabel={review ? translate("resolutionReview.cancel") : translate("resolutionReview.close")} onConfirm={review ? () => void execute() : undefined} onCancel={onClose} busy={job.busy} disabled={!available || !review?.targets.length} testID="gittree-resolution-review">
      <Text style={text}>{translate("resolutionReview.stageOnlyTheseFilesCurrentContentsAsThe")}</Text>
      <LogNotice error={error} colors={colors} beforeOpen={onClose} />
      <ViewLogButton colors={colors} beforeOpen={onClose} />
      {review?.targets.map(target => <Text key={target.path} selectable style={text}>{target.path}{target.missing ? translate("resolutionReview.stageDeletion") : ""}{target.markers ? translate("resolutionReview.conflictMarkersRemainInspectFirst") : ""}</Text>)}
      {review?.issues.map(issue => <IssueDetails key={issue.path} issue={issue.code} path={issue.path} fallback={issue.error} diagnostic={issue.code === "GIT_EXIT" ? issue.error : undefined} style={text} />)}
      <JobInteraction job={job} colors={colors} beforeOpenLog={onClose} />
  </ConfirmDialog>;
}
