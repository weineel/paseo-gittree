import type { PluginTheme } from "@getpaseo/plugin";
import { useMemo, useState } from "react";
import { FlatList, Pressable, ScrollView, Text, View } from "react-native";
import type { FileDiff } from "../shared/changes.ts";
import { changedRows, diffDocuments, fullDiffRows, type DiffRow } from "./diff-model.ts";
import { highlightLines, syntaxPalette } from "./syntax-highlight.ts";

export function DiffCode({ diff, full, colors, language, touch, blocked, onApply, onDiscard }: {
  diff: FileDiff; full: boolean; colors: PluginTheme["colors"]; language: "en" | "zh-CN"; touch: boolean; blocked: boolean;
  onApply(hunkId: string): void; onDiscard(hunkId: string): void;
}) {
  const zh = language === "zh-CN";
  const [width, setWidth] = useState(0);
  const complete = useMemo(() => fullDiffRows(diff), [diff]);
  const rows = useMemo(() => full ? complete : changedRows(complete), [complete, full]);
  const syntax = useMemo(() => { const documents = diffDocuments(complete); return { old: highlightLines(diff.originalPath ?? diff.path, documents.old), next: highlightLines(diff.path, documents.next) }; }, [complete, diff.path, diff.originalPath]);
  const palette = useMemo(() => syntaxPalette(colors.surface0), [colors.surface0]);
  const numberWidth = Math.max(40, String(Math.max(1, syntax.old.length, syntax.next.length)).length * 8 + 16);
  const codeWidth = useMemo(() => complete.reduce((maximum, row) => row.kind === "line" ? Math.max(maximum, Array.from(row.line.text).reduce((length, character) => length + (character === "\t" ? 8 : character.codePointAt(0)! >= 0x1100 ? 2 : 1), 0)) : maximum, 0) * 8 + numberWidth * 2 + 56, [complete, numberWidth]);
  const contentWidth = Math.max(width, codeWidth);
  const headerHeight = touch ? 58 : 38, lineHeight = 22;
  const offsets = useMemo(() => { let offset = 0; return rows.map(row => { const start = offset; offset += row.kind === "hunk" ? headerHeight : lineHeight; return start; }); }, [rows, headerHeight]);
  const text = { color: colors.foreground, fontFamily: "monospace", fontSize: 13, lineHeight };
  const button = { minHeight: touch ? 44 : 28, paddingHorizontal: 8, justifyContent: "center" as const, borderRadius: 4, borderWidth: 1, borderColor: colors.border, opacity: blocked ? .4 : 1 };
  const action = diff.group === "index" ? zh ? "取消暂存此块" : "Unstage hunk" : zh ? "暂存此块" : "Stage hunk";
  const renderRow = ({ item }: { item: DiffRow }) => {
    if (item.kind === "hunk") return <View testID={`gittree-diff-hunk-${item.hunk.id}`} style={{ width: contentWidth, height: headerHeight, backgroundColor: colors.surface1, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.border, flexDirection: "row", alignItems: "center", paddingHorizontal: 10, gap: 8 }}>
      <Text style={{ ...text, color: colors.foregroundMuted }}>@@ -{item.hunk.oldStart},{item.hunk.oldLines} +{item.hunk.newStart},{item.hunk.newLines} @@</Text>
      <Pressable accessibilityRole="button" disabled={blocked} style={button} onPress={() => onApply(item.hunk.id)}><Text style={{ color: colors.foreground, fontSize: 12 }}>{action}</Text></Pressable>
      {diff.group === "worktree" ? <Pressable accessibilityRole="button" disabled={blocked} style={button} onPress={() => onDiscard(item.hunk.id)}><Text style={{ color: colors.foreground, fontSize: 12 }}>{zh ? "丢弃此块…" : "Discard hunk…"}</Text></Pressable> : null}
    </View>;
    const line = item.line;
    const added = line.type === "add", removed = line.type === "delete";
    const tokens = (removed ? syntax.old[(line.oldLine ?? 1) - 1] : syntax.next[(line.newLine ?? 1) - 1]) ?? [{ text: line.text, scope: null }];
    const background = added ? "rgba(46,160,67,0.16)" : removed ? "rgba(248,81,73,0.16)" : colors.surface0;
    const gutter = added ? "rgba(46,160,67,0.27)" : removed ? "rgba(248,81,73,0.27)" : colors.surface0;
    return <View testID={`gittree-diff-line-${line.id}`} accessibilityLabel={added ? zh ? "新增行" : "Added line" : removed ? zh ? "删除行" : "Deleted line" : undefined} style={{ height: lineHeight, width: contentWidth, flexDirection: "row", alignItems: "center", backgroundColor: background, borderLeftWidth: 3, borderLeftColor: added ? colors.statusSuccess : removed ? colors.statusDanger : "transparent" }}>
      <Text selectable style={{ ...text, color: colors.foregroundMuted, backgroundColor: gutter, width: numberWidth, textAlign: "right", paddingRight: 8 }}>{line.oldLine ?? ""}</Text>
      <Text selectable style={{ ...text, color: colors.foregroundMuted, backgroundColor: gutter, width: numberWidth, textAlign: "right", paddingRight: 8 }}>{line.newLine ?? ""}</Text>
      <Text style={{ ...text, width: 24, textAlign: "center", color: added ? colors.statusSuccess : removed ? colors.statusDanger : colors.foregroundMuted }}>{added ? "+" : removed ? "−" : " "}</Text>
      <Text selectable style={{ ...text, flexShrink: 0 }}>{tokens.map((token, index) => <Text key={index} style={{ ...text, color: token.scope ? palette[token.scope] ?? colors.foreground : colors.foreground }}>{token.text}</Text>)}</Text>
      {line.ending === "none" ? <Text style={{ ...text, color: colors.foregroundMuted, marginLeft: 12 }}>{zh ? "无结尾换行" : "No final newline"}</Text> : null}
    </View>;
  };
  return <View testID="gittree-diff-code" onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ flex: 1, minHeight: 0, borderWidth: 1, borderColor: colors.border, borderRadius: 4, overflow: "hidden" }}>
    <ScrollView horizontal style={{ flex: 1 }} contentContainerStyle={{ width: contentWidth, minHeight: "100%" }}>
      <FlatList key={full ? "full" : "changes"} testID="gittree-diff-lines" style={{ flex: 1, width: contentWidth }} data={rows} renderItem={renderRow} keyExtractor={row => row.id} initialNumToRender={60} windowSize={9} maxToRenderPerBatch={60} getItemLayout={(_, index) => ({ length: rows[index].kind === "hunk" ? headerHeight : lineHeight, offset: offsets[index], index })} />
    </ScrollView>
  </View>;
}
