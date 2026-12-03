import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactNode } from "react";
import { Modal, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";

export function ConfirmDialog({ colors, title, children, confirmLabel, cancelLabel, onConfirm, onCancel, busy = false, disabled = false, testID }: {
  colors: PluginTheme["colors"]; title: string; children: ReactNode;
  confirmLabel?: string; cancelLabel: string; onConfirm?(): void; onCancel(): void;
  busy?: boolean; disabled?: boolean; testID?: string;
}) {
  const { height } = useWindowDimensions();
  const cancel = () => { if (!busy) onCancel(); };
  const button = { minHeight: 44, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 4, justifyContent: "center" as const };
  return <Modal visible transparent animationType="fade" onRequestClose={cancel}>
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 20 }}>
      <Pressable accessibilityLabel={cancelLabel} onPress={cancel} style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, backgroundColor: "rgba(0,0,0,0.35)" }} />
      <View testID={testID} accessibilityViewIsModal style={{ width: "100%", maxWidth: 480, maxHeight: Math.max(180, height - 48), backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 16, gap: 14 }}>
        <Text style={{ color: colors.foreground, fontSize: 16, fontWeight: "600" }}>{title}</Text>
        <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 8 }} keyboardShouldPersistTaps="handled">{children}</ScrollView>
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
          <Pressable accessibilityRole="button" disabled={busy} onPress={cancel} style={{ ...button, borderWidth: 1, borderColor: colors.border, opacity: busy ? 0.5 : 1 }}><Text style={{ color: colors.foreground }}>{cancelLabel}</Text></Pressable>
          {onConfirm && confirmLabel ? <Pressable accessibilityRole="button" disabled={busy || disabled} onPress={onConfirm} style={{ ...button, backgroundColor: colors.accent, opacity: busy || disabled ? 0.5 : 1 }}><Text style={{ color: colors.accentForeground }}>{confirmLabel}</Text></Pressable> : null}
        </View>
      </View>
    </View>
  </Modal>;
}
