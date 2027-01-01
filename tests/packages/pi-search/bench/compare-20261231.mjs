// Reproducible like-for-like public & synthetic benchmark for pi-search vs
// pi-web-search-lite and pi-web-access. Zero API keys, zero private data, zero mocks
// in the live section. Synthetic fault injection is isolated and explicitly labeled.
//
// Usage:
//   node tests/packages/pi-search/bench/compare-20261231.mjs <lite-dir> <access-dir>

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import dc from "node:diagnostics_channel";
import { search, searchCache } from "../../../../packages/pi-search/src/search.mjs";
import { readPage, pageCache } from "../../../../packages/pi-search/src/page.mjs";

const [liteDir, accessDir] = process.argv.slice(2).map((p) => (p ? resolve(p) : ""));
const estTokens = (text) => Math.ceil((text?.length ?? 0) / 4);

const pkgVersion = (dir, fallback = "missing") => {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
  } catch {
    return fallback;
  }
};

const versions = {
  node: process.version,
  piSearch: pkgVersion(resolve("packages/pi-search")),
  piWebSearchLite: liteDir ? pkgVersion(liteDir) : "missing",
  piWebAccess: accessDir ? pkgVersion(accessDir) : "missing",
};

// Public verifiable search queries (authoritative domain + version/fact marker)
const searchCases = [
  {
    id: "py-taskgroup",
    query: "Python asyncio.TaskGroup official documentation version added",
    expect: [/docs\.python\.org/i, /3\.11/],
  },
  {
    id: "node-abortsignal-any",
    query: "Node.js AbortSignal.any official documentation version added",
    expect: [/nodejs\.org/i, /18\.17|20\.3/],
  },
  {
    id: "rust-let-else",
    query: "Rust official blog let-else stabilized version",
    expect: [/blog\.rust-lang\.org/i, /1\.65/],
  },
  {
    id: "node-fs-cp",
    query: "Node.js fsPromises.cp version added experimental",
    expect: [/nodejs\.org/i, /16\.7|22\.3/],
  },
  {
    id: "py-itertools-batched",
    query: "Python itertools.batched version added strict",
    expect: [/docs\.python\.org/i, /3\.12/],
  },
  {
    id: "mdn-url-canparse",
    query: "MDN URL.canParse static method return value",
    expect: [/developer\.mozilla\.org/i, /boolean|true|false/i],
  },
];

// Public verifiable fetch URLs (direct HTML documentation, no login, no GitHub)
const fetchCases = [
  {
    id: "py-itertools",
    url: "https://docs.python.org/3/library/itertools.html",
    match: ["batched", "strict"],
    expect: [/3\.12/, /3\.13/, /ValueError/],
  },
  {
    id: "py-pathlib-walk",
    url: "https://docs.python.org/3/library/pathlib.html#pathlib.Path.walk",
    match: ["walk", "follow_symlinks"],
    expect: [/3\.12/, /false/i, /dirpath/i],
  },
  {
    id: "mdn-abortsignal-timeout",
    url: "https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/timeout_static",
    match: ["TimeoutError", "AbortError"],
    expect: [/TimeoutError/, /AbortError/],
  },
  {
    id: "mdn-url-canparse",
    url: "https://developer.mozilla.org/en-US/docs/Web/API/URL/canParse_static",
    match: ["canParse"],
    expect: [/boolean/i, /false/i],
  },
];

const realFetch = globalThis.fetch;
async function measureHttp(fn) {
  const events = [];
  const seen = new Set();
  const onUndici = ({ request }) => {
    const key = request;
    if (seen.has(key)) return;
    seen.add(key);
    let host = "unknown";
    try { host = new URL(request.origin).hostname; } catch {}
    events.push({ via: "undici", host, ok: true });
  };
  const onNodeHttp = ({ request }) => {
    let host = request?.getHeader?.("host") ?? request?.host ?? "unknown";
    events.push({ via: "http", host: String(host), ok: true });
  };
  dc.subscribe("undici:request:create", onUndici);
  dc.subscribe("http.client.request.start", onNodeHttp);
  globalThis.fetch = async (input, init) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let host = "unknown";
    try { host = new URL(urlStr).hostname; } catch {}
    const t0 = performance.now();
    try {
      const res = await realFetch(input, init);
      events.push({ via: "fetch", host, status: res.status, ok: res.ok, ms: Math.round(performance.now() - t0) });
      return res;
    } catch (err) {
      events.push({ via: "fetch", host, error: err?.name || "Error", ok: false, ms: Math.round(performance.now() - t0) });
      throw err;
    }
  };
  const start = performance.now();
  try {
    const value = await fn();
    const elapsedMs = Math.round(performance.now() - start);
    return { ok: true, value, elapsedMs, events };
  } catch (err) {
    const elapsedMs = Math.round(performance.now() - start);
    return { ok: false, error: String(err?.message ?? err), elapsedMs, events };
  } finally {
    globalThis.fetch = realFetch;
    dc.unsubscribe("undici:request:create", onUndici);
    dc.unsubscribe("http.client.request.start", onNodeHttp);
  }
}

function summarizeEvents(events) {
  // Prefer fetch+http counts; fall back to undici only if neither saw traffic for the host.
  const fetchEvents = events.filter((e) => e.via === "fetch");
  const httpEvents = events.filter((e) => e.via === "http");
  const undiciEvents = events.filter((e) => e.via === "undici");
  const total = fetchEvents.length + httpEvents.length;
  const requests = total > 0 ? total : undiciEvents.length;
  const httpFailures = fetchEvents.filter((e) => !e.ok).length;
  return { requests, httpFailures };
}

function scoreCase(text, expect) {
  if (!text) return { pass: false, hits: 0, total: expect.length };
  // An echoed missing term is not evidence from the page.
  const evidence = text.replace(/^\[http\] [^\n]*\n/, "").replace(/^No match in extracted text for:.*$/gm, "");
  const hits = expect.filter((re) => re.test(evidence)).length;
  return { pass: hits === expect.length, hits, total: expect.length };
}

function aggregate(rows) {
  const n = rows.length;
  const passed = rows.filter((r) => r.pass).length;
  const errors = rows.filter((r) => !r.ok).length;
  const requests = rows.reduce((s, r) => s + r.requests, 0);
  const httpFailures = rows.reduce((s, r) => s + r.httpFailures, 0);
  const retries = rows.reduce((s, r) => s + (r.retries ?? 0), 0);
  const elapsedMs = rows.reduce((s, r) => s + r.elapsedMs, 0);
  const chars = rows.reduce((s, r) => s + r.chars, 0);
  const tokens = rows.reduce((s, r) => s + r.tokens, 0);
  return { n, passed, errors, requests, httpFailures, retries, elapsedMs, avgMs: Math.round(elapsedMs / Math.max(1, n)), chars, tokens };
}

// 1. Live pi-search (default anonymous auto + parallel width=2)
const piSearchAutoRows = [];
const piSearchParallelRows = [];
for (const c of searchCases) {
  const rAuto = await measureHttp(() =>
    search(
      { query: c.query, limit: 3 },
      { search: ["exa-mcp", "parallel-mcp", "keenable"], read: ["http"], width: "auto", maxChars: 6000 },
      { queries: searchCache() },
    ),
  );
  const textA = rAuto.ok ? rAuto.value : "";
  const scA = scoreCase(textA, c.expect);
  const evA = summarizeEvents(rAuto.events);
  piSearchAutoRows.push({ id: c.id, ok: rAuto.ok, ...scA, ...evA, retries: Math.max(0, evA.requests - 1), elapsedMs: rAuto.elapsedMs, chars: textA.length, tokens: estTokens(textA) });

  const rPar = await measureHttp(() =>
    search(
      { query: c.query, limit: 3, sources: 2 },
      { search: ["exa-mcp", "parallel-mcp", "keenable"], read: ["http"], width: "auto", maxChars: 6000 },
      { queries: searchCache() },
    ),
  );
  const textP = rPar.ok ? rPar.value : "";
  const scP = scoreCase(textP, c.expect);
  const evP = summarizeEvents(rPar.events);
  piSearchParallelRows.push({ id: c.id, ok: rPar.ok, ...scP, ...evP, retries: Math.max(0, evP.requests - 2), elapsedMs: rPar.elapsedMs, chars: textP.length, tokens: estTokens(textP) });
}

// 2. Live pi-search read_page (direct HTTP + match)
const piSearchFetchRows = [];
for (const c of fetchCases) {
  const r = await measureHttp(() =>
    readPage(
      { url: c.url, match: c.match },
      { search: [], read: ["http"], maxChars: 6000 },
      null,
      pageCache(),
    ),
  );
  const text = r.ok ? r.value : "";
  const sc = scoreCase(text, c.expect);
  const ev = summarizeEvents(r.events);
  piSearchFetchRows.push({ id: c.id, ok: r.ok, ...sc, ...ev, retries: Math.max(0, ev.requests - 1), elapsedMs: r.elapsedMs, chars: text.length, tokens: estTokens(text) });
}

// 3. pi-web-search-lite (0.17.1) direct module check (keyless)
let liteSearchRows = [];
let liteFetchRows = [];
let liteToolSurface = null;
if (liteDir) {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const emptyDir = mkdtempSync(join(tmpdir(), "pi-search-bench-lite-"));
  const { loadConfig } = await import(pathToFileURL(join(liteDir, "src/config/index.ts")).href);
  const { createSearchTool } = await import(pathToFileURL(join(liteDir, "src/tools/search.ts")).href);
  const { createFetchTool } = await import(pathToFileURL(join(liteDir, "src/tools/fetch.ts")).href);
  const cfg = loadConfig({ agentDir: emptyDir, env: {} });
  const sTool = createSearchTool(cfg);
  const fTool = createFetchTool(cfg);
  rmSync(emptyDir, { recursive: true, force: true });
  const totalChars =
    sTool.name.length + sTool.description.length + JSON.stringify(sTool.parameters).length +
    fTool.name.length + fTool.description.length + JSON.stringify(fTool.parameters).length;
  liteToolSurface = { toolCount: 2, totalSchemaChars: totalChars, estTokens: estTokens("x".repeat(totalChars)) };

  const fakeCtx = { sessionManager: { getSessionId: () => "bench-session", getSessionFile: () => undefined } };
  for (const c of searchCases) {
    const r = await measureHttp(() => sTool.execute("bench", { query: c.query, max_results: 3 }, undefined, undefined, fakeCtx));
    const text = r.ok ? (r.value?.content?.map((x) => x.text ?? "").join("\n") ?? "") : r.error;
    const isErr = !r.ok || r.value?.isError === true;
    const sc = isErr ? { pass: false, hits: 0, total: c.expect.length } : scoreCase(text, c.expect);
    const ev = summarizeEvents(r.events);
    liteSearchRows.push({ id: c.id, ok: !isErr, error: isErr ? text.slice(0, 120) : undefined, ...sc, ...ev, retries: 0, elapsedMs: r.elapsedMs, chars: text.length, tokens: estTokens(text) });
  }
  for (const c of fetchCases) {
    const r = await measureHttp(() => fTool.execute("bench", { url: c.url, match: c.match }, undefined, undefined, fakeCtx));
    const text = r.ok ? (r.value?.content?.map((x) => x.text ?? "").join("\n") ?? "") : r.error;
    const isErr = !r.ok || r.value?.isError === true;
    const sc = isErr ? { pass: false, hits: 0, total: c.expect.length } : scoreCase(text, c.expect);
    const ev = summarizeEvents(r.events);
    liteFetchRows.push({ id: c.id, ok: !isErr, error: isErr ? text.slice(0, 120) : undefined, ...sc, ...ev, retries: Math.max(0, ev.requests - 1), elapsedMs: r.elapsedMs, chars: text.length, tokens: estTokens(text) });
  }
}

// 4. pi-web-access (0.49.0) direct extension handler (anonymous keyless only)
let accessSearchRows = [];
let accessFetchRows = [];
let accessToolSurface = null;
if (accessDir) {
  const tools = new Map();
  const pi = {
    on() {},
    registerCommand() {},
    registerShortcut() {},
    registerTool(t) { tools.set(t.name, t); },
    getActiveTools() { return [...tools.keys()]; },
    setActiveTools() {},
    registerMessageRenderer() {},
    appendEntry() {},
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  };
  const mod = await import(pathToFileURL(join(accessDir, "dist/index.js")).href);
  (mod.default ?? mod)(pi);
  const allTools = [...tools.values()];
  const totalChars = allTools.reduce((n, t) => n + t.name.length + (t.description ?? "").length + JSON.stringify(t.parameters ?? {}).length, 0);
  accessToolSurface = { toolCount: allTools.length, tools: allTools.map((t) => t.name), totalSchemaChars: totalChars, estTokens: estTokens("x".repeat(totalChars)) };

  const sTool = tools.get("web_search");
  const fTool = tools.get("fetch_content");
  if (sTool) {
    for (const c of searchCases) {
      const r = await measureHttp(() => sTool.execute("bench", { query: c.query, numResults: 3, provider: "exa" }, undefined, undefined, {}));
      const text = r.ok ? (r.value?.content?.map((x) => x.text ?? "").join("\n") ?? "") : r.error;
      const isErr = !r.ok || r.value?.isError === true;
      const sc = isErr ? { pass: false, hits: 0, total: c.expect.length } : scoreCase(text, c.expect);
      const ev = summarizeEvents(r.events);
      accessSearchRows.push({ id: c.id, ok: !isErr, error: isErr ? text.slice(0, 120) : undefined, ...sc, ...ev, retries: Math.max(0, ev.requests - 1), elapsedMs: r.elapsedMs, chars: text.length, tokens: estTokens(text) });
    }
  }
  if (fTool) {
    for (const c of fetchCases) {
      const r = await measureHttp(() => fTool.execute("bench", { url: c.url }, undefined, undefined, {}));
      const text = r.ok ? (r.value?.content?.map((x) => x.text ?? "").join("\n") ?? "") : r.error;
      const isErr = !r.ok || r.value?.isError === true;
      const sc = isErr ? { pass: false, hits: 0, total: c.expect.length } : scoreCase(text, c.expect);
      const ev = summarizeEvents(r.events);
      accessFetchRows.push({ id: c.id, ok: !isErr, error: isErr ? text.slice(0, 120) : undefined, ...sc, ...ev, retries: Math.max(0, ev.requests - 1), elapsedMs: r.elapsedMs, chars: text.length, tokens: estTokens(text) });
    }
  }
}

// 5. SYNTHETIC fault-injection benchmark for pi-search provider-diverse parallel selection & fallback
const synthetic = [];
async function runSynth(name, config, impl) {
  const calls = [];
  const t0 = performance.now();
  const out = await search({ query: "synthetic topic", limit: 3 }, config, null, null, async (id) => {
    calls.push(id);
    return impl(id, calls);
  });
  const elapsedMs = Math.round(performance.now() - t0);
  const providers = [...new Set([...out.matchAll(/\[([a-z0-9-]+)\]/g)].map((m) => m[1]))];
  synthetic.push({ name, calls, requests: calls.length, distinctEntriesReturned: providers, elapsedMs, chars: out.length });
}
await runSynth("healthy parallel w=2 (exa-lite, exa-mcp, parallel, keenable)", { search: ["exa-lite", "exa-mcp", "parallel", "keenable"], width: 2, maxChars: 2000 }, async (id) => [{ url: `https://example.org/${id}`, title: id, snippet: "ok" }]);
await runSynth("primary exa-lite 503 -> same-provider exa-mcp backup w=2", { search: ["exa-lite", "exa-mcp", "parallel", "keenable"], width: 2, maxChars: 2000 }, async (id) => {
  if (id === "exa-lite") throw Error("HTTP 503");
  return [{ url: `https://example.org/${id}`, title: id, snippet: "ok" }];
});
await runSynth("wave 1 total failure -> advances to keenable w=2", { search: ["exa-lite", "exa-mcp", "parallel", "keenable"], width: 2, maxChars: 2000 }, async (id) => {
  if (id !== "keenable") throw Error("HTTP 503");
  return [{ url: `https://example.org/${id}`, title: id, snippet: "ok" }];
});
await runSynth("sequential w=1 preserves strict interleaved order", { search: ["exa-lite", "parallel", "exa-mcp"], width: 1, maxChars: 2000 }, async (id) => {
  if (id !== "exa-mcp") throw Error("HTTP 429");
  return [{ url: `https://example.org/${id}`, title: id, snippet: "ok" }];
});

// pi-search static tool surface
const piSearchTools = [];
const { default: registerPiSearch } = await import("../../../../packages/pi-search/index.ts");
registerPiSearch({ on() {}, registerCommand() {}, registerTool(t) { piSearchTools.push(t); } });
const piSearchSchemaChars = piSearchTools.reduce((n, t) => n + t.name.length + (t.description ?? "").length + JSON.stringify(t.parameters ?? {}).length, 0);
const piSearchToolSurface = { toolCount: piSearchTools.length, tools: piSearchTools.map((t) => t.name), totalSchemaChars: piSearchSchemaChars, estTokens: estTokens("x".repeat(piSearchSchemaChars)) };

console.log(JSON.stringify({
  generatedAt: new Date().toISOString(),
  versions,
  toolSurface: {
    piSearch: piSearchToolSurface,
    piWebSearchLite: liteToolSurface,
    piWebAccess: accessToolSurface,
  },
  liveSearch: {
    piSearchAuto: { summary: aggregate(piSearchAutoRows), cases: piSearchAutoRows },
    piSearchParallel2: { summary: aggregate(piSearchParallelRows), cases: piSearchParallelRows },
    piWebSearchLiteKeyless: liteDir ? { summary: aggregate(liteSearchRows), cases: liteSearchRows } : "missing",
    piWebAccessExaAnon: accessDir ? { summary: aggregate(accessSearchRows), cases: accessSearchRows } : "missing",
  },
  liveFetch: {
    piSearchReadPage: { summary: aggregate(piSearchFetchRows), cases: piSearchFetchRows },
    piWebSearchLiteFetch: liteDir ? { summary: aggregate(liteFetchRows), cases: liteFetchRows } : "missing",
    piWebAccessFetch: accessDir ? { summary: aggregate(accessFetchRows), cases: accessFetchRows } : "missing",
  },
  syntheticProviderOrder: synthetic,
}, null, 2));
