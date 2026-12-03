import type { PluginTheme } from "@getpaseo/plugin";
import { ScrollView, Text, View } from "react-native";
import { useLogSnapshot } from "./session-context.tsx";

export function LogContent({ colors, language }: { colors: PluginTheme["colors"]; language: "en" | "zh-CN" }) {
  const log = useLogSnapshot();
  const zh = language === "zh-CN";
  const states = { info: zh ? "提示" : "Info", running: zh ? "执行中" : "Running", succeeded: zh ? "操作已完成" : "Operation completed", error: zh ? "操作失败" : "Operation failed", cancelled: zh ? "操作已取消" : "Operation cancelled", warning: zh ? "警告" : "Warning" };
  return <ScrollView testID="gittree-log-content" style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ padding: 8, gap: 10 }}>
    {!log.records.length ? <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{zh ? "暂无日志" : "No logs yet"}</Text> : null}
    {[...log.records].reverse().map(record => <View key={record.id} testID="gittree-log-record" style={{ gap: 3, borderLeftWidth: record.id === log.selected ? 2 : 0, borderColor: colors.accent, paddingLeft: 4 }}>
      <Text selectable style={{ color: record.level === "error" ? colors.statusDanger : record.level === "succeeded" ? colors.statusSuccess : colors.foreground, fontSize: 12 }}>{new Date(record.time).toLocaleTimeString()} · {states[record.level]} · {record.source}</Text>
      {record.repository ? <Text selectable style={{ color: colors.foregroundMuted, fontSize: 11 }}>{record.repository}</Text> : null}
      <Text selectable style={{ color: colors.foreground, fontSize: 12 }}>{record.title}</Text>
      {record.details.map((detail, index) => <Text key={index} selectable style={{ color: colors.foregroundMuted, fontSize: 11 }}>{detail}</Text>)}
    </View>)}
  </ScrollView>;
}
