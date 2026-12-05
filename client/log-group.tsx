import { formatCount, formatMessage, issueMessage, messages, type Language } from "./i18n/index.ts";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { FeedbackButton } from "./button.tsx";
import { ScmCount, ScmIconButton } from "./scm-controls.tsx";
import { useLogSnapshot, useWorkspaceSession } from "./session-context.tsx";
import type { LogSnapshot, LogText } from "./workspace-session.ts";

export function LogHeader({ colors, language, touch, log }: { colors: PluginTheme["colors"]; language: Language; touch: boolean; log: LogSnapshot }) {
  const { session } = useWorkspaceSession();
  const { panel, logGroup } = messages(language);
  const [hovered, setHovered] = useState(false);
  const hasError = log.records.some(record => record.level === "error");
  const hasWarning = log.records.some(record => record.level === "warning");
  const countColor = hasError ? colors.statusDanger : hasWarning ? colors.statusWarning : colors.foregroundMuted;
  const rowHeight = touch ? 44 : 28;

  return <View testID="gittree-log-header"
    onPointerEnter={event => { if (event.nativeEvent.pointerType !== "touch") setHovered(true); }}
    onPointerLeave={() => setHovered(false)}
    style={{ height: rowHeight, flexDirection: "row", alignItems: "center", backgroundColor: colors.surface1 }}>
    {hovered ? <View testID="gittree-log-header-highlight" pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colors.foreground, opacity: 0.11 }]} /> : null}
    <FeedbackButton colors={colors} variant="navigation" testID="gittree-log-toggle" accessibilityRole="button" accessibilityLabel={panel.logs}
      accessibilityHint={hasError ? logGroup.operationFailed : hasWarning ? logGroup.warning : undefined}
      aria-expanded={log.expanded} onPress={session.toggle}
      style={{ flex: 1, height: rowHeight, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8 }}>
      <Icon name={log.expanded ? "ChevronDown" : "ChevronRight"} size={13} color={colors.foregroundMuted} />
      <Text style={{ color: colors.foreground, fontSize: 11, fontWeight: "600", flex: 1 }}>{panel.logs2}</Text>
      <ScmCount testID="gittree-log-count" language={language} colors={colors} color={countColor} count={log.records.length} />
    </FeedbackButton>
    <ScmIconButton colors={colors} label={panel.clearLogs} icon="Trash2" touch={touch} onPress={session.clear} />
  </View>;
}

export function LogContent({ colors, language }: { colors: PluginTheme["colors"]; language: Language }) {
  const log = useLogSnapshot();
  const { logs, logGroup, quantities, workflow, changeTree, issues } = messages(language);
  const states = { info: logGroup.info, running: logGroup.running, succeeded: logGroup.operationCompleted, error: logGroup.operationFailed, cancelled: logGroup.operationCancelled, warning: logGroup.warning };
  const render = (value: LogText) => {
    if (typeof value === "string") return value;
    if ("quantity" in value) return formatCount(language, quantities[value.quantity], value.count);
    return formatMessage(language, logs[value.key], value.values ?? {});
  };
  const actions: Partial<Record<string, string>> = workflow.actions;
  return <ScrollView testID="gittree-log-content" style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ padding: 8, gap: 10 }}>
    {!log.records.length ? <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{logGroup.noLogsYet}</Text> : null}
    {[...log.records].reverse().map(record => <View key={record.id} testID="gittree-log-record" style={{ gap: 3, borderLeftWidth: record.id === log.selected ? 2 : 0, borderColor: colors.accent, paddingLeft: 4 }}>
      <Text selectable style={{ color: record.level === "error" ? colors.statusDanger : record.level === "succeeded" ? colors.statusSuccess : colors.foreground, fontSize: 12 }}>{new Date(record.time).toLocaleTimeString(language)} · {states[record.level]} · {render(record.source)}</Text>
      {record.repository ? <Text selectable style={{ color: colors.foregroundMuted, fontSize: 11 }}>{record.repository}</Text> : null}
      <Text selectable style={{ color: colors.foreground, fontSize: 12 }}>{render(record.title)}</Text>
      {record.details.map((detail, index) => {
        if (typeof detail === "string" || "key" in detail || "quantity" in detail) return <Text key={index} selectable style={{ color: colors.foregroundMuted, fontSize: 11 }}>{render(detail)}</Text>;
        if ("warning" in detail) return <Text key={index} selectable style={{ color: colors.foregroundMuted, fontSize: 11 }}>{issueMessage(language, detail.warning) ?? detail.fallback}</Text>;
        if ("issueCode" in detail) {
          const summary = issueMessage(language, detail.issueCode) ?? issues.OPERATION_FAILED;
          return <Text key={index} selectable style={{ color: colors.foregroundMuted, fontSize: 11 }}>{summary}</Text>;
        }
        if ("file" in detail) {
          const { file } = detail;
          const summary = issueMessage(language, file.code);
          return <Text key={index} selectable style={{ color: colors.foregroundMuted, fontSize: 11 }}>
            {file.ok ? "✓" : "✗"} {file.path}{summary || file.error ? `: ${summary ?? file.error}` : ""}
            {summary && file.error && summary !== file.error ? `\n${file.error}` : ""}
          </Text>;
        }
        const { step } = detail;
        const name = step.name.startsWith("stage:") ? `${changeTree.stage}: ${step.name.slice(6)}` : Object.hasOwn(actions, step.name) ? actions[step.name] : step.name;
        const summary = issueMessage(language, step.issueCode);
        const explanation = summary ?? step.message;
        return <Text key={index} selectable style={{ color: colors.foregroundMuted, fontSize: 11 }}>
          {workflow.stepStates[step.state]} · {name}{explanation ? `: ${explanation}` : ""}
          {step.state === "failed" && summary && step.message && summary !== step.message ? `\n${step.message}` : ""}
        </Text>;
      })}
    </View>)}
  </ScrollView>;
}
