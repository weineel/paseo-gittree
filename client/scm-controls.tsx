import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { hasVisibleFocus, useTooltip } from "./tooltip.tsx";

type Colors = PluginTheme["colors"];

export function ScmIconButton({ colors, icon, label, onPress, touch = false, disabled = false, active, busy = false, danger = false }: {
  colors: Colors; icon: string; label: string; onPress(): void; touch?: boolean; disabled?: boolean; active?: boolean; busy?: boolean; danger?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const tip = useTooltip(label);
  return <View ref={tip.anchor} collapsable={false}>
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} aria-pressed={active} aria-busy={busy}
      onHoverIn={() => { setHovered(true); if (!touch) tip.show(); }} onHoverOut={() => { setHovered(false); tip.hide(); }} onFocus={event => { const visible = hasVisibleFocus(event.currentTarget); setFocused(visible); if (visible && !touch) tip.show(); }} onBlur={() => { setFocused(false); tip.hide(); }} onPress={event => { const native = event.nativeEvent; if (touch || !("detail" in native) || native.detail !== 0) setFocused(false); setHovered(false); tip.hide(); onPress(); }}
      style={({ pressed }) => ({ width: touch ? 44 : 28, height: touch ? 44 : 28, alignItems: "center", justifyContent: "center", borderRadius: 4, opacity: disabled && !busy ? 0.35 : 1, backgroundColor: active ? colors.surface1 : hovered || pressed ? colors.surface2 : "transparent", borderWidth: 1, borderColor: focused || active ? colors.accent : "transparent" })}>
      <Icon name={busy ? "Clock" : icon} size={16} color={busy ? colors.accent : danger ? colors.statusDanger : active ? colors.accent : colors.foregroundMuted} />
    </Pressable>
  </View>;
}

export function ScmCount({ count, colors }: { count: number | string; colors: Colors }) {
  return <Text style={{ color: colors.foregroundMuted, backgroundColor: colors.surface2, borderRadius: 10, minWidth: 20, paddingHorizontal: 6, fontSize: 11, lineHeight: 18, textAlign: "center" }}>{count}</Text>;
}
