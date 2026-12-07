import { useGitTreeTranslation } from "./i18n/index.ts";
import type { PluginTheme } from "@getpaseo/plugin";
import { FlatList, ScrollView } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, TextInput, View } from "react-native";
import type { HistoryFilter, HistoryRef } from "../shared/history.ts";
import { FeedbackButton, textButtonStyle } from "./button.tsx";
import { ScmCheckbox } from "./scm-controls.tsx";

export function HistoryFilterForm({ applied, refs, colors, touch, busy, onCancel, onApply }: {
  applied: HistoryFilter; refs: HistoryRef[]; colors: PluginTheme["colors"]; touch: boolean; busy: boolean; onCancel(): void; onApply(value: HistoryFilter): void;
}) {
  const { t: translate } = useGitTreeTranslation();
  const [draft, setDraft] = useState(applied);
  const [refSearch, setRefSearch] = useState("");
  const button = textButtonStyle(colors, touch);
  const text = { fontSize: 12, color: colors.foreground };
  const field = { ...text, minHeight: touch ? 44 : 26, flexGrow: 1, flexBasis: 90, minWidth: 0, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border, borderRadius: 4, paddingHorizontal: 6 };
  const modes = { all: translate("historyFilter.allBranchesAndTags"), current: translate("historyFilter.currentBranch"), refs: translate("historyFilter.selectedReferences") };
  const fields = { author: translate("historyFilter.authorNameOrEmail"), message: translate("historyFilter.commitMessage"), sha: translate("historyFilter.shaPrefix") };
  const invalid = !/^[a-f0-9]{0,64}$/i.test((draft.sha ?? "").trim());
  return <View testID="gittree-history-filter" style={{ maxHeight: "55%", flexShrink: 1, borderBottomWidth: 1, borderColor: colors.border, padding: 6, gap: 4 }}>
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 4 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>{(["all", "current", "refs"] as const).map(mode =>
        <FeedbackButton key={mode} colors={colors} accessibilityRole="button" aria-pressed={draft.mode === mode} style={button} onPress={() => setDraft({ ...draft, mode })}><Text style={text}>{modes[mode]}</Text></FeedbackButton>)}</View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>{(["author", "message", "sha"] as const).map(key =>
        <TextInput key={key} accessibilityLabel={fields[key]} placeholder={fields[key]} placeholderTextColor={colors.foregroundMuted} value={draft[key] ?? ""} maxLength={key === "sha" ? 64 : 512}
          autoCapitalize="none" autoCorrect={false} style={field} onChangeText={value => setDraft({ ...draft, [key]: value })} />)}</View>
      {invalid && <Text style={{ color: colors.statusDanger }}>{translate("historyFilter.useHexadecimalCharactersForTheShaPrefix")}</Text>}
      {draft.mode === "refs" && <TextInput accessibilityLabel={translate("historyFilter.findReference")} placeholder={translate("historyFilter.findReference")} placeholderTextColor={colors.foregroundMuted} value={refSearch} style={{ ...field, flexBasis: "auto" }} onChangeText={setRefSearch} />}
    </ScrollView>
    {draft.mode === "refs" && <FlatList style={{ maxHeight: 90, flexShrink: 1 }} data={refs.filter(ref => ref.kind !== "head" && ref.name.toLowerCase().includes(refSearch.toLowerCase()))} keyExtractor={ref => ref.name} renderItem={({ item }) =>
      <ScmCheckbox colors={colors} label={item.name} checked={!!draft.refs?.includes(item.name)} onPress={() => {
        const selected = draft.refs ?? [];
        setDraft({ ...draft, refs: selected.includes(item.name) ? selected.filter(name => name !== item.name) : [...selected, item.name] });
      }} />} />}
    <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 4 }}>
      <FeedbackButton colors={colors} accessibilityRole="button" style={button} onPress={onCancel}><Text style={text}>{translate("historyFilter.cancel")}</Text></FeedbackButton>
      <FeedbackButton colors={colors} accessibilityRole="button" style={button} disabled={busy || invalid || draft.mode === "refs" && !draft.refs?.length}
        onPress={() => onApply({ mode: draft.mode, ...(draft.mode === "refs" ? { refs: [...(draft.refs ?? [])].sort() } : {}),
          author: draft.author?.trim() || undefined, message: draft.message?.trim() || undefined, sha: draft.sha?.trim().toLowerCase() || undefined })}><Text style={text}>{translate("historyFilter.apply")}</Text></FeedbackButton>
    </View>
  </View>;
}
