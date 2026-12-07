import { useGitTreeTranslation } from "./i18n/index.ts";
import type { PluginTheme } from "@getpaseo/plugin";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { TouchControls, hasVisibleFocus } from "./button.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";

type Anchor = { measureInWindow(callback: (x: number, y: number, width: number, height: number) => void): void };
type Tip = { owner: object; text: string; x: number; y: number; width: number; height: number; interactive: boolean };
const TipContext = createContext<{ colors: PluginTheme["colors"]; show(owner: object, anchor: Anchor | null, text: string, interactive: boolean): void; hide(owner: object): void; dismiss(owner?: object): void } | null>(null);

/** Render above the scroll content, rather than inside a row's stacking context. */
export function TooltipHost({ colors, touch, children }: { touch: boolean; colors: PluginTheme["colors"]; children: ReactNode }) {
  const root = useRef<View>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const epoch = useRef(0);
  const pendingOwner = useRef<object | null>(null);
  const hoveredCard = useRef<object | null>(null);
  const cancelHide = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  const dismiss = (owner?: object) => {
    if (owner && pendingOwner.current !== owner) return;
    cancelHide(); epoch.current++;
    pendingOwner.current = null;
    hoveredCard.current = null;
    setTip(null);
  };
  const hide = (owner: object) => {
    if (owner !== pendingOwner.current || owner === hoveredCard.current) return;
    cancelHide(); epoch.current++;
    timer.current = setTimeout(() => dismiss(owner), 100);
  };
  const show = (owner: object, anchor: Anchor | null, text: string, interactive: boolean) => {
    if (owner !== pendingOwner.current) hoveredCard.current = null;
    cancelHide(); pendingOwner.current = owner; const request = ++epoch.current;
    anchor?.measureInWindow((x, y, width, height) => root.current?.measureInWindow((rx, ry) => {
      if (request !== epoch.current) return;
      setTip({ owner, text, interactive, x: x - rx, y: y - ry, width, height });
    }));
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return <TouchControls.Provider value={touch}><TipContext.Provider value={{ colors, show, hide, dismiss }}>
    <View ref={root} collapsable={false} onLayout={event => setSize(event.nativeEvent.layout)} style={{ flex: 1, minHeight: 0 }}>
      {children}
      {tip ? <View pointerEvents="box-none" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 1000 }}>
        <TooltipCard key={tip.text} tip={tip} size={size} colors={colors}
          onEnter={() => {
            if (tip.owner !== pendingOwner.current) return;
            hoveredCard.current = tip.owner;
            cancelHide();
          }}
          onLeave={() => {
            if (hoveredCard.current === tip.owner) hoveredCard.current = null;
            hide(tip.owner);
          }} />
      </View> : null}
    </View>
  </TipContext.Provider></TouchControls.Provider>;
}

export function useTooltip(text: string, interactive = false) {
  const tips = useContext(TipContext);
  const anchor = useRef<View>(null);
  const owner = useRef({});
  useEffect(() => () => tips?.dismiss(owner.current), []);
  return { anchor, show: () => tips?.show(owner.current, anchor.current, text, interactive), hide: () => tips?.hide(owner.current) };
}

export function useTooltipDismiss() { return useContext(TipContext)?.dismiss; }

function TooltipCard({ tip, size, colors, onEnter, onLeave }: {
  tip: Tip; size: { width: number; height: number }; colors: PluginTheme["colors"]; onEnter(): void; onLeave(): void;
}) {
  const [card, setCard] = useState({ width: 0, height: 0 });
  const measured = card.width > 0 && card.height > 0;
  const left = Math.max(8, Math.min(tip.x + (tip.width - card.width) / 2, size.width - card.width - 8));
  const above = tip.y - card.height - 4;
  const top = above >= 8 ? above : Math.max(8, Math.min(tip.y + tip.height + 4, size.height - card.height - 8));
  return <Pressable testID="gittree-tooltip" accessible={false} pointerEvents={tip.interactive && measured ? "auto" : "none"} onHoverIn={onEnter} onHoverOut={onLeave}
    onLayout={({ nativeEvent: { layout } }) => setCard(previous => previous.width === layout.width && previous.height === layout.height ? previous : layout)}
    style={{ position: "absolute", left: measured ? left : 8, top, maxWidth: Math.min(320, Math.max(0, size.width - 16)), opacity: measured ? 1 : 0, paddingHorizontal: 8, paddingVertical: 5, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border, borderRadius: 4 }}>
    <Text selectable={tip.interactive} style={{ color: colors.foreground, fontSize: 11 }}>{tip.text}</Text>
  </Pressable>;
}

export function TitleInfo({ text, children }: { text: string; children(events: { onHoverIn(): void; onHoverOut(): void; onFocus(event: { currentTarget?: unknown }): void; onBlur(): void; onLongPress(): void }): ReactNode }) {
  const { t: translate } = useGitTreeTranslation();
  const tip = useTooltip(text, true);
  const host = useContext(TipContext);
  const [details, setDetails] = useState(false);
  return <><View ref={tip.anchor} collapsable={false} style={{ flex: 1, minWidth: 0 }}>
    {children({ onHoverIn: tip.show, onHoverOut: tip.hide, onFocus: event => { if (hasVisibleFocus(event.currentTarget)) tip.show(); }, onBlur: tip.hide, onLongPress: () => { tip.hide(); setDetails(true); } })}
  </View>{details && host ? <ConfirmDialog colors={host.colors} title={translate("tooltip.details")} cancelLabel={translate("tooltip.close")} onCancel={() => setDetails(false)}><Text selectable style={{ color: host.colors.foreground }}>{text}</Text></ConfirmDialog> : null}</>;
}
