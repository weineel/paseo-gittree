import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { catalogs, issueMessage, translations, type Translate } from "../client/i18n/index.ts";
import { preferences } from "../shared/preferences.ts";

type Entry = string | { readonly [key: string]: Entry };
const locales = ["ar", "en", "es", "fr", "ja", "ko", "pt-BR", "ru", "zh-CN"] as const;

function placeholders(value: string) {
  return [...new Set([...value.matchAll(/\{\{([a-zA-Z][\w]*)(?:,\s*(\w+))?\}\}/g)].map(match => match.slice(1).join(":")))].sort();
}

function compareCatalog(expected: Entry, actual: Entry, key: string) {
  if (typeof expected === "string") {
    assert.ok(typeof actual === "string" && actual.trim(), key);
    assert.deepEqual(placeholders(actual), placeholders(expected), key);
    return;
  }
  assert.equal(typeof actual, "object", key);
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), key);
  for (const [name, value] of Object.entries(expected)) {
    compareCatalog(value, (actual as Record<string, Entry>)[name], `${key}.${name}`);
  }
}

test("every Paseo language has complete interface and listing translations", () => {
  const manifest = JSON.parse(readFileSync(new URL("../paseo-plugin.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(catalogs).sort(), [...locales].sort());
  assert.deepEqual(Object.keys(manifest.translations).sort(), locales.filter(locale => locale !== "en").sort());
  const { quantities: baseQuantities, ...baseCopy } = catalogs.en;
  for (const locale of locales) {
    const { quantities, ...copy } = catalogs[locale];
    compareCatalog(baseCopy, copy, locale);
    const expected: Record<string, string> = {};
    for (const [key, message] of Object.entries(baseQuantities)) {
      if (!key.endsWith("_other")) continue;
      const base = key.slice(0, -6);
      for (const plural of new Intl.PluralRules(locale).resolvedOptions().pluralCategories) expected[`${base}_${plural}`] = message;
    }
    compareCatalog(expected, quantities, `${locale}.quantities`);
    const listing = locale === "en" ? manifest : manifest.translations[locale];
    assert.ok(listing.name.trim() && listing.description.trim(), locale);
  }
});

test("a legacy daemon language is ignored without invalidating saved workspace preferences", () => {
  const workspaces = { workspace: { view: "list", exclusions: ["vendor"] } };
  const saved = preferences.schema.parse({ language: "zh-TW", workspaces });
  assert.equal(Object.hasOwn(saved, "language"), false);
  assert.equal(saved.workspaces.workspace.view, "list");
  assert.deepEqual(saved.workspaces.workspace.exclusions, ["vendor"]);
});

test("Paseo resolves plural categories, formatted numbers and structured Git issues in the app locale", () => {
  let locale = "en";
  const runtime = new PluginTranslationRuntime({ getLocale: () => locale, subscribe: () => () => {} });
  const t: Translate = (key, ...args) => runtime.t(translations, key, ...args);
  try {
    const title = translations.message("host.diff");
    assert.equal(runtime.resolve(title), "GitTree Diff");
    assert.equal(t("quantities.shownFiles", { count: 1300 }), "1,300 shown files");
    locale = "ru";
    assert.equal(t("quantities.shownFiles", { count: 2 }), "2 показанных файла");
    assert.equal(t("quantities.shownFiles", { count: 5 }), "5 показанных файлов");
    locale = "ar";
    assert.equal(t("quantities.shownFiles", { count: 0 }), `${new Intl.NumberFormat("ar").format(0)} ملف معروض`);
    assert.equal(t("quantities.shownFiles", { count: 3 }), `${new Intl.NumberFormat("ar").format(3)} ملفات معروضة`);
    assert.equal(runtime.resolve(title), "فروقات GitTree");
    const path = "src/copy.txt";
    assert.ok(issueMessage(t, { code: "FILE_BLOCKER", values: { path } })?.includes(`\u2068${path}\u2069`));
    locale = "zh-CN";
    assert.match(issueMessage(t, { code: "DIFF_BYTE_LIMIT", values: { bytes: 1024 } })!, /1,024.*字节/);
    assert.equal(issueMessage(t, "constructor"), undefined);
    assert.equal(issueMessage(t, "FILE_BLOCKER"), undefined);
  } finally {
    runtime.dispose();
  }
});
