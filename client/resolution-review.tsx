import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, Text, View } from "react-native";
import { resolutionApplyRpc, resolutionPreviewRpc, type ResolutionReview } from "../shared/conflicts.ts";
import { useTrackedJob } from "./use-job.ts";
import { JobInteraction } from "./job-interaction.tsx";

export interface ResolutionRequest { workspaceId: string; repositoryId: string; paths: string[]; directoryScope?: string }
export function ResolutionReviewPanel({ request, colors, language, available = true, onClose }: { request: ResolutionRequest; colors: PluginTheme["colors"]; language: "en" | "zh-CN"; available?: boolean; onClose(): void }) {
  const zh = language === "zh-CN";
  const preview = useRpc(resolutionPreviewRpc), apply = useRpc(resolutionApplyRpc);
  const job = useTrackedJob();
  const [review, setReview] = useState<ResolutionReview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<string[]>([]);
  const text = { color: colors.foreground };
  const button = { minHeight: 44, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 6 };
  useEffect(() => {
    let live = true;
    void preview(request).then(value => { if (live) setReview(value); }, reason => { if (live) setError(String(reason instanceof Error ? reason.message : reason)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [preview, request]);
  const execute = async () => {
    if (!review || job.busy || !available) return;
    const plan = review; setReview(null); setError(null);
    try {
      const completed = await job.run(() => apply({ workspaceId: request.workspaceId, repositoryId: request.repositoryId, previewId: plan.previewId }));
      if (completed.result?.type !== "conflict" || completed.result.action !== "resolved") throw new Error(completed.error ?? "The conflict operation did not return its actual result.");
      setResults([...(completed.result.results ?? []).map(item => `${item.ok ? "✓" : "✗"} ${item.path}${item.error ? `: ${item.error}` : ""}`), ...(completed.result.statusError ? [completed.result.statusError] : []), ...(completed.error ? [completed.error] : [])]);
    } catch (reason) { setError(String(reason instanceof Error ? reason.message : reason)); }
  };
  return <Modal visible animationType="fade" onRequestClose={() => { if (!job.busy) onClose(); }}>
    <ScrollView testID="gittree-resolution-review" style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={{ padding: 20, gap: 12 }}>
      <Text style={{ ...text, fontSize: 20 }}>{zh ? "标记冲突已解决" : "Mark conflicts resolved"}</Text>
      <Text style={text}>{zh ? "仅把下列文件在磁盘上的当前内容暂存为解决结果，不自动编辑文件或继续 Git 操作。已删除的文件会暂存删除。" : "Stage only these files' current contents as the resolution. Files are not edited and the Git operation is not continued automatically. Missing files stage their deletion."}</Text>
      {loading ? <Text style={text}>{zh ? "正在核对冲突范围…" : "Checking the conflict scope…"}</Text> : null}
      {error ? <Text accessibilityRole="alert" selectable style={text}>{error}</Text> : null}
      {review?.targets.map(target => <Text key={target.path} selectable style={text}>{target.path}{target.missing ? zh ? " — 将标记删除解决" : " — stage deletion" : ""}{target.markers ? zh ? " — 仍有冲突标记，请检查" : " — conflict markers remain; inspect first" : ""}</Text>)}
      {review?.issues.map(issue => <Text key={issue.path} selectable style={text}>{issue.path}: {issue.error}</Text>)}
      {results.map((result, index) => <Text selectable key={index} style={text}>{result}</Text>)}
      <JobInteraction job={job} colors={colors} language={language} />
      {review ? <Pressable accessibilityRole="button" disabled={job.busy || !available || !review.targets.length} style={button} onPress={() => void execute()}><Text style={text}>{zh ? "确认标记这些文件已解决" : "Confirm mark these files resolved"}</Text></Pressable> : null}
      <Pressable accessibilityRole="button" disabled={job.busy} style={button} onPress={onClose}><Text style={text}>{review ? zh ? "取消" : "Cancel" : zh ? "关闭" : "Close"}</Text></Pressable>
    </ScrollView>
  </Modal>;
}
