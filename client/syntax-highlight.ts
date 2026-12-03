import { highlightCode } from "./vendor/highlight.js";

const languages: Record<string, string> = { js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript", json: "json", jsonc: "json", py: "python", sql: "sql", sh: "bash", bash: "bash", zsh: "bash", html: "xml", htm: "xml", xml: "xml", svg: "xml", vue: "xml", css: "css", yml: "yaml", yaml: "yaml", md: "markdown", markdown: "markdown", java: "java", go: "go", rs: "rust" };
export interface SyntaxToken { text: string; scope: string | null }
const plain = (value: string): SyntaxToken[][] => value.split("\n").map(text => [{ text, scope: null }]);
const decode = (value: string) => value.replace(/&(amp|lt|gt|quot|#x27|#39);/g, entity => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#x27;": "'", "&#39;": "'" })[entity] ?? entity);

/** Consume public escaped markup as text tokens; no DOM or HTML injection is used. */
export function highlightLines(path: string, value: string): SyntaxToken[][] {
  const language = languages[path.split(".").at(-1)?.toLowerCase() ?? ""];
  // Full text remains visible; expensive grammars have a bounded synchronous budget.
  if (!language || value.length > 128 * 1024) return plain(value);
  try {
    const html = highlightCode(value, language);
    const lines: SyntaxToken[][] = [[]], scopes: Array<string | null> = [];
    for (const part of html.match(/<span\b[^>]*>|<\/span>|[^<]+|</g) ?? []) {
      if (part.startsWith("<span")) { scopes.push(/class="([^"]*)"/.exec(part)?.[1].split(/\s+/).find(name => name.startsWith("hljs-"))?.slice(5) ?? scopes.at(-1) ?? null); continue; }
      if (part === "</span>") { scopes.pop(); continue; }
      const pieces = decode(part).split("\n");
      pieces.forEach((text, index) => { if (index) lines.push([]); if (text) lines.at(-1)!.push({ text, scope: scopes.at(-1) ?? null }); });
    }
    if (lines.map(line => line.map(token => token.text).join("")).join("\n") !== value) return plain(value);
    return lines;
  } catch { return plain(value); }
}
export function syntaxPalette(surface: string): Record<string, string> {
  const short = /^#([a-f\d]{3})$/i.exec(surface)?.[1];
  const hex = short ? Array.from(short).map(character => character.repeat(2)).join("") : /^#([a-f\d]{6})/i.exec(surface)?.[1];
  const rgb = hex ? [0, 2, 4].map(start => parseInt(hex.slice(start, start + 2), 16)) : surface.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  const dark = !rgb || rgb.length !== 3 || rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722 < 128;
  return {
    keyword: dark ? "#c586c0" : "#7f219f", string: dark ? "#ce9178" : "#a31515", regexp: dark ? "#d16969" : "#811f3f",
    number: dark ? "#b5cea8" : "#098658", literal: dark ? "#569cd6" : "#0000ff", built_in: dark ? "#4ec9b0" : "#267f99",
    type: dark ? "#4ec9b0" : "#267f99", title: dark ? "#dcdcaa" : "#795e26", attr: dark ? "#9cdcfe" : "#0451a5",
    attribute: dark ? "#9cdcfe" : "#0451a5", variable: dark ? "#9cdcfe" : "#001080", tag: dark ? "#569cd6" : "#800000",
    name: dark ? "#569cd6" : "#800000", symbol: dark ? "#d7ba7d" : "#7f6600", meta: dark ? "#d7ba7d" : "#7f6600",
    comment: dark ? "#6a9955" : "#477a3b", doctag: dark ? "#6a9955" : "#477a3b", section: dark ? "#569cd6" : "#000080",
  };
}
