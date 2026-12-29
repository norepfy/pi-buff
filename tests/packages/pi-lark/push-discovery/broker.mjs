// Trusted, credential-opaque Pi inference side. No project imports.
import { createServer } from "node:net";
import { appendFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
const [pi, socketPath, ledger, cap = "48"] = process.argv.slice(2);
const { ModelRuntime } = await import(pi + "/dist/index.js");
const { ReadOnlyAuthStorage } = await import(pi + "/dist/core/auth-storage.js");
const cleanFetch = globalThis.fetch;
const endpoint = "https://chatgpt.com/backend-api/codex/responses";
let wire, bodyMetrics, denial;
const bytes = x => Buffer.byteLength(JSON.stringify(x ?? null));
const hash = x => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const write = v => appendFileSync(ledger, JSON.stringify(v) + "\n");
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : (input.url ?? input.href);
  if (url !== endpoint || !wire || init?.method !== "POST") { denial="egress"; throw Error("Request denied by audit egress policy"); }
  if (!bodyMetrics || wire.length) { denial="missing-captured-payload"; throw Error("No checked payload"); }
  // No headers, payload, response text, response IDs, or credentials in the ledger.
  const hit = { ms: null, status: null };
  wire.push(hit);
  const start = performance.now();
  try {
    const res = await cleanFetch(input, { ...init, redirect: "error" });
    hit.status = res.status;
    return res;
  } finally { hit.ms = Math.round(performance.now() - start); }
};
function capture(body) {
  // Pi may compress the SSE body. Inspect only the pre-compression SDK payload.
  const declarations = [...(body.tools ?? []), ...(body.input ?? []).filter(x=>x.type==="additional_tools").flatMap(x=>x.tools??[])];
  if (body.model !== "gpt-6.2-sol" || body.service_tier || body.store !== false || body.max_output_tokens !== 256 ||
      declarations.length !== 1 || declarations[0].name !== "codemode") {
    denial="budget-or-tool-policy"; throw Error("Request exceeds audit policy");
  }
  const developer = (body.input ?? []).filter(x=>x.role==="developer" || x.role==="system");
  bodyMetrics = { developer: bytes(developer), developerSha: hash(developer),
    transcript: bytes(body.input), transcriptSha: hash(body.input), tools: bytes(declarations), toolsSha: hash(declarations),
    nativeToolNames: declarations.map(t => t.name), maxOutput: body.max_output_tokens ?? null };
}
const runtime = await ModelRuntime.create({
  credentials: new ReadOnlyAuthStorage(), modelsPath: null, refreshOnCreate: false,
});
const model = runtime.getModel("openai-codex", "gpt-6.2-sol");
if (!model || model.api !== "openai-codex-responses") throw Error("Exact Codex model unavailable");
let busy = false, calls = 0, total = 0, unavailable = false;
const server = createServer(s => {
  let input = "", replied = false;
  s.setEncoding("utf8");
  s.on("error", () => {});
  s.on("data", async chunk => {
    if (replied) return;
    input += chunk;
    if (input.length > 100000) return s.destroy();
    if (!input.includes("\n")) return;
    replied = true;
    let q;
    try { q = JSON.parse(input); } catch { return s.destroy(); }
    if (q.ping === true) return s.end(JSON.stringify({ ready: true, unavailable }) + "\n");
    if (busy || unavailable || calls >= Number(cap) || total >= 130000 ||
        !/^[a-z0-9:-]{1,80}$/.test(q.id) || !/^[a-z0-9:-]{1,80}$/.test(q.sessionId) ||
        q.context?.tools?.some(t => t.name !== "codemode"))
      return s.end(JSON.stringify({ rejected: true }) + "\n");
    calls++;
    busy = true; wire = []; bodyMetrics = null; denial = null;
    const start = performance.now();
    const aborter = new AbortController();
    const time = setTimeout(() => aborter.abort(), 35000);
    try {
      const msg = await runtime.completeSimple(model, q.context, {
        maxTokens: 256, reasoning: "low", transport: "sse",
        cacheRetention: "short", sessionId: q.sessionId, maxRetries: 0, onPayload: capture,
        signal: aborter.signal,
      });
      const known = !(["error", "aborted"].includes(msg.stopReason)) || msg.usage?.totalTokens > 0;
      const usage = known ? Object.fromEntries(["input","cacheRead","cacheWrite","output"].map(k => [k, msg.usage[k]])) : null;
      if (usage) {
        usage.sum = usage.input + usage.cacheRead + usage.cacheWrite + usage.output;
        usage.inputContext = usage.input + usage.cacheRead + usage.cacheWrite;
        usage.sdkTotal = msg.usage.totalTokens;
        total += usage.sum;
      }
      const error = known ? null : (wire.length ? (wire.at(-1)?.status === 429 ? "rate-limit" : aborter.signal.aborted ? "timeout" : "provider-error") : "blocked-before-request");
      const why = denial ?? (/credential store modify failed|read.only credential storage/i.test(msg.errorMessage ?? "") ? "oauth-refresh-would-write" :
        /provider is not configured|no api key|no credential/i.test(msg.errorMessage ?? "") ? "no-usable-authorization" :
        /credential store read failed|failed to read auth/i.test(msg.errorMessage ?? "") ? "auth-storage-unavailable" :
        /failed to extract accountId|auth derivation failed/i.test(msg.errorMessage ?? "") ? "subscription-identity-unavailable" :
        /JSON Parse|Unexpected token|JSON\.parse|not valid JSON/i.test(msg.errorMessage ?? "") ? "json-shape" :
        error ? "other" : null);
      if (error && (!wire.length || [401,403,429].includes(wire.at(-1)?.status))) unavailable = true;
      const row = { id:q.id, calls, ms:Math.round(performance.now() - start), stop:msg.stopReason,
        usage, wire, request:bodyMetrics, error, why };
      write(row);
      delete msg.errorMessage;
      delete msg.diagnostics;
      delete msg.responseId;
      s.end(JSON.stringify({ msg, row }) + "\n");
    } catch {
      write({ id:q.id, calls, ms:Math.round(performance.now() - start), usage:null, wire, error:"runtime-failure" });
      s.end(JSON.stringify({ rejected: true }) + "\n");
    } finally { clearTimeout(time); busy = false; wire = null; }
  });
});
server.listen(socketPath, () => console.log("READY"));
process.on("SIGTERM", async () => { server.close(); await runtime.dispose(); process.exit(0); });
