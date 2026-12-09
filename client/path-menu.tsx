import type { PluginTheme } from "@getpaseo/plugin";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { MenuPopup, pointerMenuEvents } from "./action-menu.tsx";
import { useGitTreeTranslation } from "./i18n/index.ts";
import { clipboardPaths } from "./clipboard-paths.ts";

type PathTarget = { x: number; y: number; repository: string; path: string | null };
const PathMenuContext = createContext<((target: PathTarget) => void) | null>(null);

export function usePathMenu() {
  const open = useContext(PathMenuContext);
  return (repository: string, path: string | null) => pointerMenuEvents(open ? ({ x, y }) => open({ x, y, repository, path }) : undefined);
}

export function PathMenuHost({ workspace, colors, children }: {
  workspace: string; colors: PluginTheme["colors"]; children: ReactNode;
}) {
  const { t: translate } = useGitTreeTranslation();
  const [target, setTarget] = useState<PathTarget | null>(null);
  const close = useCallback(() => setTarget(null), []);
  const toast = useToast();
  const copy = async (kind: "absolute" | "relative") => {
    if (!target) return;
    if (target.path === null) return toast.error(translate("pathMenu.pathEncoding"));
    try {
      const paths = clipboardPaths(workspace, target.repository, target.path);
      await copyText(paths[kind]);
    } catch {
      toast.error(translate("pathMenu.copyFailed"));
    }
  };
  return <PathMenuContext.Provider value={setTarget}>
    {children}
    {target && <MenuPopup colors={colors} label={translate("pathMenu.title")} atPointer
      position={{ x: target.x, y: target.y, width: 0, height: 0 }} onClose={close}
      items={[{ label: translate("pathMenu.absolute"), onPress: () => void copy("absolute") }, { label: translate("pathMenu.relative"), onPress: () => void copy("relative") }]} />}
  </PathMenuContext.Provider>;
}
