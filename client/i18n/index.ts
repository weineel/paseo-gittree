import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import type { OperationIssue } from "../../shared/operation-issue.ts";
import ar from "./ar.ts";
import en from "./en.ts";
import es from "./es.ts";
import fr from "./fr.ts";
import ja from "./ja.ts";
import ko from "./ko.ts";
import ptBR from "./pt-BR.ts";
import ru from "./ru.ts";
import zhCN from "./zh-CN.ts";

export const catalogs = { ar, en, es, fr, ja, ko, "pt-BR": ptBR, ru, "zh-CN": zhCN };
export const translations = defineTranslations({ resources: catalogs });

export const useGitTreeTranslation = () => useTranslation(translations);
export type Translate = ReturnType<typeof useGitTreeTranslation>["t"];

export type LogKey = keyof typeof en.logs;

const numbers = new Map<string, Intl.NumberFormat>();

export function formatNumber(locale: string, value: number) {
  let formatter = numbers.get(locale);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale);
    numbers.set(locale, formatter);
  }
  return formatter.format(value);
}

export function workflowActionLabel(t: Translate, action: string) {
  const key = action.replace(".", "-");
  if (!Object.hasOwn(en.workflow.actions, key)) return undefined;
  return t(`workflow.actions.${key as keyof typeof en.workflow.actions}`);
}

export function issueMessage(t: Translate, issue?: OperationIssue | string) {
  if (!issue) return undefined;
  const code = typeof issue === "string" ? issue : issue.code;
  if (!Object.hasOwn(en.issues, code)) return undefined;
  const key = code as keyof typeof en.issues;
  const values = typeof issue === "string" ? undefined : issue.values;
  switch (key) {
    case "PULL_POLICY":
      return values?.policy === undefined ? undefined : t("issues.PULL_POLICY", { policy: values.policy });
    case "FILE_BLOCKER":
      return values?.path === undefined ? undefined : t("issues.FILE_BLOCKER", { path: values.path });
    case "DIFF_BYTE_LIMIT":
    case "CONFLICT_BYTE_LIMIT":
      return typeof values?.bytes !== "number" ? undefined : t(`issues.${key}`, { bytes: values.bytes });
    default:
      return t(`issues.${key}`);
  }
}
