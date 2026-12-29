// Opt-in only. Read-only subscription inference lives outside the simulated Pi sessions.
import { fork } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

if (process.argv[2] !== "--sol") throw Error("Explicit --sol and PI_SDK_DIR required.");
const sdk = pathToFileURL(process.env.PI_SDK_DIR + "/dist/").href;
const { ModelRuntime } = await import(sdk + "core/model-runtime.js");
const { ReadOnlyAuthStorage } = await import(sdk + "core/auth-storage.js");
const runtime = await ModelRuntime.create({ credentials: new ReadOnlyAuthStorage(), modelsPath: null, refreshOnCreate: false });
const model = runtime.getModel("openai-codex", "gpt-6.2-sol");
if (model?.api !== "openai-codex-responses") throw Error("No exact subscription model");
const fetchApi = globalThis.fetch;
let calls = 0;
globalThis.fetch = (url, opts) => {
  if (String(url) !== "https://chatgpt.com/backend-api/codex/responses" || opts?.method !== "POST" || ++calls > 42)
    throw Error("Unexpected request");
  return fetchApi(url, { ...opts, redirect: "error" });
};
const home = mkdtempSync(join(tmpdir(), "sol-"));
const run = randomUUID();
const child = fork(new URL("decisions.mjs", import.meta.url), process.argv.slice(3), {
  execArgv: ["--import", "tsx"], env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, PI_TELEMETRY: "0" },
});
let failed = false;
child.on("message", async ({ key, context }) => {
  try {
    if (failed || !context.messages.flatMap(m=>m.toolsAdded??[]).every(t => ["peer", "lark_manage", "check_job"].includes(t.name))) throw Error();
    const msg = await runtime.completeSimple(model, context, { reasoning:"low", maxTokens:512,
      maxRetries:0, transport:"sse", signal:AbortSignal.timeout(45000), sessionId:run+key,
      onPayload(p) { if (p.model !== "gpt-6.2-sol" || p.service_tier || p.store !== false) throw Error(); } });
    const {stopReason,usage} = msg;
    if (!["toolUse","stop"].includes(stopReason)) throw Error();
    const content = msg.content.filter(c=>c.type==="toolCall" || c.type==="text");
    if (content.some(c=>c.type==="toolCall" && !context.messages.flatMap(m=>m.toolsAdded??[]).some(t=>t.name===c.name))) throw Error();
    console.log(JSON.stringify({key,calls,stopReason,usage:usage.totalTokens,
      actions:content.filter(c=>c.type==="toolCall").map(c=>[c.name,c.arguments])}));
    child.send({content,stopReason});
  } catch {
    failed = true;
    if (child.connected) child.send({failed:true});
  }
});
try {
  const [status] = await once(child, "exit");
  if (status !== 0 || failed) process.exitCode = 1;
} finally { rmSync(home, { recursive:true, force:true }); await runtime.dispose(); }
