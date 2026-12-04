import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { FeedbackButton, hasVisibleFocus } from "./button.tsx";
import { useTooltip } from "./tooltip.tsx";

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

export function ScmCount({ count, colors, badge = true }: { count: number | string; colors: Colors; badge?: boolean }) {
  return <Text style={{ color: colors.foregroundMuted, backgroundColor: badge ? colors.surface2 : undefined, borderRadius: 10, minWidth: 20, paddingHorizontal: 6, fontSize: 11, lineHeight: 18, textAlign: "center" }}>{count}</Text>;
}
