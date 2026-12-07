import { useGitTreeTranslation } from "./i18n/index.ts";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import type { WorkspacePreferences } from "../shared/preferences.ts";
import { FeedbackButton, useTouchControls } from "./button.tsx";
import { DialogButton, DialogFrame } from "./confirm-dialog.tsx";

export function SourceControlOptions({ colors, prefs, root, saving, savePreferences, onClose }: {
  colors: PluginTheme["colors"]; prefs: WorkspacePreferences; root: string; saving: boolean;
  savePreferences(value: WorkspacePreferences): Promise<boolean>; onClose(): void;
}) {
  const { t: translate } = useGitTreeTranslation();
  const compactLabel = translate("sourceControlOptions.compactFolders");

  const baseline = useRef({ compact: prefs.compactFolders, paths: prefs.exclusions.join("\n") });
  const [compact, setCompact] = useState(prefs.compactFolders);
  const [paths, setPaths] = useState(prefs.exclusions.join("\n"));
  const [error, setError] = useState<"concurrent" | "save" | null>(null);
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
        setError("concurrent");
        return;
      }
      const saved = await savePreferences({
        ...prefs, compactFolders: compact === original.compact ? prefs.compactFolders : compact,
        exclusions: nextPaths === original.paths ? prefs.exclusions : nextPaths.split("\n").filter(Boolean),
      });
      if (saved) onClose();
      else setError("save");
    } catch {
      setError("save");
    } finally { pending.current = false; }
  };
  return <DialogFrame colors={colors} title={translate("sourceControlOptions.sourceControlOptions")} closeLabel={translate("sourceControlOptions.close")} onClose={onClose} busy={saving} testID="gittree-options" footer={<>
    <DialogButton colors={colors} label={translate("common.cancel")} onPress={onClose} disabled={saving} />
    <DialogButton colors={colors} label={translate("common.save")} onPress={() => void save()} primary disabled={saving} />
  </>}>
    <View style={{ gap: 4 }}>
      <Text style={heading}>{translate("sourceControlOptions.currentWorkspace")}</Text>
      <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12 }}>{root}</Text>
    </View>
    <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
      <Text style={{ ...text, flex: 1 }}>{compactLabel}</Text>
      <FeedbackButton colors={colors} accessibilityRole="switch" accessibilityLabel={compactLabel} aria-checked={compact}
        disabled={saving} onPress={() => setCompact(value => !value)}
        style={{ minWidth: touch ? 44 : 36, minHeight: touch ? 44 : 30, alignItems: "flex-end", justifyContent: "center", paddingEnd: 8 }}>
        <Icon name={compact ? "ToggleRight" : "ToggleLeft"} size={20} color={compact ? colors.accent : colors.foregroundMuted} />
      </FeedbackButton>
    </View>
    <Text style={heading}>{translate("common.exclusions")}</Text>
    <ScrollView style={{ height: 34, flexGrow: 0 }} keyboardShouldPersistTaps="handled">
      <Text selectable={!!error} accessibilityRole={error ? "alert" : undefined} style={{ color: error ? colors.statusDanger : colors.foregroundMuted, fontSize: 12 }}>
        {error === "concurrent" ? translate("sourceControlOptions.anotherWindowChangedTheExcludedPathsSaveAgain")
          : error === "save" ? translate("sourceControlOptions.couldNotSaveSettingsTryAgain")
            : translate("common.exclusionsHint")}
      </Text>
    </ScrollView>
    <TextInput accessibilityLabel={translate("common.exclusions")} editable={!saving} multiline value={paths} onChangeText={setPaths} style={{ ...text, height: 84, textAlignVertical: "top", borderWidth: 1, borderColor: colors.border, borderRadius: 4, padding: 8 }} />
  </DialogFrame>;
}
