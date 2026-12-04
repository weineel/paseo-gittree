import { useRpc } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { Text, View } from "react-native";
import type { Repository } from "../shared/discovery.ts";
import { applyChangesRpc, previewChangesRpc, type ChangePreview } from "../shared/changes.ts";
import { changeRowIndent } from "./change-row.tsx";
import { ChangeTree, type ChangeAction, type PendingFileAction } from "./change-tree.tsx";
import { useSessionState } from "./session-context.tsx";
import { groupChanges, type ChangeGroup } from "./tree-model.ts";
import type { DiffRequest } from "./diff-panel.tsx";
import type { WorkspacePreferences } from "../shared/preferences.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { JobInteraction } from "./job-interaction.tsx";
import { useDiagnostic, LogNotice } from "./diagnostics.tsx";
import { useTrackedJob } from "./use-job.ts";

/** One worktree owns its file operations; another repository remains usable. */
export function RepositoryChanges({ workspaceId, repository, colors, language, touch, available, preferences, collapsed, search, onToggleCollapse, onOpenDiff, onOpenConflict }: {
  workspaceId: string; repository: Repository; colors: PluginTheme["colors"]; language: "en" | "zh-CN"; touch: boolean; available: boolean;
  preferences: WorkspacePreferences; collapsed: string[]; search: string; onToggleCollapse(id: string): void; onOpenDiff(request: DiffRequest): void; onOpenConflict(paths: string[], directory?: string): void;
}) {
  const preview = useRpc(previewChangesRpc), apply = useRpc(applyChangesRpc);
  const job = useTrackedJob(`files:${repository.id}`, "File changes", repository.path);
  const [pending, setPending] = useSessionState<PendingFileAction | null>(`pending-files:${repository.id}`, null);
  const [review, setReview] = useState<ChangePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const busy = !!pending || job.busy, zh = language === "zh-CN";
  useDiagnostic(readError, "File changes", repository.path);
  const execute = async (plan: ChangePreview) => {
    setReview(null);
    const target: PendingFileAction = { action: plan.action, group: plan.action === "unstage" ? "index" : "worktree", paths: plan.targets.map(file => file.path) };
    setPending(target);
    try {
      const result = await job.run(() => apply({ workspaceId, repositoryId: repository.id, previewId: plan.previewId }), target, { workspaceId, repositoryId: repository.id, previewId: plan.previewId });
      if (result.result?.type !== "changes") throw new Error(result.error ?? "Git operation did not return its actual file result.");
    } catch (reason) { setError(String(reason instanceof Error ? reason.message : reason)); }
    finally { setPending(null); }
  };
  const action = async (group: ChangeGroup, action: ChangeAction, paths: string[], scope?: { directory: string }) => {
    if (busy || !available) return;
    if (group === "conflict") { onOpenConflict(paths, scope?.directory); return; }
    setPending({ action, group, paths }); setError(null); setReadError(null);
    try {
      const plan = await preview({ workspaceId, repositoryId: repository.id, group: group === "index" ? "index" : "worktree", paths, action, directoryScope: scope?.directory });
      if (action === "discard") { setReview(plan); setPending(null); } else await execute(plan);
    } catch (reason) { setPending(null); const message = String(reason instanceof Error ? reason.message : reason); setError(message); setReadError(message); }
  };
  return <View testID={`gittree-file-actions-${repository.id}`} aria-busy={busy}>
    {!repository.status ? null : !repository.status.changes.length ? <Text style={{ color: colors.foregroundMuted, fontSize: 12, padding: 10, paddingLeft: changeRowIndent(2) }}>{zh ? "没有本地变更" : "No local changes"}</Text> : (["conflict", "index", "worktree"] as const).filter(group => groupChanges(repository.status?.changes ?? [])[group].length).map(group => <ChangeTree key={group} colors={colors} repository={repository} disabled={busy || !available} pending={pending} touch={touch} group={group} view={preferences.view} compactFolders={preferences.compactFolders} collapsed={collapsed} search={search} language={language} onToggleCollapse={onToggleCollapse} onOpenFile={change => group === "conflict" ? onOpenConflict([change.path]) : onOpenDiff({ workspaceId, repositoryId: repository.id, repositoryPath: repository.path, path: change.path, group })} onAction={(operation, paths, scope) => void action(group, operation, paths, scope)} />)}
    <LogNotice error={error} colors={colors} language={language} />
    <JobInteraction job={job} colors={colors} language={language} repositoryPath={repository.path} compact touch={touch} />
    {review ? <ConfirmDialog colors={colors} title={zh ? "确认丢弃未暂存更改" : "Confirm discard unstaged changes"} confirmLabel={zh ? "确认丢弃这些文件" : "Confirm discard these files"} cancelLabel={zh ? "取消" : "Cancel"} onCancel={() => setReview(null)} onConfirm={() => void execute(review)} busy={busy} disabled={!available || !review.targets.length} testID="gittree-discard-review">
      <Text selectable style={{ color: colors.foreground }}>{repository.path}</Text>
      <Text style={{ color: colors.foreground }}>{zh ? "保留已暂存部分；列出的未跟踪文件将被删除。" : "Staged content is preserved. Listed untracked files will be deleted."}</Text>
      {review.targets.map(target => <Text selectable key={target.path} style={{ color: colors.foreground }}>{target.deleteUntracked ? zh ? "删除未跟踪文件: " : "Delete untracked file: " : ""}{target.originalPath ? `${target.originalPath} → ` : ""}{target.path}</Text>)}
      {review.issues.map(issue => <Text key={issue.path} style={{ color: colors.statusDanger }}>{issue.path}: {issue.error}</Text>)}
    </ConfirmDialog> : null}
  </View>;
}
