import { messages, type Language } from "./i18n/index.ts";
import type { PluginTheme } from "@getpaseo/plugin";

export function changeStatus(status: string, colors: PluginTheme["colors"], language: Language) {
  const color = status === "U" ? colors.statusWarning : status === "D" ? colors.statusDanger :
    status === "A" || status === "?" ? colors.statusSuccess : colors.foregroundMuted;
  const labels: Partial<Record<string, string>> = messages(language).changeStatus;
  return { name: Object.hasOwn(labels, status) ? labels[status] ?? status : status, color };
}
