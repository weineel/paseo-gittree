import type { AgentRef, PluginComposer, PluginComposerSelector } from "@getpaseo/plugin/client";

export type HistoryComposer = Pick<PluginComposer, "context" | "prompt" | "focus" | "setPrompt">;
export type HistoryComposers = (selector: PluginComposerSelector) => readonly HistoryComposer[];

export type HistorySessionTarget = { repositoryPath: string; oid: string; subject?: string; parent?: string | null };
type ReferenceLabels = { repository: string; commit: string; subject: string };
type ExplanationLabels = ReferenceLabels & { baseline: string; emptyTree: string; unknownParent: string; explainPrompt: string; readOnlyPrompt: string };

export function commitReference({ repositoryPath, oid, subject }: HistorySessionTarget, labels: ReferenceLabels): string {
  const reference = [`${labels.repository} ${JSON.stringify(repositoryPath)}`, `${labels.commit} ${oid}`];
  if (subject) reference.push(`${labels.subject} ${JSON.stringify(subject)}`);
  return reference.join("\n");
}

export function commitExplanation(target: HistorySessionTarget, labels: ExplanationLabels): string {
  const reference = commitReference({ repositoryPath: target.repositoryPath, oid: target.oid }, labels);
  const baseline = target.parent === null ? labels.emptyTree : target.parent ?? labels.unknownParent;
  return `${labels.explainPrompt}\n\n${reference}\n${labels.baseline} ${baseline}\n\n${labels.readOnlyPrompt}`;
}

export function focusedHistorySession(sessions: readonly Pick<AgentRef, "id">[], composers: HistoryComposers): string | undefined {
  const focused = composers({ focused: true });
  if (focused.length !== 1 || focused[0]?.context !== "agent") return undefined;
  // The selector does not expose the focused agent's identity. Both lookups must
  // resolve the same composer to associate that focus with a scoped agent.
  const matches = sessions.filter(({ id }) => {
    const candidate = composers({ agentId: id });
    return candidate.length === 1 && candidate[0] === focused[0];
  });
  return matches.length === 1 ? matches[0]?.id : undefined;
}

export function sessionComposer(composers: HistoryComposers, agentId: string): HistoryComposer | undefined {
  const matches = composers({ agentId });
  return matches.length === 1 && matches[0]?.context === "agent" ? matches[0] : undefined;
}

export async function appendCommitReference(composers: HistoryComposers, agentId: string, text: string): Promise<boolean> {
  const composer = sessionComposer(composers, agentId);
  if (!composer) return false;
  await composer.focus();
  const latest = sessionComposer(composers, agentId);
  if (!latest) return false;
  const { prompt } = latest;
  const separator = !prompt || prompt.endsWith("\n\n") ? "" : prompt.endsWith("\n") ? "\n" : "\n\n";
  latest.setPrompt(prompt + separator + text);
  return true;
}

export async function requestCommitExplanation(
  text: string,
  send: (text: string, options: { activeTurnBehavior: "queue" }) => Promise<void>,
  accepted: () => void,
): Promise<void> {
  await send(text, { activeTurnBehavior: "queue" });
  accepted();
}
