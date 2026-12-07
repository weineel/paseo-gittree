import { type Language } from "./i18n/index.ts";
import type { PluginTheme } from "@getpaseo/plugin";
import { createContext, useContext, useState, type ComponentProps, type ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { FeedbackButton, hasVisibleFocus, useTouchControls } from "./button.tsx";
import { usePathMenu } from "./path-menu.tsx";
import { TitleInfo } from "./tooltip.tsx";
import type { ChangeRowKey } from "./tree-model.ts";

export const ChangeRowSelection = createContext<{ selectedId: string | null; select(row: ChangeRowKey): void } | null>(null);

/** Depth is relative to the panel inset; repository headers and contents start at one. */
export function changeRowIndent(depth: number) {
  return 8 + 12 * depth;
}

type TitleEvents = Parameters<ComponentProps<typeof TitleInfo>["children"]>[0];

interface ChangeRowProps {
  colors: PluginTheme["colors"];
  label: string;
  testID?: string;
  expanded?: boolean;
  row: ChangeRowKey;
  repositoryPath?: string;
  busy?: boolean;
  indent: number;
  onPress(): void;
  children: ReactNode;
  actions: ReactNode;
  trailing?: ReactNode;
  title?: string;
  language?: Language;
  alwaysShowActions?: boolean;
}

/** The row and its actions are sibling hit targets. Indentation and status belong to the row. */
export function ChangeRow({ colors, label, testID, expanded, row, repositoryPath, busy, indent, onPress, children, actions, trailing, title, language, alwaysShowActions }: ChangeRowProps) {
  const pathMenu = usePathMenu();
  const selection = useContext(ChangeRowSelection);
  const selected = selection?.selectedId === JSON.stringify(row);
  const touch = useTouchControls();
  const [overRow, setOverRow] = useState(false);
  const [overBody, setOverBody] = useState(false);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const inset = touch ? 11 : 1;
  const body = (events?: TitleEvents) => <FeedbackButton colors={colors} variant="navigation" accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={Platform.OS === "web" ? undefined : { selected }} aria-expanded={expanded} aria-pressed={selected} aria-busy={busy} onPress={() => { selection?.select(row); onPress(); }} faceInset={inset}
    onFocus={events?.onFocus} onBlur={events?.onBlur} onLongPress={events?.onLongPress}
    onHoverIn={() => { setOverBody(true); events?.onHoverIn(); }}
    onHoverOut={() => { setOverBody(false); events?.onHoverOut(); }} style={{ flex: 1 }}>
    {selected || overBody ? <View testID="gittree-row-highlight" pointerEvents="none" style={{
      position: "absolute", left: 0, right: 0, top: inset, bottom: inset, borderRadius: 4,
      backgroundColor: selected ? colors.accent : colors.foreground, opacity: selected ? 0.18 : 0.09,
    }} /> : null}
  </FeedbackButton>;
  return <View testID={testID} {...(repositoryPath && row[3] ? pathMenu(repositoryPath, row[3]) : {})} onPointerEnter={() => setOverRow(true)} onPointerLeave={() => setOverRow(false)}
    onFocus={event => setKeyboardFocus(hasVisibleFocus(event.target))} onBlur={() => setKeyboardFocus(false)} onPointerDown={() => setKeyboardFocus(false)}
    style={{ flexDirection: "row", alignItems: "center", minHeight: touch ? 44 : 24 }}>
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {title ? <TitleInfo text={title} language={language}>{body}</TitleInfo> : body()}
    </View>
    <View pointerEvents="none" aria-hidden testID="gittree-row-content" style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", paddingLeft: indent, paddingVertical: inset, gap: 5 }}>{children}</View>
    <View pointerEvents="box-none" style={{ flexDirection: "row", alignItems: "center", opacity: alwaysShowActions || touch || overRow || keyboardFocus ? 1 : 0 }}>{actions}</View>
    {trailing ? <View pointerEvents="none">{trailing}</View> : null}
  </View>;
}
