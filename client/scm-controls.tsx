import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { Text, View, type TextStyle, type ViewStyle } from "react-native";
import { FeedbackButton, hasVisibleFocus, useTouchControls } from "./button.tsx";
import { useTooltip } from "./tooltip.tsx";
import { formatNumber, useGitTreeTranslation } from "./i18n/index.ts";

type Colors = PluginTheme["colors"];

export function ScmIconButton({ colors, icon, label, onPress, touch = false, disabled = false, active, busy = false, danger = false, menuOpen }: {
  colors: Colors; icon: string; label: string; onPress(): void; touch?: boolean; disabled?: boolean; active?: boolean; busy?: boolean; danger?: boolean; menuOpen?: boolean;
}) {
  const tip = useTooltip(label);
  const hit = touch ? 44 : 24;
  return <View ref={tip.anchor} collapsable={false}>
    <FeedbackButton colors={colors} faceInset={(hit - 22) / 2} accessibilityRole="button" accessibilityLabel={label}
      aria-haspopup={menuOpen === undefined ? undefined : "menu"} aria-expanded={menuOpen}
      disabled={disabled} aria-pressed={active} aria-busy={busy}
      onHoverIn={() => { if (!touch && !menuOpen) tip.show(); }} onHoverOut={tip.hide}
      onFocus={event => { if (hasVisibleFocus(event.currentTarget) && !touch) tip.show(); }} onBlur={tip.hide}
      onPress={() => { tip.hide(); onPress(); }}
      style={{ width: hit, height: hit, alignItems: "center", justifyContent: "center", opacity: disabled && !busy ? 0.35 : 1 }}>
      <Icon name={busy ? "Clock" : icon} size={16} color={busy || active ? colors.accent : danger ? colors.statusDanger : colors.foregroundMuted} />
    </FeedbackButton>
  </View>;
}

export function ScmCheckbox({ colors, label, checked, onPress, disabled, accessibilityLabel = label, style, labelStyle, numberOfLines, children }: {
  colors: Colors; label: string; checked: boolean; onPress(): void; disabled?: boolean; accessibilityLabel?: string;
  style?: ViewStyle; labelStyle?: TextStyle; numberOfLines?: number; children?: ReactNode;
}) {
  const touch = useTouchControls();
  const [hovered, setHovered] = useState(false);
  return <FeedbackButton colors={colors} variant="navigation" accessibilityRole="checkbox" accessibilityLabel={accessibilityLabel}
    aria-checked={checked} disabled={disabled} onPress={onPress} onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={{ minHeight: touch ? 44 : 28, flexDirection: "row", alignItems: "center", paddingHorizontal: 8, gap: 6, ...style }}>
    {({ pressed }) => <>
      <Icon name={checked ? "SquareCheck" : "Square"} size={16} color={checked ? colors.accent : colors.foregroundMuted} />
      <Text numberOfLines={numberOfLines} style={{ flexShrink: 1, fontSize: 13, ...labelStyle, color: !disabled && (hovered || pressed) ? colors.accent : colors.foreground }}>{label}</Text>
      {children}
    </>}
  </FeedbackButton>;
}

export function ScmCount({ count, colors, badge = true, color = colors.foregroundMuted, testID }: { count: number | string; colors: Colors; badge?: boolean; color?: string; testID?: string }) {
  const { locale } = useGitTreeTranslation();
  return <Text testID={testID} style={{ color, backgroundColor: badge ? colors.surface2 : undefined, borderRadius: 10, minWidth: 20, paddingHorizontal: 6, fontSize: 11, lineHeight: 18, textAlign: "center" }}>{typeof count === "number" ? formatNumber(locale, count) : count}</Text>;
}
