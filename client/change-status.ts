import type { PluginTheme } from "@getpaseo/plugin";
import { translations, type Translate } from "./i18n/index.ts";

export function changeStatus(status: string, colors: PluginTheme["colors"], t: Translate) {
  const color = status === "U" ? colors.statusWarning : status === "D" ? colors.statusDanger :
    status === "A" || status === "?" ? colors.statusSuccess : colors.foregroundMuted;
  const labels = translations.resources.en.changeStatus;
  const key = status === "." ? "unchanged" : status;
  return { name: Object.hasOwn(labels, key) ? t(`changeStatus.${key as keyof typeof labels}`) : status, color };
}
