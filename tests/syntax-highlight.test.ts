import assert from "node:assert/strict";
import test from "node:test";
import { highlightLines, syntaxPalette } from "../client/syntax-highlight.ts";

test("syntax highlighting preserves source exactly, including escaped markup and multiline comments", () => {
  const source = '/* first\n * second */\nexport const value: string = "<script>&lt; \\"quoted\\"";\n';
  const lines = highlightLines("source.ts", source);
  assert.equal(lines.map(line => line.map(token => token.text).join("")).join("\n"), source);
  assert.ok(lines[0].some(token => token.scope === "comment"));
  assert.ok(lines[1].some(token => token.scope === "comment"));
  assert.ok(lines[2].some(token => token.scope === "keyword"));
  assert.ok(lines[2].some(token => token.scope === "string"));
});

test("unknown and very large syntax inputs stay exact plain text; light and dark palettes have distinct contrast", () => {
  const unknown = "<html> & raw\n\tdata";
  assert.equal(highlightLines("source.unknown", unknown).flat().map(token => token.text).join(""), "<html> & raw\tdata");
  assert.ok(highlightLines("source.unknown", unknown).flat().every(token => token.scope === null));
  const long = "a".repeat(128 * 1024 + 1);
  assert.deepEqual(highlightLines("source.ts", long), [[{ text: long, scope: null }]]);
  assert.equal(syntaxPalette("#fff").keyword, syntaxPalette("#ffffff").keyword);
  assert.notEqual(syntaxPalette("#fff").keyword, syntaxPalette("#151515").keyword);
});
