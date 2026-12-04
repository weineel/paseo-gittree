export const defaultLanguage = "en";

export const languageNames = {
  en: "English",
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
} as const;

export type Language = keyof typeof languageNames;
export const languages = Object.keys(languageNames) as Language[];

export function resolveLanguage(value: unknown): Language {
  return typeof value === "string" && Object.hasOwn(languageNames, value) ? value as Language : defaultLanguage;
}
