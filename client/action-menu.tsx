import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Modal, Platform, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { FeedbackButton, hasVisibleFocus } from "./button.tsx";
import { ScmIconButton } from "./scm-controls.tsx";
import { useTooltip } from "./tooltip.tsx";

type MenuItem = { label: string; onPress(): void; disabled?: boolean; divider?: boolean };
export type MenuPosition = { x: number; y: number; width: number; height: number };

export function pointerMenuEvents(open?: (position: MenuPosition) => void) {
  return Platform.OS === "web" && open ? {
    onContextMenu(event: MouseEvent) {
      event.preventDefault();
      event.stopPropagation();
      open({ x: event.clientX, y: event.clientY, width: 0, height: 0 });
    },
  } : {};
}

export function ActionMenu({ colors, label, items, disabled = false, touch = false, ellipsis, onOpenChange }: {
  colors: PluginTheme["colors"]; label: string; items: MenuItem[]; disabled?: boolean; touch?: boolean; ellipsis?: boolean; onOpenChange?(open: boolean): void;
}) {
  const anchor = useRef<View>(null);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const tip = useTooltip(label);
  const open = () => {
    tip.hide();
    anchor.current?.measureInWindow((x, y, width, height) => {
      setPosition({ x, y, width, height }); onOpenChange?.(true);
    });
  };
  const close = () => { setPosition(null); onOpenChange?.(false); };
  return <View ref={anchor} collapsable={false}>
    {ellipsis ? <ScmIconButton colors={colors} icon="Ellipsis" label={label} touch={touch} disabled={disabled} menuOpen={!!position} onPress={open} /> :
      <View ref={tip.anchor} collapsable={false}><FeedbackButton colors={colors} primary accessibilityRole="button" accessibilityLabel={label} aria-haspopup="menu" aria-expanded={!!position} disabled={disabled}
        onHoverIn={() => { if (!touch && !position) tip.show(); }} onHoverOut={tip.hide} onFocus={event => { if (!touch && hasVisibleFocus(event.currentTarget)) tip.show(); }} onBlur={tip.hide}
        onPress={open} style={{ width: touch ? 44 : 28, height: touch ? 44 : 30, alignItems: "center", justifyContent: "center", borderLeftWidth: 1, borderColor: colors.border, opacity: disabled ? 0.4 : 1 }}>
        <Icon name="ChevronDown" size={16} color={colors.accentForeground} />
      </FeedbackButton></View>}
    {position && <MenuPopup colors={colors} label={label} items={items} position={position} touch={touch} onClose={close} />}
  </View>;
}

export function MenuPopup({ colors, label, items, position, touch = false, atPointer = false, hint, onClose }: {
  colors: PluginTheme["colors"]; label: string; items: MenuItem[]; position: MenuPosition; touch?: boolean; atPointer?: boolean; hint?: string; onClose(): void;
}) {
  const [contentHeight, setContentHeight] = useState(0);
  const window = useWindowDimensions();
  const margin = 8, gap = atPointer ? 0 : 4;
  const width = Math.min(250, Math.max(0, window.width - 2 * margin));
  const itemHeight = touch ? 44 : 32;
  const desired = (contentHeight || items.length * itemHeight + items.filter(item => item.divider).length * 7 + (hint ? 34 : 0)) + 10;
  const below = window.height - margin - position.y - position.height - gap;
  const above = position.y - margin - gap;
  const up = desired > below && above > below;
  const height = Math.max(0, Math.min(desired, up ? above : below));
  const top = Math.max(margin, up ? position.y - gap - height : position.y + position.height + gap);
  const origin = atPointer ? position.x : position.x + position.width - width;
  const left = Math.max(margin, Math.min(origin, window.width - width - margin));
  const content = (<View accessibilityRole="menu" accessibilityLabel={label} style={{ width, height, paddingVertical: 4, borderRadius: 5, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface2 }}>
    <ScrollView keyboardShouldPersistTaps="handled" onContentSizeChange={(_, value) => setContentHeight(value)}>
      {items.map(item => <View key={item.label}>
        {item.divider ? <View style={{ height: 1, marginVertical: 3, backgroundColor: colors.border }} /> : null}
        <FeedbackButton colors={colors} accessibilityRole="menuitem" disabled={item.disabled} onPress={() => { onClose(); item.onPress(); }}
          style={{ minHeight: itemHeight, paddingHorizontal: 12, justifyContent: "center", opacity: item.disabled ? 0.4 : 1 }}>
          <Text style={{ color: colors.foreground, fontSize: 13 }}>{item.label}</Text>
        </FeedbackButton>
      </View>)}
      {hint ? <Text style={{ color: colors.foregroundMuted, fontSize: 12, paddingHorizontal: 12, paddingVertical: 5 }}>{hint}</Text> : null}
    </ScrollView>
  </View>);
  if (atPointer) return <PointerPopup left={left} top={top} onClose={onClose}>{content}</PointerPopup>;
  return <Modal visible transparent animationType="none" onRequestClose={onClose}>
    <View style={{ flex: 1 }}>
      <Pressable accessible={false} tabIndex={-1} onPress={onClose} style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }} />
      <View style={{ position: "absolute", left, top }}>{content}</View>
    </View>
  </Modal>;
}

// A non-modal popover leaves other rows available for a second context click.
function PointerPopup({ left, top, onClose, children }: {
  left: number; top: number; onClose(): void; children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = root.current!;
    element.showPopover?.();
    const document = element.ownerDocument;
    const outside = (event: Event) => { if (!event.composedPath().includes(element)) onClose(); };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    document.defaultView?.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
      document.defaultView?.removeEventListener("blur", onClose);
    };
  }, [onClose]);
  return <div ref={root} popover="manual" style={{ position: "fixed", inset: "auto", left, top, margin: 0, border: 0, padding: 0, background: "transparent", zIndex: 1000 }}>
    {children}
  </div>;
}
