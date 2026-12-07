import { GitValue } from "./git-value.tsx";
import { useGitTreeTranslation } from "./i18n/index.ts";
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
import { IssueDetails, useDiagnostic, LogNotice } from "./diagnostics.tsx";
import { useTrackedJob } from "./use-job.ts";

/** One worktree owns its file operations; another repository remains usable. */
export function RepositoryChanges({ workspaceId, repository, colors, touch, available, preferences, collapsed, search, onToggleCollapse, onOpenDiff, onOpenConflict }: {
  workspaceId: string; repository: Repository; colors: PluginTheme["colors"]; touch: boolean; available: boolean;
  preferences: WorkspacePreferences; collapsed: string[]; search: string; onToggleCollapse(id: string): void; onOpenDiff(request: DiffRequest): void; onOpenConflict(paths: string[], directory?: string): void;
}) {
  const { t: translate } = useGitTreeTranslation();
  const preview = useRpc(previewChangesRpc), apply = useRpc(applyChangesRpc);
  const job = useTrackedJob(`files:${repository.id}`, { key: "fileChanges" }, repository.path);
  const [pending, setPending] = useSessionState<PendingFileAction | null>(`pending-files:${repository.id}`, null);
  const [review, setReview] = useState<ChangePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const busy = !!pending || job.busy;
  useDiagnostic(readError, "fileChanges", repository.path);
  const execute = async (plan: ChangePreview) => {
    setReview(null);
    const target: PendingFileAction = { action: plan.action, group: plan.action === "unstage" ? "index" : "worktree", paths: plan.targets.map(file => file.path) };
    setPending(target);
    try {
      const result = await job.run(() => apply({ workspaceId, repositoryId: repository.id, previewId: plan.previewId }), null, { workspaceId, repositoryId: repository.id, previewId: plan.previewId });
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
    {!repository.status ? null : !repository.status.changes.length ? <Text style={{ color: colors.foregroundMuted, fontSize: 12, padding: 10, paddingLeft: changeRowIndent(1) }}>{translate("repositoryChanges.noLocalChanges")}</Text> : (["conflict", "index", "worktree"] as const).filter(group => groupChanges(repository.status?.changes ?? [])[group].length).map(group => <ChangeTree key={group} colors={colors} repository={repository} disabled={busy || !available} pending={pending} touch={touch} group={group} view={preferences.view} compactFolders={preferences.compactFolders} collapsed={collapsed} search={search} onToggleCollapse={onToggleCollapse} onOpenFile={change => group === "conflict" ? onOpenConflict([change.path]) : onOpenDiff({ workspaceId, repositoryId: repository.id, repositoryPath: repository.path, path: change.path, group })} onAction={(operation, paths, scope) => void action(group, operation, paths, scope)} />)}
    <LogNotice error={error} colors={colors} />
    <JobInteraction job={job} colors={colors} repositoryPath={repository.path} compact touch={touch} />
    {review ? <ConfirmDialog colors={colors} title={translate("discardChanges.confirmDiscardUnstagedChanges")} confirmLabel={translate("discardChanges.confirmDiscardTheseFiles")} cancelLabel={translate("discardChanges.cancel")} onCancel={() => setReview(null)} onConfirm={() => void execute(review)} busy={busy} disabled={!available || !review.targets.length} testID="gittree-discard-review">
      <Text selectable style={{ color: colors.foreground }}>{repository.path}</Text>
      <Text style={{ color: colors.foreground }}>{translate("discardChanges.stagedContentIsPreservedListedUntrackedFilesWill")}</Text>
      {review.targets.map(target => <GitValue key={target.path} label={target.deleteUntracked ? translate("discardChanges.deleteUntrackedFile") : undefined} value={target.originalPath ? `${target.originalPath} → ${target.path}` : target.path} style={{ color: colors.foreground }} />)}
      {review.issues.map(issue => <IssueDetails key={issue.path} issue={issue.code} path={issue.path} fallback={issue.error} diagnostic={issue.code === "GIT_EXIT" ? issue.error : undefined} style={{ color: colors.statusDanger }} />)}
    </ConfirmDialog> : null}
  </View>;
}
