import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import type { WorkspacePreferences } from "../shared/preferences.ts";
import { FeedbackButton, textButtonStyle, useTouchControls } from "./button.tsx";
import { DialogButton, DialogFrame } from "./confirm-dialog.tsx";
import { chinese, english } from "./messages.ts";

type Language = "en" | "zh-CN";
export function SourceControlOptions({ colors, language, prefs, root, saving, saveError, savePreferences, onClose }: {
  colors: PluginTheme["colors"]; language: Language; prefs: WorkspacePreferences; root: string; saving: boolean; saveError: string | null;
  savePreferences(value: WorkspacePreferences, language: Language): Promise<boolean>; onClose(): void;
}) {
  const zh = language === "zh-CN";
  const t = zh ? chinese : english;
  const baseline = useRef({ language, compact: prefs.compactFolders, paths: prefs.exclusions.join("\n") });
  const [draftLanguage, setLanguage] = useState(language);
  const [compact, setCompact] = useState(prefs.compactFolders);
  const [paths, setPaths] = useState(prefs.exclusions.join("\n"));
  const [error, setError] = useState<{ message: string; fromHost?: boolean } | null>(null);
  const pending = useRef(false);
  const touch = useTouchControls();
  const text = { color: colors.foreground, fontSize: 13 };
  const heading = { ...text, fontWeight: "600" as const };
  const save = async () => {
    if (pending.current || saving) return;
    pending.current = true;
    setError(null);
    try {
      const currentPaths = prefs.exclusions.join("\n");
      const nextPaths = paths.split("\n").filter(Boolean).join("\n");
      const original = baseline.current;
      if (currentPaths !== original.paths && nextPaths !== original.paths && nextPaths !== currentPaths) {
        baseline.current = { ...original, paths: currentPaths };
        setError({ message: zh ? "其他窗口已修改排除路径。再次保存将应用此处的路径。" : "Another window changed the excluded paths. Save again to apply these paths." });
        return;
      }
      const saved = await savePreferences({
        ...prefs, compactFolders: compact === original.compact ? prefs.compactFolders : compact,
        exclusions: nextPaths === original.paths ? prefs.exclusions : nextPaths.split("\n").filter(Boolean),
      }, draftLanguage === original.language ? language : draftLanguage);
      if (saved) onClose();
      else setError({ fromHost: true, message: zh ? "设置保存失败，请重试。" : "Could not save settings. Try again." });
    } catch (reason) {
      setError({ message: reason instanceof Error ? reason.message : String(reason) });
    } finally { pending.current = false; }
  };
  return <DialogFrame colors={colors} title={zh ? "源代码管理选项" : "Source Control options"} closeLabel={zh ? "关闭" : "Close"} onClose={onClose} busy={saving} testID="gittree-options" footer={<>
    <DialogButton colors={colors} label={t.cancel} onPress={onClose} disabled={saving} />
    <DialogButton colors={colors} label={t.save} onPress={() => void save()} primary disabled={saving} />
  </>}>
    <Text style={heading}>{zh ? "插件语言" : "Plugin language"}</Text>
    <View accessibilityRole="radiogroup" style={{ flexDirection: "row", gap: 4, flexWrap: "wrap" }}>
      {(["en", "zh-CN"] as const).map(value => <FeedbackButton key={value} colors={colors} accessibilityRole="radio" aria-checked={draftLanguage === value} disabled={saving} onPress={() => setLanguage(value)} style={textButtonStyle(colors, touch)}>
        <Text style={{ ...text, color: draftLanguage === value ? colors.accent : colors.foreground }}>{value === "en" ? "English" : "简体中文"}</Text>
      </FeedbackButton>)}
    </View>
    <View style={{ marginTop: 6, paddingTop: 12, gap: 4, borderTopWidth: 1, borderColor: colors.border }}>
      <Text style={heading}>{zh ? "当前工作区" : "Current workspace"}</Text>
      <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12 }}>{root}</Text>
    </View>
    <FeedbackButton colors={colors} accessibilityRole="switch" aria-checked={compact} disabled={saving} onPress={() => setCompact(!compact)}
      style={{ minHeight: touch ? 44 : 30, flexDirection: "row", gap: 8, alignItems: "center", paddingHorizontal: 8 }}>
      <Text style={{ ...text, flex: 1 }}>{zh ? "紧凑目录" : "Compact folders"}</Text>
      <Icon name={compact ? "ToggleRight" : "ToggleLeft"} size={20} color={compact ? colors.accent : colors.foregroundMuted} />
    </FeedbackButton>
    <Text style={heading}>{t.exclusions}</Text>
    <ScrollView style={{ height: 34, flexGrow: 0 }} keyboardShouldPersistTaps="handled">
      <Text selectable={!!error} accessibilityRole={error ? "alert" : undefined} style={{ color: error ? colors.statusDanger : colors.foregroundMuted, fontSize: 12 }}>
        {error ? (error.fromHost && saveError) || error.message : t.exclusionsHint}
      </Text>
    </ScrollView>
    <TextInput accessibilityLabel={t.exclusions} editable={!saving} multiline value={paths} onChangeText={setPaths} style={{ ...text, height: 84, textAlignVertical: "top", borderWidth: 1, borderColor: colors.border, borderRadius: 4, padding: 8 }} />
  </DialogFrame>;
}
