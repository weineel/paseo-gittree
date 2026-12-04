import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { catalogs, formatCount, issueMessage, messages } from "../client/i18n/index.ts";
import { languages, resolveLanguage } from "../shared/languages.ts";
import { preferences } from "../shared/preferences.ts";

type Entry = string | { readonly [key: string]: Entry };

function placeholders(value: string) {
  return [...new Set([...value.matchAll(/\{\{([a-zA-Z][\w]*)\}\}/g)].map(match => match[1]))].sort();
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

test("each registered language has matching messages, parameters, and plugin listing copy", () => {
  const manifest = JSON.parse(readFileSync(new URL("../paseo-plugin.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(catalogs).sort(), [...languages].sort());
  assert.deepEqual(Object.keys(manifest.translations).sort(), languages.filter(language => language !== "en").sort());
  const { quantities: baseQuantities, ...baseCopy } = messages("en");
  for (const language of languages) {
    const { quantities, ...copy } = messages(language);
    compareCatalog(baseCopy, copy, language);
    assert.deepEqual(Object.keys(quantities).sort(), Object.keys(baseQuantities).sort(), language);
    const pluralCategories = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
    for (const name of Object.keys(baseQuantities) as Array<keyof typeof baseQuantities>) {
      assert.deepEqual(Object.keys(quantities[name]).sort(), [...pluralCategories].sort(), `${language}.${name}`);
      for (const category of pluralCategories) compareCatalog(baseQuantities[name].other, quantities[name][category]!, `${language}.${name}.${category}`);
    }
    const listing = language === "en" ? manifest : manifest.translations[language];
    assert.ok(listing.name.trim() && listing.description.trim(), language);
  }
});

test("unknown language falls back without invalidating the daemon's saved workspace preferences", () => {
  const workspaces = { workspace: { view: "list", exclusions: ["vendor"] } };
  const saved = preferences.schema.parse({ language: "unsupported", workspaces });
  assert.equal(saved.language, "en");
  assert.equal(saved.workspaces.workspace.view, "list");
  assert.deepEqual(saved.workspaces.workspace.exclusions, ["vendor"]);
  assert.equal(preferences.schema.parse({ language: "zh-TW" }).language, "zh-TW");
  assert.equal(preferences.schema.parse({ language: "zh-CN" }).language, "zh-CN");
  assert.equal(preferences.schema.parse({}).language, "en");
  assert.equal(resolveLanguage(undefined), "en");
});

test("counts and structured Git explanations are rendered in the selected language", () => {
  const files = messages("en").quantities.shownFiles;
  assert.equal(formatCount("en", files, 1), "1 shown file");
  assert.equal(formatCount("en", files, 1300), "1,300 shown files");
  assert.match(issueMessage("zh-TW", { code: "DIFF_BYTE_LIMIT", values: { bytes: 1024 } })!, /1,024.*位元組/);
  assert.equal(issueMessage("en", "constructor"), undefined);
});
