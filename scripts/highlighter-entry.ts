import hljs from "highlight.js/lib/core";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import json from "highlight.js/lib/languages/json";
import python from "highlight.js/lib/languages/python";
import sql from "highlight.js/lib/languages/sql";
import bash from "highlight.js/lib/languages/bash";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import yaml from "highlight.js/lib/languages/yaml";
import markdown from "highlight.js/lib/languages/markdown";
import java from "highlight.js/lib/languages/java";
import go from "highlight.js/lib/languages/go";
import rust from "highlight.js/lib/languages/rust";

const highlighter = hljs.newInstance();
for (const [name, grammar] of Object.entries({ javascript, typescript, json, python, sql, bash, xml, css, yaml, markdown, java, go, rust })) highlighter.registerLanguage(name, grammar);

export function highlightCode(value: string, language: string): string {
  return highlighter.highlight(value, { language, ignoreIllegals: true }).value;
}
