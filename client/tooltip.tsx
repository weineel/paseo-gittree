import type { PluginTheme } from "@getpaseo/plugin";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { ConfirmDialog } from "./confirm-dialog.tsx";

type Anchor = { measureInWindow(callback: (x: number, y: number, width: number, height: number) => void): void };
type Tip = { owner: object; text: string; x: number; y: number; width: number; interactive: boolean };
const TipContext = createContext<{ colors: PluginTheme["colors"]; show(owner: object, anchor: Anchor | null, text: string, interactive: boolean): void; hide(owner?: object): void; dismiss(): void; cancelHide(): void } | null>(null);

/** Render above the scroll content, rather than inside a row's stacking context. */
export function TooltipHost({ colors, children }: { colors: PluginTheme["colors"]; children: ReactNode }) {
  const root = useRef<View>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const epoch = useRef(0);
  const pendingOwner = useRef<object | null>(null);
  const cancelHide = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  const hide = (owner?: object) => {
    if (owner && pendingOwner.current !== owner) return;
    cancelHide(); epoch.current++;
    timer.current = setTimeout(() => { pendingOwner.current = null; setTip(null); }, 100);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return <TipContext.Provider value={{ colors, cancelHide, hide, dismiss() { cancelHide(); epoch.current++; pendingOwner.current = null; setTip(null); }, show(owner, anchor, text, interactive) {
    cancelHide(); pendingOwner.current = owner; const request = ++epoch.current;
    anchor?.measureInWindow((x, y, width, height) => root.current?.measureInWindow((rx, ry) => {
      if (request !== epoch.current) return;
      const cardWidth = Math.min(320, Math.max(160, size.width - 16));
      setTip({ owner, text, interactive, width: cardWidth, x: Math.max(8, Math.min(x - rx + width - cardWidth, size.width - cardWidth - 8)), y: Math.max(8, Math.min(y - ry + height + 5, size.height - 110)) });
    }));
  } }}>
    <View ref={root} collapsable={false} onLayout={event => setSize(event.nativeEvent.layout)} style={{ flex: 1, minHeight: 0 }}>
      {children}
      {tip ? <View pointerEvents="box-none" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 1000 }}>
        <Pressable testID="gittree-tooltip" pointerEvents={tip.interactive ? "auto" : "none"} onHoverIn={cancelHide} onHoverOut={() => hide()} onLayout={event => {
          const height = event.nativeEvent.layout.height;
          if (tip.y + height > size.height - 8) setTip(value => value === tip ? { ...value, y: Math.max(8, size.height - height - 8) } : value);
        }} style={{ position: "absolute", left: tip.x, top: tip.y, width: tip.width, padding: 8, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border, borderRadius: 4 }}>
          <Text selectable={tip.interactive} style={{ color: colors.foreground, fontSize: 11 }}>{tip.text}</Text>
        </Pressable>
      </View> : null}
    </View>
  </TipContext.Provider>;
}

export function useTooltip(text: string, interactive = false) {
  const tips = useContext(TipContext);
  const anchor = useRef<View>(null);
  const owner = useRef({});
  useEffect(() => () => tips?.hide(owner.current), []);
  return { anchor, show: () => tips?.show(owner.current, anchor.current, text, interactive), hide: () => tips?.hide(owner.current) };
}

export function useTooltipDismiss() { return useContext(TipContext)?.dismiss; }

/** Web supplies focus-visible; native focus continues to use the platform event. */
export function hasVisibleFocus(target: unknown): boolean {
  if (typeof target === "object" && target !== null && "matches" in target && typeof target.matches === "function") return Boolean(target.matches(":focus-visible"));
  return true;
}

export function TitleInfo({ text, children, language = "en" }: { text: string; children(events: { onHoverIn(): void; onHoverOut(): void; onFocus(event: { currentTarget?: unknown }): void; onBlur(): void; onLongPress(): void }): ReactNode; language?: "en" | "zh-CN" }) {
  const tip = useTooltip(text, true);
  const host = useContext(TipContext);
  const [details, setDetails] = useState(false);
  return <><View ref={tip.anchor} collapsable={false} style={{ flex: 1, minWidth: 0 }}>
    {children({ onHoverIn: tip.show, onHoverOut: tip.hide, onFocus: event => { if (hasVisibleFocus(event.currentTarget)) tip.show(); }, onBlur: tip.hide, onLongPress: () => { tip.hide(); setDetails(true); } })}
  </View>{details && host ? <ConfirmDialog colors={host.colors} title={language === "zh-CN" ? "详细信息" : "Details"} cancelLabel={language === "zh-CN" ? "关闭" : "Close"} onCancel={() => setDetails(false)}><Text selectable style={{ color: host.colors.foreground }}>{text}</Text></ConfirmDialog> : null}</>;
}
