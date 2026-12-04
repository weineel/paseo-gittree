import { formatCount, formatMessage, issueMessage, messages, type Language } from "./i18n/index.ts";
import type { PluginTheme } from "@getpaseo/plugin";
import { ScrollView, Text, View } from "react-native";
import { useLogSnapshot } from "./session-context.tsx";
import type { LogText } from "./workspace-session.ts";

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
