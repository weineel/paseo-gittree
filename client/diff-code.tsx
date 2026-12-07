import { useGitTreeTranslation, formatNumber } from "./i18n/index.ts";
import type { PluginTheme } from "@getpaseo/plugin";
import { useMemo, useRef, useState } from "react";
import { FlatList, ScrollView, Text, View } from "react-native";
import { changedRows, diffDocuments, fullDiffRows, type DiffRow, type DisplayDiff } from "./diff-model.ts";
import { highlightLines, syntaxPalette } from "./syntax-highlight.ts";
import { ScmIconButton } from "./scm-controls.tsx";
import { useTooltipDismiss } from "./tooltip.tsx";
import { useDiffPosition } from "./use-diff-position.ts";
import type { AppliedHunk } from "./diff-position.ts";

export function DiffCode({ diff, full, colors, touch, blocked, onApply, onDiscard, appliedHunk }: {
  diff: DisplayDiff; full: boolean; colors: PluginTheme["colors"]; touch: boolean; blocked: boolean;
  appliedHunk?: AppliedHunk;
  onApply?(hunkId: string): void; onDiscard?(hunkId: string): void;
}) {
  const { t: translate, locale } = useGitTreeTranslation();
  const horizontal = useRef<ScrollView>(null);
  const [width, setWidth] = useState(0);
  const complete = useMemo(() => fullDiffRows(diff), [diff]);
  const rows = useMemo(() => full ? complete : changedRows(complete), [complete, full]);
  const syntax = useMemo(() => { const documents = diffDocuments(complete); return { old: highlightLines(diff.originalPath ?? diff.path, documents.old), next: highlightLines(diff.path, documents.next) }; }, [complete, diff.path, diff.originalPath]);
  const palette = useMemo(() => syntaxPalette(colors.surface0), [colors.surface0]);
  const numberWidth = Math.max(40, String(Math.max(1, syntax.old.length, syntax.next.length)).length * 8 + 16);
  const codeWidth = useMemo(() => complete.reduce((maximum, row) => row.kind === "line" ? Math.max(maximum, Array.from(row.line.text).reduce((length, character) => length + (character === "\t" ? 8 : character.codePointAt(0)! >= 0x1100 ? 2 : 1), 0)) : maximum, 0) * 8 + numberWidth * 2 + 56, [complete, numberWidth]);
  const contentWidth = Math.max(width, codeWidth);
  const headerHeight = touch ? 58 : 38, lineHeight = 22;
  const position = useDiffPosition(diff, full, rows, headerHeight, appliedHunk);
  const dismissTooltip = useTooltipDismiss();
  const text = { color: colors.foreground, fontFamily: "monospace", fontSize: 13, lineHeight };
  const action = diff.group === "index" ? translate("diffCode.unstageHunk") : translate("diffCode.stageHunk");
  const navigation = (index: number) => <>
    <ScmIconButton colors={colors} touch={touch} icon="ArrowUp" label={translate("diffCode.previousChange")} disabled={index <= 0} onPress={() => position.navigate(index - 1)} />
    <ScmIconButton colors={colors} touch={touch} icon="ArrowDown" label={translate("diffCode.nextChange")} disabled={index < 0 || index >= position.layout.hunks.length - 1} onPress={() => position.navigate(index + 1)} />
  </>;
  const renderRow = ({ item }: { item: DiffRow }) => {
    if (item.kind === "hunk") return <View testID={`gittree-diff-hunk-${item.hunk.id}`} style={{ width: contentWidth, height: headerHeight, backgroundColor: colors.surface1, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.border, justifyContent: "center" }}>
      <View style={{ width: Math.max(0, width - 2), flexDirection: "row", alignItems: "center", paddingHorizontal: 8, gap: 4 }}>
        <Text numberOfLines={1} style={{ ...text, color: colors.foregroundMuted, flexShrink: 1 }}>@@ -{item.hunk.oldStart},{item.hunk.oldLines} +{item.hunk.newStart},{item.hunk.newLines} @@</Text>
        {onApply && <ScmIconButton colors={colors} touch={touch} icon={diff.group === "index" ? "Minus" : "Plus"} label={action} disabled={blocked} onPress={() => onApply(item.hunk.id)} />}
        {diff.group === "worktree" && onDiscard ? <ScmIconButton colors={colors} touch={touch} icon="Undo2" label={translate("diffCode.discardHunk")} danger disabled={blocked} onPress={() => onDiscard(item.hunk.id)} /> : null}
        {navigation(position.layout.hunks.findIndex(entry => entry.hunk.id === item.hunk.id))}
      </View>
    </View>;
    const line = item.line;
    const added = line.type === "add", removed = line.type === "delete";
    const tokens = (removed ? syntax.old[(line.oldLine ?? 1) - 1] : syntax.next[(line.newLine ?? 1) - 1]) ?? [{ text: line.text, scope: null }];
    const background = added ? "rgba(46,160,67,0.16)" : removed ? "rgba(248,81,73,0.16)" : colors.surface0;
    const gutter = added ? "rgba(46,160,67,0.27)" : removed ? "rgba(248,81,73,0.27)" : colors.surface0;
    return <View testID={`gittree-diff-line-${line.id}`} accessibilityLabel={added ? translate("diffCode.addedLine") : removed ? translate("diffCode.deletedLine") : undefined} style={{ height: lineHeight, width: contentWidth, flexDirection: "row", alignItems: "center", backgroundColor: background, borderLeftWidth: 3, borderLeftColor: added ? colors.statusSuccess : removed ? colors.statusDanger : "transparent" }}>
      <Text selectable style={{ ...text, color: colors.foregroundMuted, backgroundColor: gutter, width: numberWidth, textAlign: "right", paddingRight: 8 }}>{line.oldLine ?? ""}</Text>
      <Text selectable style={{ ...text, color: colors.foregroundMuted, backgroundColor: gutter, width: numberWidth, textAlign: "right", paddingRight: 8 }}>{line.newLine ?? ""}</Text>
      <Text style={{ ...text, width: 24, textAlign: "center", color: added ? colors.statusSuccess : removed ? colors.statusDanger : colors.foregroundMuted }}>{added ? "+" : removed ? "−" : " "}</Text>
      <Text selectable style={{ ...text, flexShrink: 0 }}>{tokens.map((token, index) => <Text key={index} style={{ ...text, color: token.scope ? palette[token.scope] ?? colors.foreground : colors.foreground }}>{token.text}</Text>)}</Text>
      {line.ending === "none" ? <Text style={{ ...text, color: colors.foregroundMuted, marginLeft: 12 }}>{translate("diffCode.noFinalNewline")}</Text> : null}
    </View>;
  };
  return <View style={{ flex: 1, minHeight: 0, gap: 4 }}>
    {position.layout.hunks.length ? <View testID="gittree-diff-navigation" style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <ScmIconButton colors={colors} touch={touch} icon="ArrowUpToLine" label={translate("diffCode.goToFirstChange")} onPress={() => { horizontal.current?.scrollTo({ x: 0, animated: false }); position.navigate(0); }} />
      {navigation(position.current)}
      <Text testID="gittree-diff-change-count" accessibilityLabel={translate("diffCode.position", { current: position.current + 1, total: position.layout.hunks.length })} style={{ color: colors.foregroundMuted, fontSize: 12 }}>{formatNumber(locale, position.current + 1)} / {formatNumber(locale, position.layout.hunks.length)}</Text>
    </View> : null}
    <View testID="gittree-diff-code" onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ flex: 1, minHeight: 0, borderWidth: 1, borderColor: colors.border, borderRadius: 4, overflow: "hidden" }}>
      <ScrollView testID="gittree-diff-horizontal" ref={horizontal} horizontal style={{ flex: 1 }} onScroll={() => dismissTooltip?.()} scrollEventThrottle={32} contentContainerStyle={{ width: contentWidth, minHeight: "100%" }}>
        <FlatList ref={position.list} testID="gittree-diff-lines" style={{ flex: 1, width: contentWidth }} data={rows} renderItem={renderRow} keyExtractor={row => row.id} initialNumToRender={60} windowSize={9} maxToRenderPerBatch={60} contentContainerStyle={{ paddingBottom: position.paddingBottom }} onLayout={event => position.measure(event.nativeEvent.layout.height)} onContentSizeChange={position.flush} onScroll={event => { dismissTooltip?.(); position.onScroll(event); }} onScrollBeginDrag={position.dismissTarget} onTouchStart={position.dismissTarget} scrollEventThrottle={32} getItemLayout={(_, index) => ({ length: position.layout.heights[index], offset: position.layout.offsets[index], index })} />
      </ScrollView>
    </View>
  </View>;
}
