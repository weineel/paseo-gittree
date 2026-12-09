import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import type { Repository } from "../shared/discovery.ts";
import { historyMessageRpc, type HistoryRow } from "../shared/history.ts";
import { MenuPopup, type MenuPosition } from "./action-menu.tsx";
import { HistoryRefDialog } from "./history-ref-dialog.tsx";
import type { useHistorySession } from "./history-session.tsx";
import { useGitTreeTranslation } from "./i18n/index.ts";
import { useTooltipDismiss } from "./tooltip.tsx";

type Target = { position: MenuPosition; snapshotId: string; row: HistoryRow; parent?: string | null; agentId?: string };

export function useHistoryMenu({ workspaceId, repository, available, colors, sessionActions, onRefCreated }: {
  workspaceId: string; repository: Repository; available: boolean; colors: PluginTheme["colors"];
  sessionActions: ReturnType<typeof useHistorySession>; onRefCreated(): void;
}) {
  const { t } = useGitTreeTranslation();
  const toast = useToast();
  const readMessage = useRpc(historyMessageRpc);
  const dismissTooltip = useTooltipDismiss();
  const [target, setTarget] = useState<Target | null>(null);
  const [creation, setCreation] = useState<{ kind: "branch" | "tag"; row: HistoryRow } | null>(null);
  const close = useCallback(() => setTarget(null), []);

  const copyId = async (oid: string) => {
    try { await copyText(oid); }
    catch { toast.error(t("historyMenu.copyFailed")); }
  };
  const copyMessage = async ({ snapshotId, row }: Target) => {
    const message = readMessage({ workspaceId, repositoryId: repository.id, snapshotId, oid: row.oid }).then(result => result.message);
    try {
      if (typeof ClipboardItem === "function" && navigator.clipboard?.write) {
        // Begin the write during the click. Browsers may end user activation before the RPC returns.
        const text = message.then(value => new Blob([value], { type: "text/plain" }));
        void text.catch(() => {});
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]);
      } else {
        await copyText(await message);
      }
    } catch {
      await message.then(
        () => toast.error(t("historyMenu.copyFailed")),
        failure => toast.error(t("historyMenu.messageUnavailable", { reason: failure instanceof Error ? failure.message : String(failure) })),
      );
    }
  };
  const sessionAction = (action: "add" | "explain", { row, parent, agentId }: Target) => {
    sessionActions.start(action, { repositoryPath: repository.path, oid: row.oid, subject: row.subject || undefined, parent }, agentId);
  };
  return {
    close,
    open(position: MenuPosition, snapshotId: string, row: HistoryRow, parent?: string | null) {
      dismissTooltip?.();
      setTarget({ position, snapshotId, row, parent, agentId: sessionActions.focused() });
    },
    overlays: <>
      {target && <MenuPopup colors={colors} label={t("historyMenu.title")} position={target.position} atPointer onClose={close}
        hint={sessionActions.disabled ? sessionActions.disabledReason : undefined}
        items={[
          { label: t("historyMenu.copyId"), onPress: () => void copyId(target.row.oid) },
          { label: t("historyMenu.copyMessage"), disabled: !available, onPress: () => void copyMessage(target) },
          { label: t("workflow.actions.branch-create"), disabled: !available, divider: true, onPress: () => setCreation({ kind: "branch", row: target.row }) },
          { label: t("workflow.actions.tag-create"), disabled: !available, onPress: () => setCreation({ kind: "tag", row: target.row }) },
          { label: t("historyMenu.addToSession"), disabled: sessionActions.disabled, divider: true, onPress: () => sessionAction("add", target) },
          { label: t("historyMenu.explainChanges"), disabled: sessionActions.disabled, onPress: () => sessionAction("explain", target) },
        ]} />}
      {creation && <HistoryRefDialog {...creation} workspaceId={workspaceId} repository={repository} colors={colors} available={available}
        onClose={() => setCreation(null)} onCreated={onRefCreated} />}
    </>,
  };
}
