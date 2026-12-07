import type { PluginTheme } from "@getpaseo/plugin";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { createContext, useCallback, useContext, useState, type MouseEvent, type ReactNode } from "react";
import { Platform } from "react-native";
import { MenuPopup } from "./action-menu.tsx";
import { messages, type Language } from "./i18n/index.ts";
import { clipboardPaths } from "./clipboard-paths.ts";

type PathTarget = { x: number; y: number; repository: string; path: string | null };
const PathMenuContext = createContext<((target: PathTarget) => void) | null>(null);

export function usePathMenu() {
  const open = useContext(PathMenuContext);
  return (repository: string, path: string | null) => Platform.OS === "web" && open ? {
    onContextMenu(event: MouseEvent) {
      event.preventDefault();
      event.stopPropagation();
      open({ x: event.clientX, y: event.clientY, repository, path });
    },
  } : {};
}

export function PathMenuHost({ workspace, colors, language, children }: {
  workspace: string; colors: PluginTheme["colors"]; language: Language; children: ReactNode;
}) {
  const [target, setTarget] = useState<PathTarget | null>(null);
  const close = useCallback(() => setTarget(null), []);
  const toast = useToast();
  const labels = messages(language).pathMenu;
  const copy = async (kind: "absolute" | "relative") => {
    if (!target) return;
    if (target.path === null) return toast.error(labels.pathEncoding);
    try {
      const paths = clipboardPaths(workspace, target.repository, target.path);
      await copyText(paths[kind]);
    } catch {
      toast.error(labels.copyFailed);
    }
  };
  return <PathMenuContext.Provider value={setTarget}>
    {children}
    {target && <MenuPopup colors={colors} label={labels.title} atPointer
      position={{ x: target.x, y: target.y, width: 0, height: 0 }} onClose={close}
      items={[{ label: labels.absolute, onPress: () => void copy("absolute") }, { label: labels.relative, onPress: () => void copy("relative") }]} />}
  </PathMenuContext.Provider>;
}
