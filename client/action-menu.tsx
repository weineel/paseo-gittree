import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Modal, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { FeedbackButton, hasVisibleFocus } from "./button.tsx";
import { ScmIconButton } from "./scm-controls.tsx";
import { useTooltip } from "./tooltip.tsx";

type MenuItem = { label: string; onPress(): void; disabled?: boolean; divider?: boolean };
type Rect = { x: number; y: number; width: number; height: number };

export function ActionMenu({ colors, label, items, disabled = false, touch = false, ellipsis, onOpenChange }: {
  colors: PluginTheme["colors"]; label: string; items: MenuItem[]; disabled?: boolean; touch?: boolean; ellipsis?: boolean; onOpenChange?(open: boolean): void;
}) {
  const anchor = useRef<View>(null);
  const [position, setPosition] = useState<Rect | null>(null);
  const [contentHeight, setContentHeight] = useState(0);
  const window = useWindowDimensions();
  const tip = useTooltip(label);
  const open = () => {
    tip.hide();
    anchor.current?.measureInWindow((x, y, width, height) => {
      setContentHeight(0); setPosition({ x, y, width, height }); onOpenChange?.(true);
    });
  };
  const close = () => { setPosition(null); onOpenChange?.(false); };
  const margin = 8, gap = 4;
  const width = Math.min(250, Math.max(0, window.width - 2 * margin));
  const itemHeight = touch ? 44 : 32;
  const desired = (contentHeight || items.length * itemHeight + items.filter(item => item.divider).length * 7) + 10;
  const below = position ? window.height - margin - position.y - position.height - gap : 0;
  const above = position ? position.y - margin - gap : 0;
  const up = desired > below && above > below;
  const height = Math.max(0, Math.min(desired, up ? above : below));
  const top = position ? Math.max(margin, up ? position.y - gap - height : position.y + position.height + gap) : 0;
  const left = position ? Math.max(margin, Math.min(position.x + position.width - width, window.width - width - margin)) : 0;
  return <View ref={anchor} collapsable={false}>
    {ellipsis ? <ScmIconButton colors={colors} icon="Ellipsis" label={label} touch={touch} disabled={disabled} menuOpen={!!position} onPress={open} /> :
      <View ref={tip.anchor} collapsable={false}><FeedbackButton colors={colors} primary accessibilityRole="button" accessibilityLabel={label} aria-haspopup="menu" aria-expanded={!!position} disabled={disabled}
        onHoverIn={() => { if (!touch && !position) tip.show(); }} onHoverOut={tip.hide} onFocus={event => { if (!touch && hasVisibleFocus(event.currentTarget)) tip.show(); }} onBlur={tip.hide}
        onPress={open} style={{ width: touch ? 44 : 28, height: touch ? 44 : 30, alignItems: "center", justifyContent: "center", borderLeftWidth: 1, borderColor: colors.border, opacity: disabled ? 0.4 : 1 }}>
        <Icon name="ChevronDown" size={16} color={colors.accentForeground} />
      </FeedbackButton></View>}
    {position ? <Modal visible transparent animationType="none" onRequestClose={close}>
      <View style={{ flex: 1 }}><Pressable accessible={false} tabIndex={-1} onPress={close} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
        <View accessibilityRole="menu" accessibilityLabel={label} style={{ position: "absolute", left, top, width, height, paddingVertical: 4, borderRadius: 5, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface2 }}>
          <ScrollView keyboardShouldPersistTaps="handled" onContentSizeChange={(_, value) => setContentHeight(value)}>
            {items.map(item => <View key={item.label}>
              {item.divider ? <View style={{ height: 1, marginVertical: 3, backgroundColor: colors.border }} /> : null}
              <FeedbackButton colors={colors} accessibilityRole="menuitem" disabled={item.disabled} onPress={() => { close(); item.onPress(); }}
                style={{ minHeight: itemHeight, paddingHorizontal: 12, justifyContent: "center", opacity: item.disabled ? 0.4 : 1 }}>
                <Text style={{ color: colors.foreground, fontSize: 13 }}>{item.label}</Text>
              </FeedbackButton>
            </View>)}
          </ScrollView>
        </View>
      </View>
    </Modal> : null}
  </View>;
}
