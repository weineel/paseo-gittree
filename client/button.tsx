import type { PluginTheme } from "@getpaseo/plugin";
import { createContext, useContext, useState, useSyncExternalStore } from "react";
import { Pressable, View, type PressableProps, type ViewStyle } from "react-native";

type Colors = PluginTheme["colors"];
export const TouchControls = createContext(false);
export const useTouchControls = () => useContext(TouchControls);

const coarsePointer = () => typeof globalThis.matchMedia === "function" ? globalThis.matchMedia("(any-pointer: coarse)") : undefined;
function subscribePointer(change: () => void) {
  const query = coarsePointer();
  query?.addEventListener("change", change);
  return () => query?.removeEventListener("change", change);
}
export function useControlDensity(layout: { platform: string; compact: boolean }) {
  const coarse = useSyncExternalStore(subscribePointer, () => coarsePointer()?.matches ?? false, () => false);
  return layout.compact || layout.platform !== "web" || coarse;
}

export function hasVisibleFocus(target: unknown): boolean {
  if (typeof target === "object" && target !== null && "matches" in target && typeof target.matches === "function") return Boolean(target.matches(":focus-visible"));
  return true;
}

export function textButtonStyle(colors: Colors, touch: boolean, footer = false): ViewStyle {
  return {
    minHeight: touch ? 44 : footer ? 30 : 26, paddingHorizontal: footer ? 12 : 8,
    borderWidth: 1, borderColor: colors.border, borderRadius: 4,
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4,
  };
}

type Props = PressableProps & {
  colors: Colors;
  "aria-pressed"?: boolean;
  variant?: "action" | "navigation";
  primary?: boolean;
  faceInset?: number;
};

/** Paint states inside the hit target, without moving its content or neighbours. */
export function FeedbackButton({ colors, variant = "action", primary, faceInset = 0, children, style, disabled, onFocus, onBlur, onHoverIn, onHoverOut, onPress, ...props }: Props) {
  const touch = useTouchControls();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const action = variant === "action";
  const selected = props["aria-pressed"] || props["aria-selected"] || (props.accessibilityRole === "radio" && props["aria-checked"] === true);
  const face: ViewStyle = { position: "absolute", top: faceInset, bottom: faceInset, left: faceInset, right: faceInset, borderRadius: 4 };
  return <Pressable {...props} disabled={disabled}
    onFocus={event => { setFocused(hasVisibleFocus(event.currentTarget)); onFocus?.(event); }}
    onBlur={event => { setFocused(false); onBlur?.(event); }}
    onHoverIn={action ? event => { setHovered(true); onHoverIn?.(event); } : onHoverIn}
    onHoverOut={action ? event => { setHovered(false); onHoverOut?.(event); } : onHoverOut}
    onPress={event => {
      if ("detail" in event.nativeEvent && event.nativeEvent.detail !== 0) setFocused(false);
      onPress?.(event);
    }}
    style={state => [disabled && !props["aria-busy"] && { opacity: 0.45 }, typeof style === "function" ? style(state) : style,
      touch && { minWidth: 44, minHeight: 44 }, { outlineWidth: 0 }]}>
    {state => <>
      {action && selected ? <View pointerEvents="none" style={[face, { backgroundColor: colors.accent, opacity: 0.16 }]} /> : null}
      {action && !disabled && (state.pressed || hovered) ? <View pointerEvents="none" testID="gittree-button-feedback" style={[face, { backgroundColor: primary ? colors.accentForeground : colors.foreground, opacity: state.pressed ? 0.22 : 0.11 }]} /> : null}
      {typeof children === "function" ? children(state) : children}
      {focused && !disabled ? <View pointerEvents="none" testID="gittree-focus-ring" style={[face, { borderWidth: 2, borderColor: primary ? colors.accentForeground : colors.accent }]} /> : null}
    </>}
  </Pressable>;
}
