import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fixtures } from "./fixtures.mjs";

let fetches = 0;
globalThis.fetch = () => {
  fetches++;
  throw Error("External requests disabled");
};

const file = new URL("../../../../packages/pi-search/src/search.mjs", import.meta.url);
const source = readFileSync(file, "utf8");
const digest = url => createHash("sha256").update(readFileSync(url)).digest("hex");

// Load only the experimental copies in memory. Resolve their relative imports
// back to the same production dependencies; never write to the submodule.
async function variant(...changes) {
  let code = source;
  for (const [pattern, replacement] of changes) {
    assert.equal([...code.matchAll(pattern)].length, 1, "Recheck the experiment against this source");
    code = code.replace(pattern, () => replacement);
  }
  code = code.replaceAll('from "./', 'from "' + new URL(".", file).href);
  return (await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"))).search;
}

const call = /excerpt\(row\.snippet, query, i \? 230 : 560\)/g;
const minimum = [/t\.length >= 3/g, "t.length >= 2"];
const words = `  const tokenizer = new Intl.Segmenter("en", { granularity: "word" });
  const words = s => Array.from(tokenizer.segment(s.toLowerCase()))
    .filter(w => w.isWordLike).map(w => w.segment);`;
const arms = {
  original: (await import(file)).search,
  prefix: await variant([call, "clip(row.snippet, i ? 230 : 560)"]),
  whole: await variant([call, "row.snippet"]),
  min2: await variant(minimum),
  word2: await variant(minimum, [/  const words = .*;/g, words]),
};

function validate({ id, rows, target, gold, foil }) {
  const input = rows[target].snippet;
  for (const fact of [gold, foil].filter(Boolean)) {
    assert.equal(input.split(fact).length, 2, id);
    assert.equal(JSON.stringify(rows).split(fact).length, 2, id);
  }
  if (id.startsWith("stress/")) return;
  const layout = id.split("/")[1];
  if (["short", "unrelated"].includes(layout)) return assert(input.length < 230, id);
  const middle = ["middle", "rival-first"].includes(layout) ? gold : foil;
  const sides = input.replace(/\s+/g, " ").split(middle);
  assert(sides.length === 2 && sides.every(s => [...s].length > 560), id);
}

async function measure(search, { id, query, rows, target, gold, foil }) {
  let calls = 0;
  const output = await search({ query }, { search: ["exa-mcp"], width: 1 }, {}, undefined, async (provider, q) => {
    calls++;
    assert.equal(provider, "exa-mcp");
    assert.equal(q, query);
    return structuredClone(rows);
  });
  assert(calls >= 1 && !fetches && output.length <= 6000, id);
  const blocks = output.split(/(?=^\[exa-mcp\] )/m);
  assert.equal(blocks.length, rows.length, id);
  const snippets = blocks.map((block, i) => {
    const header = "[exa-mcp] " + rows[i].title + "\n" + rows[i].url;
    assert(block === header || block.startsWith(header + "\n"), id);
    return block.slice(header.length).trim();
  });
  const has = fact => Number(!!fact && snippets[target].includes(fact));
  const hit = has(gold), rival = has(foil);
  return {
    hit, rival, clean: hit - hit * rival, both: hit * rival,
    wrongOnly: gold ? rival * (1 - hit) : 0, negativeRival: gold ? 0 : rival,
    chars: [...output].length, bytes: Buffer.byteLength(output), units: output.length,
    calls, extra: calls - 1, output,
  };
}

const cases = [];
for (const test of fixtures()) {
  validate(test);
  const results = {};
  for (const [name, search] of Object.entries(arms)) results[name] = await measure(search, test);
  cases.push({ ...test, results });
}
assert.equal(new Set(cases.map(t => t.id)).size, cases.length);

const names = Object.keys(arms);
function summarize(group) {
  const totals = {};
  for (const name of names) {
    const sum = {};
    for (const { results } of group) {
      for (const [key, n] of Object.entries(results[name])) {
        if (key !== "output") sum[key] = (sum[key] ?? 0) + n;
      }
    }
    totals[name] = sum;
  }
  return { n: group.length, positives: group.filter(t => t.gold).length, totals };
}

const all = summarize(cases);
const base = all.totals.original;
const decision = {};
for (const name of names.slice(1)) {
  const select = predicate => cases.filter(t => predicate(t.results.original, t.results[name], t.id)).map(t => t.id);
  const gains = select((a, b) => b.hit > a.hit);
  const losses = select((a, b) => b.hit < a.hit);
  const addedRivals = select((a, b) => b.rival > a.rival);
  const changedShort = select((a, b, id) => /\/(short|unrelated)$/.test(id) && b.output !== a.output);
  const s = all.totals[name];
  const pass = gains.includes("zh-refund/middle") && s.hit > base.hit && !losses.length &&
    s.wrongOnly <= base.wrongOnly && s.negativeRival <= base.negativeRival && s.clean >= base.clean &&
    !changedShort.length && !s.extra && s.chars <= base.chars * 1.1 && s.bytes <= base.bytes * 1.1;
  decision[name] = { pass, gains, losses, addedRivals, changedShort };
}

const matrix = cases.filter(t => !t.id.startsWith("stress/"));
const layouts = Object.groupBy(matrix, t => t.id.split("/")[1]);
console.log(JSON.stringify({
  node: process.version, icu: process.versions.icu, fetches,
  sha256: Object.fromEntries(["search", "cache", "boundary", "credentials"].map(
    name => [name, digest(new URL(name + ".mjs", file))])),
  all, matrix: summarize(matrix), stress: summarize(cases.filter(t => t.id.startsWith("stress/"))),
  layouts: Object.fromEntries(Object.entries(layouts).map(([name, group]) => [name, summarize(group)])),
  decision, cases: process.argv.includes("--details") ? cases : undefined,
}, null, 2));
