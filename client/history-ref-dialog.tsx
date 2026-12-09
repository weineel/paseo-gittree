import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Text } from "react-native";
import type { Repository } from "../shared/discovery.ts";
import type { HistoryRow } from "../shared/history.ts";
import type { WorkflowAction } from "../shared/workflow-data.ts";
import { workflowPreviewRpc, workflowRunRpc } from "../shared/workflows.ts";
import { useTouchControls } from "./button.tsx";
import { DialogButton, DialogFrame } from "./confirm-dialog.tsx";
import { GitValue } from "./git-value.tsx";
import { visibleGitText } from "./history-graph.tsx";
import { issueMessage, useGitTreeTranslation } from "./i18n/index.ts";
import { JobInteraction } from "./job-interaction.tsx";
import { ScmCheckbox } from "./scm-controls.tsx";
import { useTrackedJob } from "./use-job.ts";

export function HistoryRefDialog({ kind, row, workspaceId, repository, colors, available, onClose, onCreated }: {
  kind: "branch" | "tag"; row: HistoryRow; workspaceId: string; repository: Repository; colors: PluginTheme["colors"];
  available: boolean; onClose(): void; onCreated(): void;
}) {
  const { t } = useGitTreeTranslation();
  const touch = useTouchControls();
  const toast = useToast();
  const preview = useRpc(workflowPreviewRpc);
  const run = useRpc(workflowRunRpc);
  const job = useTrackedJob(`workflow:${repository.id}`, { key: "gitWorkflow" }, repository.path);
  const [name, setName] = useState("");
  const [checkout, setCheckout] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const locked = useRef(false);
  const mounted = useRef(false);
  const refresh = useRef(onCreated);
  refresh.current = onCreated;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const title = t(kind === "branch" ? "workflow.actions.branch-create" : "workflow.actions.tag-create");
  const nameLabel = t(kind === "branch" ? "workflow.newBranch" : "historyMenu.tagName");
  const canSubmit = available && !job.busy && !submitting && !!name.trim();
  const preparing = submitting && !job.busy;
  const showError = (message: string) => {
    if (mounted.current) setError(message);
    else toast.error(message);
  };
  const submit = async () => {
    if (!canSubmit || locked.current) return;
    const input = { workspaceId, repositoryId: repository.id };
    const action: WorkflowAction = kind === "branch" ? { kind: "branch.create", startOid: row.oid, name, checkout } : { kind: "tag.create", startOid: row.oid, name };
    locked.current = true;
    setSubmitting(true);
    setError("");
    try {
      const plan = await preview({ ...input, action });
      if (!mounted.current) return;
      if (plan.blockers.length) {
        setError(plan.blockers.map((message, index) => issueMessage(t, plan.blockerIssues?.[index] ?? undefined) ?? message).join("\n"));
        return;
      }
      const origin = { ...input, previewId: plan.previewId };
      const completed = await job.run(() => run({ ...origin, confirmed: false }), plan, origin);
      const result = completed.result?.type === "workflow" ? completed.result.result : undefined;
      if (result?.state !== "succeeded") {
        showError(issueMessage(t, result?.issueCode) ?? result?.error ?? completed.error ?? t("historyMenu.createFailed"));
        return;
      }
      toast.show(t(kind === "branch" ? "historyMenu.branchCreated" : "historyMenu.tagCreated", { name }), { variant: "success" });
      if (mounted.current) onClose();
      refresh.current();
    } catch (failure) {
      showError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      locked.current = false;
      if (mounted.current) setSubmitting(false);
    }
  };

  const text = { color: colors.foreground, fontSize: 13 };
  const subject = visibleGitText(row.subject);
  return <DialogFrame colors={colors} title={title} subtitle={repository.path} closeLabel={t("workflow.close")} onClose={onClose} busy={preparing}
    testID="gittree-history-create-ref" footer={<>
      <DialogButton colors={colors} label={t(submitting ? "workflow.close" : "common.cancel")} onPress={onClose} disabled={preparing} />
      <DialogButton colors={colors} label={title} onPress={() => void submit()} primary disabled={!canSubmit} />
    </>}>
    <Text style={text}>{t("historyMenu.targetCommit")}</Text>
    {subject ? <GitValue value={subject} style={text} /> : null}
    <GitValue value={row.oid} style={{ ...text, color: colors.foregroundMuted, fontFamily: "monospace" }} />
    <Text style={text}>{nameLabel}</Text>
    <TextInput autoFocus accessibilityLabel={nameLabel} value={name} onChangeText={setName} onSubmitEditing={() => void submit()}
      autoCapitalize="none" autoCorrect={false} editable={!submitting} maxLength={1024}
      style={{ ...text, minHeight: touch ? 44 : 34, paddingHorizontal: 8, backgroundColor: colors.surface0, borderColor: colors.border, borderWidth: 1, borderRadius: 4 }} />
    {kind === "branch" ? <ScmCheckbox colors={colors} label={t("workflow.checkoutNew")} checked={checkout} disabled={submitting} onPress={() => setCheckout(!checkout)} /> : null}
    {error && <Text accessibilityRole="alert" style={{ ...text, color: colors.statusDanger }}>{error}</Text>}
    {submitting && job.busy && <JobInteraction job={job} colors={colors} repositoryPath={repository.path} beforeOpenLog={onClose} />}
  </DialogFrame>;
}
