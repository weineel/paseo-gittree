import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, useAgents, usePaseo, type AgentRef, type PluginHostNavigationActions } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { FeedbackButton, useTouchControls } from "./button.tsx";
import { DialogButton, DialogFrame } from "./confirm-dialog.tsx";
import { appendCommitReference, commitExplanation, commitReference, focusedHistorySession, requestCommitExplanation, sessionComposer, type HistoryComposers, type HistorySessionTarget } from "./history-session-actions.ts";
import { useGitTreeTranslation } from "./i18n/index.ts";

type Colors = PluginTheme["colors"];
type SessionAction = "add" | "explain";
type SessionRequest = { action: SessionAction; target: HistorySessionTarget; recipient?: AgentRef };
type SessionStatus = { workspaceId?: string | null; status: string; background?: boolean };
export type { HistorySessionTarget } from "./history-session-actions.ts";

export function useHistorySession({ workspaceId, hostId, colors, navigation, composers }: {
  workspaceId: string; hostId: string; colors: Colors; navigation?: PluginHostNavigationActions; composers: HistoryComposers;
}) {
  const { t: translate } = useGitTreeTranslation();
  const paseo = usePaseo();
  const toast = useToast();
  const inWorkspace = (session: SessionStatus) => session.workspaceId === workspaceId && !session.background && session.status !== "closed" && session.status !== "initializing";
  const sessions = useAgents({ hosts: [hostId], where: inWorkspace, orderBy: ["lastActivityAt", "desc"] });
  const candidates = sessions.filter(ref => sessionComposer(composers, ref.id));
  const [request, setRequest] = useState<SessionRequest | null>(null);
  const running = useRef<SessionRequest | null>(null);
  const unavailable = translate("historySession.sessionUnavailable");
  const openSession = translate("historySession.openSessionFirst");

  useEffect(() => {
    const recipient = request?.recipient;
    if (!request || !recipient || running.current === request) return;
    running.current = request;
    const { action, target } = request;
    const perform = async () => {
      if (recipient.hostId !== hostId || !sessionComposer(composers, recipient.id)) {
        toast.error(unavailable);
        return;
      }
      const agent = paseo.agents.ref(recipient);
      const state = await agent.refresh();
      if (!state || state.agent.archivedAt || !inWorkspace(state.agent)) {
        toast.error(unavailable);
        return;
      }
      const labels = {
        repository: translate("historySession.repository"), commit: translate("historySession.commit"), subject: translate("historySession.subject"),
      };
      if (action === "add") {
        if (!await appendCommitReference(composers, recipient.id, commitReference(target, labels))) toast.error(unavailable);
        return;
      }
      const prompt = commitExplanation(target, {
        ...labels, baseline: translate("historySession.baseline"), emptyTree: translate("historySession.emptyTree"),
        unknownParent: translate("historySession.unknownParent"), explainPrompt: translate("historySession.explainPrompt"), readOnlyPrompt: translate("historySession.readOnlyPrompt"),
      });
      await requestCommitExplanation(prompt, agent.send, () => {
        toast.show(translate("historySession.explanationSubmitted"), { variant: "success" });
        try { navigation?.openAgent({ serverId: hostId, agentId: recipient.id }); }
        catch { toast.error(unavailable); }
      });
    };
    void perform().catch(error => {
      const reason = error instanceof Error ? error.message : String(error);
      toast.error(action === "add" ? translate("historySession.addFailed", { reason }) : translate("historySession.explainFailed", { reason }));
    }).finally(() => {
      if (running.current !== request) return;
      running.current = null;
      setRequest(current => current === request ? null : current);
    });
  }, [request]);

  const dialog = request && !request.recipient ? <DialogFrame colors={colors} title={translate("historySession.chooseSession")}
    subtitle={`${translate(request.action === "add" ? "historyMenu.addToSession" : "historyMenu.explainChanges")} · ${request.target.oid.slice(0, 12)}`}
    testID="gittree-history-session-picker" closeLabel={translate("workflow.close")} onClose={() => setRequest(null)}
    footer={<DialogButton colors={colors} label={translate("common.cancel")} onPress={() => setRequest(null)} />}>
    {candidates.length ? candidates.map(ref => <SessionChoice key={ref.key} refTarget={ref} colors={colors}
      unnamed={translate("historySession.unnamedSession")} onChoose={() => setRequest({ ...request, recipient: ref })} />)
      : <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>{openSession}</Text>}
  </DialogFrame> : null;

  return {
    disabled: !!request || !candidates.length,
    disabledReason: !candidates.length ? openSession : undefined,
    focused: () => focusedHistorySession(candidates, composers),
    start(action: SessionAction, target: HistorySessionTarget, focusedId?: string) {
      if (request) return;
      const available = candidates.filter(ref => sessionComposer(composers, ref.id));
      if (!available.length) return toast.error(openSession);
      const recipient = available.find(ref => ref.id === focusedId);
      setRequest({ action, target, recipient });
    },
    dialog,
  };
}

function SessionChoice({ refTarget, colors, unnamed, onChoose }: { refTarget: AgentRef; colors: Colors; unnamed: string; onChoose(): void }) {
  const session = useAgent(refTarget, value => ({ title: value.title, provider: value.provider }));
  const touch = useTouchControls();
  if (!session) return null;
  const title = session.title || unnamed;
  return <FeedbackButton colors={colors} testID={`gittree-history-session-${refTarget.id}`} accessibilityRole="button" onPress={onChoose}
    accessibilityLabel={`${title} · ${session.provider} · ${refTarget.id.slice(0, 8)}`}
    style={{ minHeight: touch ? 44 : 38, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8 }}>
    <Icon name="MessageSquare" size={15} color={colors.foregroundMuted} />
    <View style={{ minWidth: 0, flex: 1, gap: 2, paddingVertical: 4 }}>
      <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 13 }}>{title}</Text>
      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11 }}>{session.provider} · {refTarget.id.slice(0, 8)}</Text>
    </View>
  </FeedbackButton>;
}
