import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anonymousSources, providerOf, search, searches } from "../../../../packages/pi-search/src/search.mjs";
import { load, save } from "../../../../packages/pi-search/src/settings.mjs";

const hit = (name, url = "https://example.org/" + name) => ({ url, title: name, snippet: "summary for " + name });

test("all 11 sources follow NEEDLE-informed default catalog order and map to 7 providers", () => {
  const keys = Object.keys(searches);
  assert.equal(keys.length, 11);
  assert.deepEqual(keys, [
    "perplexity",
    "keenable-api",
    "exa-lite",
    "brave",
    "parallel",
    "deepseek",
    "exa-mcp",
    "parallel-mcp",
    "keenable",
    "codex",
    "openai",
  ]);
  assert.deepEqual(anonymousSources, ["exa-mcp", "parallel-mcp", "keenable"]);
  assert.equal(providerOf("exa-lite"), "exa");
  assert.equal(providerOf("exa-mcp"), "exa");
  assert.equal(providerOf("parallel"), "parallel");
  assert.equal(providerOf("parallel-mcp"), "parallel");
  assert.equal(providerOf("keenable-api"), "keenable");
  assert.equal(providerOf("keenable"), "keenable");
  assert.equal(providerOf("codex"), "openai");
  assert.equal(providerOf("openai"), "openai");
  assert.equal(providerOf("perplexity"), "perplexity");
  assert.equal(providerOf("brave"), "brave");
  assert.equal(providerOf("deepseek"), "deepseek");
});

test("parallel mode selects first enabled entry per distinct provider before same-provider alternatives", async () => {
  const started = [];
  const gate = Promise.withResolvers();
  const config = { search: ["exa-lite", "exa-mcp", "parallel", "parallel-mcp", "keenable"], width: 2, maxChars: 2000 };
  const pending = search({ query: "q" }, config, null, null, async (id) => {
    started.push(id);
    await gate.promise;
    return [hit(id)];
  });
  assert.deepEqual(started, ["exa-lite", "parallel"]);
  gate.resolve();
  const out = await pending;
  assert.match(out, /\[exa-lite\]/);
  assert.match(out, /\[parallel\]/);
  assert.doesNotMatch(out, /exa-mcp|parallel-mcp|keenable/);
});

test("codex and openai share provider openai in parallel selection; backup runs only on failure", async () => {
  const calls = [];
  const gate = Promise.withResolvers();
  const config = { search: ["codex", "openai", "exa-mcp"], width: 2, maxChars: 2000 };
  const pending = search({ query: "q" }, config, null, null, async (id) => {
    calls.push(id);
    await gate.promise;
    if (id === "codex") throw Error("SECRET-CODEX-ERR");
    return [hit(id)];
  });
  // Initial parallel wave must NOT include both codex and openai
  assert.deepEqual(calls, ["codex", "exa-mcp"]);
  gate.resolve();
  const out = await pending;
  assert.deepEqual(calls, ["codex", "exa-mcp", "openai"]);
  assert.match(out, /\[openai\]/);
  assert.match(out, /\[exa-mcp\]/);
  assert.doesNotMatch(out, /SECRET-CODEX-ERR/);
});

test("same-provider enabled backup runs on empty or error; never enables unselected sources", async () => {
  const calls = [];
  const config = { search: ["exa-lite", "exa-mcp", "parallel"], width: 2, maxChars: 2000 };
  const out = await search({ query: "q" }, config, null, null, async (id) => {
    calls.push(id);
    if (id === "exa-lite") return []; // empty triggers same-provider backup
    return [hit(id)];
  });
  assert.deepEqual(calls, ["exa-lite", "parallel", "exa-mcp"]);
  assert.match(out, /\[exa-mcp\]/);
  assert.match(out, /\[parallel\]/);

  // Only one enabled entry for exa and no parallel-mcp enabled -> cannot implicitly call parallel-mcp
  const onlyCalls = [];
  const onlyOut = await search(
    { query: "q" },
    { search: ["exa-lite", "parallel"], width: 2, maxChars: 2000 },
    null,
    null,
    async (id) => {
      onlyCalls.push(id);
      if (id === "exa-lite") throw Error("HTTP 503");
      return [hit(id)];
    },
  );
  assert.deepEqual(onlyCalls, ["exa-lite", "parallel"]);
  assert.match(onlyOut, /\[parallel\]/);
  assert.doesNotMatch(onlyOut, /exa-mcp|parallel-mcp/);
});

test("when a full parallel wave fails including same-provider backups, advances to next wave", async () => {
  const calls = [];
  const config = { search: ["exa-lite", "exa-mcp", "parallel", "keenable", "brave"], width: 2, maxChars: 2000 };
  const out = await search({ query: "q" }, config, null, null, async (id) => {
    calls.push(id);
    if (["exa-lite", "exa-mcp", "parallel"].includes(id)) throw Error("HTTP 500");
    return [hit(id)];
  });
  assert.deepEqual(calls, ["exa-lite", "parallel", "exa-mcp", "keenable", "brave"]);
  assert.match(out, /\[keenable\]/);
  assert.match(out, /\[brave\]/);
});

test("sequential width=1 strictly follows configured order even with interleaved same-provider entries", async () => {
  const calls = [];
  const config = { search: ["exa-lite", "parallel", "exa-mcp"], width: 1, maxChars: 2000 };
  const out = await search({ query: "q" }, config, null, null, async (id) => {
    calls.push(id);
    if (id === "exa-lite") throw Error("HTTP 429");
    if (id === "parallel") return [];
    return [hit(id)];
  });
  assert.deepEqual(calls, ["exa-lite", "parallel", "exa-mcp"]);
  assert.match(out, /\[exa-mcp\]/);
});

test("single provider with multiple enabled entries does not run them concurrently", async () => {
  const started = [];
  const gate = Promise.withResolvers();
  const config = { search: ["exa-mcp", "exa-lite"], width: 2, maxChars: 2000 };
  const pending = search({ query: "q" }, config, null, null, async (id) => {
    started.push(id);
    await gate.promise;
    return [hit(id)];
  });
  assert.deepEqual(started, ["exa-mcp"]);
  gate.resolve();
  const out = await pending;
  assert.deepEqual(started, ["exa-mcp"]);
  assert.match(out, /\[exa-mcp\]/);
});

test("multi-query concurrent execution respects provider diversity, retries and maxChars independently", async () => {
  const calls = [];
  const config = { search: ["perplexity", "exa-lite", "exa-mcp", "brave"], width: 2, maxChars: 600 };
  const out = await search({ query: ["alpha", "beta"], limit: 2 }, config, null, null, async (id, q) => {
    calls.push(`${q}:${id}`);
    if (q === "alpha" && id === "exa-lite") throw Error("SECRET-API-TOKEN");
    if (q === "beta" && id === "perplexity") return [];
    return [hit(`${q}-${id}`)];
  });
  // alpha: perplexity succeeds, exa-lite fails -> falls back to exa-mcp (same provider). brave never called.
  // beta: perplexity empty, exa-lite succeeds. brave never called.
  assert.ok(calls.includes("alpha:perplexity"));
  assert.ok(calls.includes("alpha:exa-lite"));
  assert.ok(calls.includes("alpha:exa-mcp"));
  assert.ok(!calls.includes("alpha:brave"));
  assert.ok(calls.includes("beta:perplexity"));
  assert.ok(calls.includes("beta:exa-lite"));
  assert.ok(!calls.includes("beta:exa-mcp"));
  assert.ok(!calls.includes("beta:brave"));
  assert.doesNotMatch(out, /SECRET-API-TOKEN/);
  assert.ok(out.length <= 600);
  assert.match(out, /^#1\n[\s\S]*#2\n/);
});

test("configured settings.json overrides are strictly respected; menuOrder does not affect execution", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-search-order-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "search", "settings.json");
  save(path, {
    search: ["deepseek", "brave", "perplexity"],
    menuOrder: { search: ["perplexity", "keenable-api", "exa-lite", "brave", "parallel", "deepseek"] },
    width: 2,
    maxChars: 900,
  });
  const loaded = load(path);
  const started = [];
  const gate = Promise.withResolvers();
  const pending = search({ query: "override" }, loaded, null, null, async (id) => {
    started.push(id);
    await gate.promise;
    return [hit(id)];
  });
  assert.deepEqual(started, ["deepseek", "brave"]);
  gate.resolve();
  const out = await pending;
  assert.match(out, /\[deepseek\]/);
  assert.match(out, /\[brave\]/);
  assert.doesNotMatch(out, /\[(?:perplexity|exa-lite|exa-mcp|keenable|keenable-api|parallel|parallel-mcp)\]/);
  assert.ok(out.length <= 900);
});

test("abort stops same-provider fallback inside a slot immediately", async () => {
  const controller = new AbortController();
  const calls = [];
  const config = { search: ["exa-lite", "exa-mcp"], width: 2, maxChars: 2000 };
  await assert.rejects(
    search({ query: "q" }, config, null, controller.signal, async (id) => {
      calls.push(id);
      controller.abort();
      throw Error("aborted");
    }),
    /abort/i,
  );
  assert.deepEqual(calls, ["exa-lite"]);
});

test("auto mode overlaps only adjacent anonymous sources and never expands keyed sources", async () => {
  const started = [];
  const gate = Promise.withResolvers();
  const config = { search: ["exa-mcp", "parallel-mcp", "openai", "keenable"], width: "auto", maxChars: 2000 };
  const pending = search({ query: "q", sources: 3 }, config, null, null, async (id) => {
    started.push(id);
    await gate.promise;
    return [hit(id)];
  });
  assert.deepEqual(started, ["exa-mcp", "parallel-mcp"]);
  gate.resolve();
  const out = await pending;
  assert.match(out, /\[exa-mcp\]/);
  assert.match(out, /\[parallel-mcp\]/);
  assert.doesNotMatch(out, /openai|keenable/);
});
