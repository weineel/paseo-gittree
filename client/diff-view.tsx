import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings, useSubscription, useTabState } from "@getpaseo/plugin/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { z } from "zod";
import { applyChangesRpc, previewChangesRpc, type ChangePreview } from "../shared/changes.ts";
import { scanWatch } from "../shared/discovery.ts";
import { preferences } from "../shared/preferences.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { DiffPanel } from "./diff-panel.tsx";
import type { createDiffNavigation, SourceScan } from "./diff-navigation.ts";
import { JobInteraction } from "./job-interaction.tsx";
import { useTrackedJob } from "./use-job.ts";

const requestSchema = z.object({ workspaceId: z.string(), repositoryId: z.string(), path: z.string().min(1), group: z.enum(["index", "worktree"]) }).nullable();

/** Keep an independent read lease only when no SCM panel is mounted. */
function DiffScan({ workspaceId, exclusions, onChange }: { workspaceId: string; exclusions: string[]; onChange(scan: SourceScan): void }) {
  const [revision, setRevision] = useState(0);
  const subscription = useSubscription(scanWatch, { workspaceId, exclusions, revision }, value => {
    if (value.phase === "watching") onChange({ available: true, repositories: value.repositories.map(({ id, path }) => ({ id, path })) });
  });
  useEffect(() => { onChange({ available: false, repositories: [] }); }, []);
  useEffect(() => {
    if (subscription.status !== "error" && subscription.status !== "closed") return;
    onChange({ available: false, repositories: [] });
    const timer = setTimeout(() => setRevision(value => value + 1), 1000);
    return () => clearTimeout(timer);
  }, [subscription]);
  return null;
}

export function DiffView({ requests, onBack, ...props }: PluginWorkspacePanelProps & { requests: ReturnType<typeof createDiffNavigation>; onBack(): void }) {
  const { workspaceId, host, theme, layout, tab } = props;
  const colors = theme.colors;
  const settings = useSettings(preferences);
  const language = settings.status === "ready" ? settings.values.language : "en";
  const zh = language === "zh-CN";
  const touch = layout.platform !== "web" || layout.compact;
  const pending = useSyncExternalStore(requests.subscribe, () => requests.get(host.id, workspaceId));
  const source = useSyncExternalStore(requests.subscribe, () => requests.source(host.id, workspaceId));
  const [saved, save] = useTabState(tab, requestSchema, null);
  const request = pending ?? (saved?.workspaceId === workspaceId ? saved : null);
  useEffect(() => { if (pending && (saved?.workspaceId !== pending.workspaceId || saved.repositoryId !== pending.repositoryId || saved.path !== pending.path || saved.group !== pending.group)) save(pending); }, [pending, saved, save]);
  const preview = useRpc(previewChangesRpc), apply = useRpc(applyChangesRpc);
  const job = useTrackedJob();
  const [revision, setRevision] = useState(0);
  const [fallbackScan, setFallbackScan] = useState<SourceScan | null>(null);
  const [selectionBusy, setSelectionBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [review, setReview] = useState<ChangePreview | null>(null);
  const [messages, setMessages] = useState<string[]>([]);
  useEffect(() => { setMessages([]); setReview(null); }, [pending]);
  const exclusions = settings.status === "ready" ? settings.values.workspaces[workspaceId]?.exclusions ?? [] : [];
  useEffect(() => { if (source) setFallbackScan(null); }, [source]);
  const scan = source ?? fallbackScan;
  const available = scan?.available ?? false;
  const busy = job.busy || selectionBusy || preparing;
  useEffect(() => {
    requests.setBusy(host.id, workspaceId, busy);
    tab.setModified(busy);
    return () => { requests.setBusy(host.id, workspaceId, false); tab.setModified(false); };
  }, [busy, requests, host.id, workspaceId, tab.setModified]);
  const execute = async (plan: ChangePreview) => {
    if (!request || !available || job.busy) return;
    setReview(null); setMessages([]);
    try {
      const result = await job.run(() => apply({ workspaceId, repositoryId: request.repositoryId, previewId: plan.previewId }));
      if (result.result?.type !== "changes") throw new Error(result.error ?? "The operation did not return its actual file result.");
      setMessages([...result.result.results.map(item => `${item.ok ? "✓" : "✗"} ${item.path}${item.error ? `: ${item.error}` : ""}`), ...(result.result.statusError ? [result.result.statusError] : []), ...(result.error ? [result.error] : [])]);
      setRevision(value => value + 1);
    } catch (reason) { setMessages([String(reason instanceof Error ? reason.message : reason)]); }
  };
  if (!request) return <Text style={{ color: colors.foreground, padding: 16 }}>{zh ? "从 GitTree 变更列表选择文件。" : "Select a file from GitTree changes."}</Text>;
  return <View testID="gittree-diff-view" style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}>
    {!source ? <DiffScan workspaceId={workspaceId} exclusions={exclusions} onChange={setFallbackScan} /> : null}
    <Text selectable style={{ color: colors.foregroundMuted, paddingHorizontal: 10, paddingTop: 8, fontSize: 12 }}>{scan?.repositories.find(repository => repository.id === request.repositoryId)?.path ?? (zh ? "正在定位仓库…" : "Locating repository…")}</Text>
    {messages.length ? <Text accessibilityLiveRegion="polite" selectable style={{ color: colors.foreground, padding: 8 }}>{messages.join("\n")}</Text> : null}
    <JobInteraction job={job} colors={colors} language={language} compact touch={touch} />
    <DiffPanel key={JSON.stringify([request.repositoryId, request.group, request.path, requests.revision(host.id, workspaceId)])} request={request} colors={colors} language={language} touch={touch} available={available} externalBusy={preparing || job.busy} refreshRevision={revision} onBusyChange={setSelectionBusy} onClose={onBack}
      onFileAction={async (action, paths, expectedDiff) => {
        if (busy || !available) return;
        setPreparing(true); setMessages([]);
        try {
          const plan = await preview({ ...request, paths, action, expectedDiff });
          if (action === "discard") setReview(plan); else await execute(plan);
        } catch (reason) { setMessages([String(reason instanceof Error ? reason.message : reason)]); }
        finally { setPreparing(false); }
      }} />
    {review ? <ConfirmDialog colors={colors} title={zh ? "确认丢弃未暂存更改" : "Confirm discard unstaged changes"} confirmLabel={zh ? "确认丢弃这些文件" : "Confirm discard these files"} cancelLabel={zh ? "取消" : "Cancel"} onCancel={() => setReview(null)} onConfirm={() => void execute(review)} disabled={!available || !review.targets.length} testID="gittree-discard-review">
      <Text style={{ color: colors.foreground }}>{zh ? "已暂存内容会保留，列出的未跟踪文件将被删除。" : "Staged content is preserved. Listed untracked files will be deleted."}</Text>
      {review.targets.map(target => <Text selectable key={target.path} style={{ color: colors.foreground }}>{target.deleteUntracked ? zh ? "删除未跟踪文件: " : "Delete untracked file: " : ""}{target.path}</Text>)}
      {review.issues.map(issue => <Text selectable key={issue.path} style={{ color: colors.statusDanger }}>{issue.path}: {issue.error}</Text>)}
    </ConfirmDialog> : null}
  </View>;
}
