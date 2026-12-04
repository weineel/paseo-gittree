import { defaultLanguage, resolveLanguage, type Language } from "../../shared/languages.ts";
import type { OperationIssue } from "../../shared/operation-issue.ts";
import en from "./en.ts";
import zhCN from "./zh-CN.ts";
import zhTW from "./zh-TW.ts";

export type { Language } from "../../shared/languages.ts";

type MessageShape<T> = T extends string ? string : { [Key in keyof T]: MessageShape<T[Key]> };
type PluralForms = { other: string } & Partial<Record<Intl.LDMLPluralRule, string>>;
type Catalog = MessageShape<Omit<typeof en, "quantities">> & {
  quantities: Record<keyof typeof en.quantities, PluralForms>;
};

export const catalogs = { en, "zh-CN": zhCN, "zh-TW": zhTW } satisfies Record<Language, Catalog>;

export function messages(language: Language): Catalog {
  return catalogs[resolveLanguage(language)] ?? catalogs[defaultLanguage];
}

export type MessageValues = Readonly<Record<string, string | number>>;

const numbers = new Map<Language, Intl.NumberFormat>();
const plurals = new Map<Language, Intl.PluralRules>();

export function formatNumber(language: Language, value: number) {
  let formatter = numbers.get(language);
  if (!formatter) {
    formatter = new Intl.NumberFormat(language);
    numbers.set(language, formatter);
  }
  return formatter.format(value);
}

export function formatMessage(language: Language, template: string, values: MessageValues) {
  return template.replace(/\{\{([a-zA-Z][\w]*)\}\}/g, (placeholder, name: string) => {
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    return typeof value === "number" ? formatNumber(language, value) : value ?? placeholder;
  });
}

export function formatCount(language: Language, forms: PluralForms, count: number) {
  let rules = plurals.get(language);
  if (!rules) {
    rules = new Intl.PluralRules(language);
    plurals.set(language, rules);
  }
  return formatMessage(language, forms[rules.select(count)] ?? forms.other, { count });
}

export function issueMessage(language: Language, issue?: OperationIssue | string) {
  if (!issue) return undefined;
  const code = typeof issue === "string" ? issue : issue.code;
  const labels: Partial<Record<string, string>> = messages(language).issues;
  const label = Object.hasOwn(labels, code) ? labels[code] : undefined;
  return label ? formatMessage(language, label, typeof issue === "string" ? {} : issue.values ?? {}) : undefined;
}
