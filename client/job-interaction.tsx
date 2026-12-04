import { FeedbackButton, textButtonStyle, useTouchControls } from "./button.tsx";
import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { Modal, ScrollView, Text, TextInput, View } from "react-native";
import type { AuthPrompt } from "../shared/auth.ts";
import type { useTrackedJob } from "./use-job.ts";
import { LogNotice } from "./diagnostics.tsx";
import { ScmIconButton } from "./scm-controls.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";

type TrackedJob = ReturnType<typeof useTrackedJob>;
type Props = { job: TrackedJob; colors: PluginTheme["colors"]; language: "en" | "zh-CN"; repositoryPath?: string; compact?: boolean; inline?: boolean; error?: string | null; touch?: boolean; showCancel?: boolean; beforeOpenLog?(): void };

export function JobInteraction({ job, colors, language, repositoryPath, touch: touchOverride, showCancel = true, beforeOpenLog, inline, error }: Props) {
  const zh = language === "zh-CN";
  const text = { color: colors.foreground };
  const layoutTouch = useTouchControls();
  const touch = touchOverride ?? layoutTouch;
  const button = textButtonStyle(colors, touch);
  const action = (label: string, icon: string, press: () => void) => inline
    ? <ScmIconButton colors={colors} touch={touch} label={label} icon={icon} onPress={press} />
    : <FeedbackButton colors={colors} accessibilityRole="button" style={button} onPress={press}><Text style={text}>{label}</Text></FeedbackButton>;
  return <View style={inline ? { flexDirection: "row", alignItems: "center" } : { gap: 8 }}>
    {showCancel && job.busy && job.canCancel ? action(zh ? "取消 Git 操作" : "Cancel Git operation", "Square", () => void job.cancel()) : null}
    <LogNotice iconOnly={inline} error={error || job.connectionError || job.cancelError} colors={colors} language={language} beforeOpen={beforeOpenLog} />
    {job.connectionError ? action(zh ? "重新连接操作" : "Reconnect operation", "RefreshCw", job.retry) : null}
    {job.snapshot?.authPrompt && job.busy ? <AuthDialog key={job.snapshot.authPrompt.id} prompt={job.snapshot.authPrompt} job={job} colors={colors} language={language} repositoryPath={repositoryPath} /> : null}
  </View>;
}

function AuthDialog({ prompt, job, colors, language, repositoryPath }: Props & { prompt: AuthPrompt }) {
  const zh = language === "zh-CN";
  const [answer, setAnswer] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = { color: colors.foreground };
  const button = textButtonStyle(colors, useTouchControls());
  const submit = async (value: string | null) => {
    if (sending) return;
    setSending(true); setAnswer(""); setError(null);
    try { await job.respond(prompt.id, value); }
    catch (reason) { setError(String(reason instanceof Error ? reason.message : reason)); }
    finally { setSending(false); }
  };
  if (prompt.kind === "confirm") return <ConfirmDialog colors={colors} title={zh ? "Git 主机密钥确认" : "Git host key confirmation"} confirmLabel={zh ? "已核对，信任此主机密钥" : "Verified: trust host key"} cancelLabel={zh ? "取消认证和操作" : "Cancel authentication and operation"} onConfirm={() => void submit("yes")} onCancel={() => void submit(null)} busy={sending} testID="gittree-auth-prompt">
    {repositoryPath ? <Text selectable style={text}>{repositoryPath}</Text> : null}
    <Text selectable style={text}>{prompt.message}</Text>
    <Text style={text}>{zh ? "请通过可信渠道核对目标主机和指纹，默认拒绝。" : "Verify the target host and fingerprint through a trusted source. The default is to reject."}</Text>
    <FeedbackButton colors={colors} accessibilityRole="button" disabled={sending} style={button} onPress={() => void submit("no")}><Text style={text}>{zh ? "拒绝此主机密钥" : "Reject host key"}</Text></FeedbackButton>
    {error || job.authError ? <Text accessibilityRole="alert" style={text}>{error ?? job.authError}</Text> : null}
  </ConfirmDialog>;
  return <Modal visible animationType="fade" onRequestClose={() => void submit(null)}>
    <ScrollView testID="gittree-auth-prompt" style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={{ padding: 20, gap: 16 }} keyboardShouldPersistTaps="handled">
      <Text style={{ ...text, fontSize: 20 }}>{zh ? "Git 认证" : "Git authentication"}</Text>
      {repositoryPath ? <Text selectable style={text}>{repositoryPath}</Text> : null}
      <Text selectable style={text}>{prompt.message}</Text>
      <>
        <TextInput testID="gittree-auth-answer" accessibilityLabel={zh ? "认证回答" : "Authentication answer"} value={answer} onChangeText={setAnswer} secureTextEntry={prompt.kind !== "username"} autoCapitalize="none" autoCorrect={false} autoComplete="off" textContentType="none" importantForAutofill="no" editable={!sending} maxLength={8192} onSubmitEditing={() => void submit(answer)} style={{ ...text, minHeight: 44, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 6 }} />
        <FeedbackButton colors={colors} accessibilityRole="button" disabled={sending || !answer.length} style={button} onPress={() => void submit(answer)}><Text style={text}>{zh ? "提交认证回答" : "Submit authentication answer"}</Text></FeedbackButton>
      </>
      <Text style={{ color: colors.foregroundMuted }}>{zh ? "回答只用于当前操作，提示会自动过期。" : "This answer is for the current operation. The prompt expires automatically."}</Text>
      {error || job.authError ? <Text accessibilityRole="alert" style={text}>{error ?? job.authError}</Text> : null}
      <FeedbackButton colors={colors} accessibilityRole="button" disabled={sending} style={button} onPress={() => void submit(null)}><Text style={text}>{zh ? "取消认证和操作" : "Cancel authentication and operation"}</Text></FeedbackButton>
    </ScrollView>
  </Modal>;
}
