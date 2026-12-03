import { useDiagnostic, LogNotice, ViewLogButton } from "./diagnostics.tsx";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Text } from "react-native";
import { resolutionApplyRpc, resolutionPreviewRpc, type ResolutionReview } from "../shared/conflicts.ts";
import { useTrackedJob } from "./use-job.ts";
import { JobInteraction } from "./job-interaction.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";

export interface ResolutionRequest { workspaceId: string; repositoryId: string; paths: string[]; directoryScope?: string }
export function ResolutionReviewPanel({ request, colors, language, available = true, onClose }: { request: ResolutionRequest; colors: PluginTheme["colors"]; language: "en" | "zh-CN"; available?: boolean; onClose(): void }) {
  const zh = language === "zh-CN";
  const preview = useRpc(resolutionPreviewRpc), apply = useRpc(resolutionApplyRpc);
  const job = useTrackedJob(`resolution:${request.repositoryId}`, "Resolve conflicts", request.repositoryId);
  const [review, setReview] = useState<ResolutionReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  useDiagnostic(readError, "Conflict resolution", request.repositoryId);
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
  return <ConfirmDialog colors={colors} title={zh ? "标记冲突已解决" : "Mark conflicts resolved"} confirmLabel={review ? zh ? "确认标记这些文件已解决" : "Confirm mark these files resolved" : undefined} cancelLabel={review ? zh ? "取消" : "Cancel" : zh ? "关闭" : "Close"} onConfirm={review ? () => void execute() : undefined} onCancel={onClose} busy={job.busy} disabled={!available || !review?.targets.length} testID="gittree-resolution-review">
      <Text style={text}>{zh ? "仅把下列文件在磁盘上的当前内容暂存为解决结果，不自动编辑文件或继续 Git 操作。已删除的文件会暂存删除。" : "Stage only these files' current contents as the resolution. Files are not edited and the Git operation is not continued automatically. Missing files stage their deletion."}</Text>
      <LogNotice error={error} colors={colors} language={language} beforeOpen={onClose} />
      <ViewLogButton colors={colors} language={language} beforeOpen={onClose} />
      {review?.targets.map(target => <Text key={target.path} selectable style={text}>{target.path}{target.missing ? zh ? " — 将标记删除解决" : " — stage deletion" : ""}{target.markers ? zh ? " — 仍有冲突标记，请检查" : " — conflict markers remain; inspect first" : ""}</Text>)}
      {review?.issues.map(issue => <Text key={issue.path} selectable style={text}>{issue.path}: {issue.error}</Text>)}
      <JobInteraction job={job} colors={colors} language={language} beforeOpenLog={onClose} />
  </ConfirmDialog>;
}
