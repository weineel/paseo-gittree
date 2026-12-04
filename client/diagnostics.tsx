import { FeedbackButton, textButtonStyle, useTouchControls } from "./button.tsx";
import { ScmIconButton } from "./scm-controls.tsx";
import { useEffect, useRef } from "react";
import { Text } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useWorkspaceSession } from "./session-context.tsx";
import type { LogLevel } from "./workspace-session.ts";

export function useDiagnostic(value: string | null | undefined, source: string, repository?: string, level: LogLevel = "error") {
  const { session } = useWorkspaceSession();
  const entry = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!value) { entry.current = undefined; return; }
    entry.current = session.record({ id: entry.current, title: value, source, repository, level });
  }, [value, source, repository, level, session]);
}
type LogLinkProps = { colors: PluginTheme["colors"]; language: "en" | "zh-CN"; beforeOpen?(): void; iconOnly?: boolean };
export function ViewLogButton({ colors, language, beforeOpen, iconOnly, failed = false }: LogLinkProps & { failed?: boolean }) {
  const { runtime, hostId, workspaceId } = useWorkspaceSession();
  const touch = useTouchControls();
  const label = language === "zh-CN" ? "查看日志" : "View log";
  const open = () => { beforeOpen?.(); runtime.openLog(hostId, workspaceId); };
  if (iconOnly) return <ScmIconButton colors={colors} touch={touch} icon="CircleAlert" label={label} danger={failed} onPress={open} />;
  return <FeedbackButton colors={colors} accessibilityRole="button" accessibilityLabel={label} onPress={open} style={{ ...textButtonStyle(colors, touch), borderWidth: 0, alignSelf: "flex-start" }}><Text accessibilityRole={failed ? "alert" : undefined} style={{ color: failed ? colors.statusDanger : colors.foregroundMuted, fontSize: 12 }}>{failed ? language === "zh-CN" ? "操作未完成 · 查看日志" : "Operation incomplete · View log" : label}</Text></FeedbackButton>;
}
export function LogNotice({ error, ...props }: LogLinkProps & { error: unknown }) {
  return error ? <ViewLogButton {...props} failed /> : null;
}
