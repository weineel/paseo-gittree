import { FeedbackButton, textButtonStyle, useTouchControls } from "./button.tsx";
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
type LogLinkProps = { colors: PluginTheme["colors"]; language: "en" | "zh-CN"; beforeOpen?(): void };
export function ViewLogButton({ colors, language, beforeOpen, failed = false }: LogLinkProps & { failed?: boolean }) {
  const { runtime, hostId, workspaceId } = useWorkspaceSession();
  const touch = useTouchControls();
  const label = language === "zh-CN" ? "查看日志" : "View log";
  return <FeedbackButton colors={colors} accessibilityRole="button" accessibilityLabel={label} onPress={() => { beforeOpen?.(); runtime.openLog(hostId, workspaceId); }} style={{ ...textButtonStyle(colors, touch), borderWidth: 0, alignSelf: "flex-start" }}><Text accessibilityRole={failed ? "alert" : undefined} style={{ color: failed ? colors.statusDanger : colors.foregroundMuted, fontSize: 12 }}>{failed ? language === "zh-CN" ? "操作未完成 · 查看日志" : "Operation incomplete · View log" : label}</Text></FeedbackButton>;
}
export function LogNotice({ error, ...props }: LogLinkProps & { error: unknown }) {
  return error ? <ViewLogButton {...props} failed /> : null;
}
