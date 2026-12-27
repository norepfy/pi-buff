import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Exercise the installed Pi parser, including quoting and default arguments.
const entry = import.meta.resolve("@earendil-works/pi-coding-agent");
const { expandPromptTemplate } = await import(new URL("./core/prompt-templates.js", entry));

for (const [dir, name, defaultScope] of [
  ["khazix", "reduce-architecture-entropy", "the whole codebase"],
  ["poteto", "audit-agent-context", "all unstructured agent-facing text in this repo"],
]) test(name + " preserves the entire requested scope", () => {
  const content = readFileSync(new URL(`../../prompts/${dir}/${name}.md`, import.meta.url), "utf8");
  for (const [input, expected] of [
    ["", defaultScope],
    ["cli", "cli"],
    ["only the cli directory", "only the cli directory"],
    ['"my app" excluding tests', "my app excluding tests"],
  ]) {
    const result = expandPromptTemplate(`/${name} ${input}`, [{ name, content }]);
    assert.equal(result.match(/^Scope: (.*)$/m)?.[1], expected);
  }
});
