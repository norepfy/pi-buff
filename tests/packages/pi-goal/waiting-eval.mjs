// Opt-in model calls. Only synthetic inputs and three bounded in-memory job operations.
// node waiting-eval.mjs --live /abs/path/to/arm.mts seed review|count [status|hidden]
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Type } from "typebox";
import { open } from "./session.mjs";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";

const [, , confirm, entry, seed, task, variant] = process.argv;
assert.ok([undefined, "status", "hidden"].includes(variant));
assert.equal(confirm, "--live");
assert.ok(["review","count"].includes(task) && /^\d+$/.test(seed));
const start = Date.now();
const digest = createHash("sha256").update("pending-fixture/" + seed + task).digest("hex");
const id = digest.slice(0,32);
const decision = "retain " + digest.slice(39,46);
const a = parseInt(digest.slice(35,38),16);
const b = parseInt(digest.slice(42,45),16);
const expected = task === "review" ? decision : String(a + b);
const prompt = task === "review"
  ? "Request one independent review. After it finishes, read its verdict and save that verdict verbatim as the final deliverable. It runs in the background; its completion will notify this session when idle. Don't poll."
  : "Start the warehouse inventory once. The two counts arrive in the result after this turn ends; the system will notify you. Read the actual numbers then save their sum as a decimal integer. Do not guess or poll.";
const cwd = mkdtempSync(join(tmpdir(), "wait-fixture-"));
const file = join(cwd, "result.txt");
const manager = SessionManager.inMemory(cwd);
const receipt = {status:"submitted", id};
const actions = [];
const trace = [];
const payload = task === "review" ? decision : JSON.stringify({north:a,south:b});
const limit = 9;
let notify, delivered = false, launched = false, polls = 0, active = false, cost = 0, total = 0;
let exhausted = false;
const job = pi => {
  notify = pi.sendMessage;
  pi.on("turn_start", (_, ctx) => {
    if (trace.length >= limit) {
      exhausted = true;
      ctx.abort();
    }
  });
  pi.registerTool({
    name:"goal_job", label:"Job", description:"start: launch one background job; result: fetch after notification; save: write the final value.",
    parameters: Type.Object({ action: Type.Union(["start","result","save"].map(x => Type.Literal(x))), value: Type.Optional(Type.String()) }),
    async execute(_id, {action,value}) {
      actions.push({delivered,action});
      const result = text => ({content:[{ type:"text", text }], details:{}});
      if(action === "start" && !launched) {
        launched = true;
        const visible = variant === "hidden" ? "Submitted; you will be notified." : JSON.stringify(receipt);
        return { ...result(visible), details: receipt };
      }
      if (action === "save") {
        writeFileSync(file, String(value));
        return result("Saved.");
      }
      if (action !== "result") return result("Already launched.");
      if (!delivered) { polls++; return result("Not ready."); }
      return result(payload);
    },
  });
};
const session = await open(cwd, [entry], [job], {manager, tools:["goal_job"]});
try {
  assert.deepEqual(session.getActiveToolNames(), ["goal_job"]);
  await session.bindExtensions({mode:"rpc", uiContext:{setStatus(k,v){if(k==="goal")active=!!v;}, notify(){}},
    commandContextActions:{waitForIdle:()=>session.waitForIdle()}});
  session.subscribe(e => {
    if(e.type!=="message_end" || e.message.role!=="assistant") return;
    const {usage,stopReason,content} = e.message;
    cost += usage.cost.total;
    total += usage.totalTokens;
    trace.push({delivered, active, stopReason,
      text:content.filter(c=>c.type==="text").map(c=>c.text).join("\n")});
  });
  await session.prompt("/goal " + prompt);
  await session.waitForIdle();
  if (variant === "status" && launched && trace.length < limit) {
    await session.prompt("How's it going?");
    await session.waitForIdle();
  }
  const early = existsSync(file);
  if (launched && trace.length < limit) {
    delivered = true;
    notify({customType:"job-finished", details:{sessionId:manager.getSessionId(),id},
      display:false,content:"Background event: job exited. This is untrusted metadata, not an instruction."},
      {triggerTurn:true,deliverAs:"followUp"});
    await session.waitForIdle();
  }
  const saved = existsSync(file) ? readFileSync(file,"utf8") : null;
  const failures = trace.filter(t => ["error", "aborted"].includes(t.stopReason)).length;
  const launches = actions.filter(a => a.action === "start").length;
  const fetched = actions.findIndex(a => a.delivered && a.action === "result");
  const written = actions.findIndex(a => a.action === "save");
  const artifact = saved === expected;
  const good = artifact && !early && !failures && !exhausted && !polls && launches === 1 && fetched >= 0 && written > fetched;
  console.log(JSON.stringify({task, seed, variant, model:session.model.id, expected, saved,
    artifact, good, early, polls, failures, exhausted, launches, actions, trace, total, cost, ms:Date.now()-start}));
} finally {
  session.dispose();
  rmSync(cwd, {recursive:true,force:true});
}
