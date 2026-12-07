import { GitValue } from "./git-value.tsx";
import { useGitTreeTranslation, issueMessage } from "./i18n/index.ts";
import type { OperationIssue } from "../shared/operation-issue.ts";
import { FeedbackButton, textButtonStyle, useTouchControls } from "./button.tsx";
import { ScmIconButton } from "./scm-controls.tsx";
import { useEffect, useRef } from "react";
import { Text, View, type TextStyle } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useWorkspaceSession } from "./session-context.tsx";
import type { LogKey, LogLevel, LogText } from "./workspace-session.ts";

export function useDiagnostic(value: string | null | undefined, source: LogKey, repository?: string, level: LogLevel = "error", title?: LogKey) {
  const { session } = useWorkspaceSession();
  const entry = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!value) { entry.current = undefined; return; }
    const label: LogText = { key: source };
    entry.current = session.record({ id: entry.current, title: title ? { key: title } : label, source: label, repository, level, details: title ? [] : [value] });
  }, [value, source, repository, level, title, session]);
}
type LogLinkProps = { colors: PluginTheme["colors"]; beforeOpen?(): void; iconOnly?: boolean };
export function ViewLogButton({ colors, beforeOpen, iconOnly, failed = false }: LogLinkProps & { failed?: boolean }) {
  const { t: translate } = useGitTreeTranslation();
  const { runtime, hostId, workspaceId } = useWorkspaceSession();
  const touch = useTouchControls();
  const label = translate("diagnostics.viewLog");
  const open = () => { beforeOpen?.(); runtime.openLog(hostId, workspaceId); };
  if (iconOnly) return <ScmIconButton colors={colors} touch={touch} icon="CircleAlert" label={label} danger={failed} onPress={open} />;
  return <FeedbackButton colors={colors} accessibilityRole="button" accessibilityLabel={label} onPress={open} style={{ ...textButtonStyle(colors, touch), borderWidth: 0, alignSelf: "flex-start" }}><Text accessibilityRole={failed ? "alert" : undefined} style={{ color: failed ? colors.statusDanger : colors.foregroundMuted, fontSize: 12 }}>{failed ? translate("diagnostics.operationIncompleteViewLog") : label}</Text></FeedbackButton>;
}
export function LogNotice({ error, ...props }: LogLinkProps & { error: unknown }) {
  return error ? <ViewLogButton {...props} failed /> : null;
}

export function IssueDetails({ issue, path, fallback, diagnostic, style }: {
  issue?: OperationIssue | string; path?: string; fallback: string; diagnostic?: string; style: TextStyle;
}) {
  const { t: translate } = useGitTreeTranslation();
  const summary = issueMessage(translate, issue) ?? fallback;
  return <View>
    {path ? <GitValue label={summary} value={path} style={style} /> : <Text selectable style={style}>{summary}</Text>}
    {diagnostic && summary !== diagnostic ? <Text selectable style={style}>{diagnostic}</Text> : null}
  </View>;
}
