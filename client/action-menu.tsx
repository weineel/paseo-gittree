import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Modal, Pressable, Text, View, useWindowDimensions } from "react-native";

export function ActionMenu({ colors, label, items, disabled = false, touch = false }: {
  colors: PluginTheme["colors"]; label: string; items: { label: string; onPress(): void; disabled?: boolean }[]; disabled?: boolean; touch?: boolean;
}) {
  const anchor = useRef<View>(null);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const window = useWindowDimensions();
  const width = Math.min(250, window.width - 24);
  const itemHeight = touch ? 44 : 34;
  return <View ref={anchor} collapsable={false}>
    <Pressable accessibilityRole="button" accessibilityLabel={label} aria-haspopup="menu" aria-expanded={!!position} disabled={disabled} onPress={() => anchor.current?.measureInWindow((x, y, w, h) => setPosition({ x: Math.max(12, Math.min(x + w - width, window.width - width - 12)), y: Math.max(12, Math.min(y + h + 4, window.height - itemHeight * items.length - 24)) }))} style={{ width: touch ? 44 : 34, height: touch ? 44 : 30, alignItems: "center", justifyContent: "center", borderLeftWidth: 1, borderColor: colors.border, opacity: disabled ? 0.4 : 1 }}><Icon name="ChevronDown" size={16} color={colors.accentForeground} /></Pressable>
    {position ? <Modal visible transparent animationType="none" onRequestClose={() => setPosition(null)}>
      <View style={{ flex: 1 }}><Pressable accessibilityLabel={label} onPress={() => setPosition(null)} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
        <View accessibilityRole="menu" style={{ position: "absolute", left: position.x, top: position.y, width, paddingVertical: 4, borderRadius: 5, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface2 }}>
          {items.map(item => <Pressable key={item.label} accessibilityRole="menuitem" disabled={item.disabled} onPress={() => { setPosition(null); item.onPress(); }} style={({ pressed }) => ({ minHeight: itemHeight, paddingHorizontal: 14, justifyContent: "center", backgroundColor: pressed ? colors.surface1 : "transparent", opacity: item.disabled ? 0.4 : 1 })}><Text style={{ color: colors.foreground, fontSize: 13 }}>{item.label}</Text></Pressable>)}
        </View>
      </View>
    </Modal> : null}
  </View>;
}
