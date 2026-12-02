import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

type Colors = PluginTheme["colors"];

export function ScmIconButton({ colors, icon, label, onPress, touch = false, disabled = false, active = false, danger = false }: {
  colors: Colors; icon: string; label: string; onPress(): void; touch?: boolean; disabled?: boolean; active?: boolean; danger?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  return <View style={{ position: "relative" }}>
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} aria-pressed={active || undefined}
      onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onPress={() => { setHovered(false); onPress(); }}
      style={({ pressed }) => ({ width: touch ? 44 : 28, height: touch ? 44 : 28, alignItems: "center", justifyContent: "center", borderRadius: 4, opacity: disabled ? 0.35 : 1, backgroundColor: active || hovered || pressed ? colors.surface2 : "transparent", borderWidth: focused ? 1 : 0, borderColor: colors.accent })}>
      <Icon name={icon} size={16} color={danger ? colors.statusDanger : colors.foregroundMuted} />
    </Pressable>
    {hovered && !touch ? <View pointerEvents="none" style={{ position: "absolute", top: 30, right: 0, zIndex: 20, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border, borderRadius: 4, padding: 6, minWidth: 90, maxWidth: 260 }}><Text style={{ color: colors.foreground, fontSize: 11 }}>{label}</Text></View> : null}
  </View>;
}

export function ScmCount({ count, colors }: { count: number | string; colors: Colors }) {
  return <Text style={{ color: colors.foregroundMuted, backgroundColor: colors.surface2, borderRadius: 10, minWidth: 20, paddingHorizontal: 6, fontSize: 11, lineHeight: 18, textAlign: "center" }}>{count}</Text>;
}
