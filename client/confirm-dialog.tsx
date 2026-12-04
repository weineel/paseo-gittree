import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { FeedbackButton, textButtonStyle, useTouchControls } from "./button.tsx";

type Colors = PluginTheme["colors"];

export function DialogButton({ colors, label, onPress, disabled, primary, danger }: {
  colors: Colors; label: string; onPress(): void; disabled?: boolean; primary?: boolean; danger?: boolean;
}) {
  const touch = useTouchControls();
  return <FeedbackButton colors={colors} primary={primary} accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={{ ...textButtonStyle(colors, touch, true), backgroundColor: primary ? colors.accent : colors.surface1, borderColor: primary ? colors.accent : colors.border, opacity: disabled ? 0.45 : 1 }}>
    <Text style={{ fontSize: 13, color: primary ? colors.accentForeground : danger ? colors.statusDanger : colors.foreground }}>{label}</Text>
  </FeedbackButton>;
}

export function DialogFrame({ colors, title, subtitle, closeLabel, onClose, children, footer, testID, scroll = true, visible = true, busy, onShow }: {
  colors: Colors; title: string; subtitle?: string; closeLabel?: string; onClose(): void; children: ReactNode; footer: ReactNode;
  testID?: string; scroll?: boolean; visible?: boolean; busy?: boolean; onShow?(): void;
}) {
  const touch = useTouchControls();
  const close = () => { if (!busy) onClose(); };
  const hit = touch ? 44 : 24;
  return <Modal visible={visible} transparent animationType="none" onShow={onShow} onRequestClose={close}>
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}><View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 12 }}>
      <Pressable accessible={false} tabIndex={-1} onPress={close} style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, backgroundColor: "rgba(0,0,0,0.4)" }} />
      <View testID={testID} accessibilityViewIsModal accessibilityLabel={title} style={{ width: "100%", maxWidth: 480, maxHeight: "100%", flexShrink: 1, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border, borderRadius: 8, overflow: "hidden" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderColor: colors.border }}>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 16, fontWeight: "600" }}>{title}</Text>
            {subtitle ? <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>{subtitle}</Text> : null}
          </View>
          {closeLabel ? <FeedbackButton colors={colors} accessibilityRole="button" accessibilityLabel={closeLabel} disabled={busy} onPress={close} faceInset={(hit - 22) / 2} style={{ height: hit, width: hit, alignItems: "center", justifyContent: "center" }}>
            <Icon name="X" size={16} color={colors.foregroundMuted} />
          </FeedbackButton> : null}
        </View>
        {scroll ? <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ padding: 14, gap: 8 }} keyboardShouldPersistTaps="handled">{children}</ScrollView> : children}
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8, paddingHorizontal: 14, paddingVertical: 8, borderTopWidth: 1, borderColor: colors.border }}>{footer}</View>
      </View>
    </View></KeyboardAvoidingView>
  </Modal>;
}

export function ConfirmDialog({ colors, title, children, confirmLabel, cancelLabel, onConfirm, onCancel, busy = false, disabled = false, testID, closeLabel }: {
  colors: Colors; title: string; children: ReactNode; confirmLabel?: string; cancelLabel: string; onConfirm?(): void; onCancel(): void;
  busy?: boolean; disabled?: boolean; testID?: string; closeLabel?: string;
}) {
  return <DialogFrame colors={colors} title={title} closeLabel={closeLabel} onClose={onCancel} busy={busy} testID={testID} footer={<>
    <DialogButton colors={colors} label={cancelLabel} onPress={onCancel} disabled={busy} />
    {onConfirm && confirmLabel ? <DialogButton colors={colors} label={confirmLabel} primary onPress={onConfirm} disabled={busy || disabled} /> : null}
  </>}>{children}</DialogFrame>;
}
