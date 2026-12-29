import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const args=process.argv.slice(2);
assert.ok(args.length>0,"Pass the JSONL files to recalculate, once each");
assert.equal(new Set(args).size,args.length);
const rows=args.flatMap(file=>readFileSync(file,"utf8").trim().split("\n").filter(Boolean).map(JSON.parse));
const fields=["input","cacheRead","cacheWrite","output"];
const requestFields=["get","post","other","favicon"];
const add=(xs,fn)=>xs.reduce((a,b)=>a+fn(b),0);
const rule=(r,key)=>add(r.usage,c=>Number.isSafeInteger(c[key]) && c[key]>=0 ? c[key] : 0);
const token=r=>add(fields,key=>rule(r,key));
const ms=n=>(n/1000).toFixed(3);
const avg=(t,n)=>n?(t/n).toFixed(2):"—";
const scores=rows.filter(r=>r.phase);
const errors=rows.filter(r=>r.error);
for (const r of scores) {
  assert.equal(r.usage.length,r.rounds,r.kind+" rounds");
  assert.equal(r.provider,"openai-codex");
  assert.equal(r.model,"gpt-6.2-sol");
  if (r.complete) for (const c of r.usage) {
    assert.ok(fields.every(k=>Number.isSafeInteger(c[k])&&c[k]>=0));
    assert.ok(add(fields,k=>c[k])>0);
  }
  if (r.success) assert.ok(Object.values(r.checks).every(Boolean)&&!r.failure);
}
const unique = scores.map(r=>[r.stage,r.kind,r.seed,r.arm,r.phase].join("/"));
assert.equal(unique.length,new Set(unique).size,"duplicate samples");
for (const r of scores.filter(r=>["pair","anchor"].includes(r.stage))) {
  const peer=scores.find(s=>s.stage===r.stage && s.kind===r.kind && s.seed===r.seed && s.phase===r.phase && s.arm!==r.arm);
  if (!peer) { console.warn("Unpaired:",r.stage,r.kind,r.seed,r.phase,r.arm); continue; }
  for (const k of ["model","provider","version","git","piVersion","chrome","budget","order","thinking"])
    assert.deepEqual(r[k],peer[k],k);
}
function summarize(name, list) {
  if (!list.length) return;
  const ok=list.filter(r=>r.success).length;
  const complete=list.every(r=>r.complete);
  const costs=Object.fromEntries(fields.map(k=>[k,add(list,r=>rule(r,k))]));
  const requests=Object.fromEntries(requestFields.map(k=>[k,add(list,r=>r.requests[k])]));
  const tokens=add(list,token);
  const rounds=add(list,r=>r.rounds);
  const model=add(list,r=>r.inferenceRequests);
  const wall=add(list,r=>r.modelMs);
  const mark=complete?"":"≥";
  console.log(`| ${name} | ${ok}/${list.length} | ${mark}${tokens} | ${costs.input} / ${costs.cacheRead} / ${costs.cacheWrite} / ${costs.output} | ${complete ? avg(tokens,ok) : "—"} | ${rounds} / ${model} | ${complete ? avg(rounds,ok) : "—"} | ${requestFields.map(k=>requests[k]).join(" / ")} | ${ms(wall)} | ${add(list,r=>r.autoRetries)} |`);
}
console.log("| Group | Passed | Usage tokens | Input / cache read / cache write / output | Tokens/success | Model rounds / request hooks | Rounds/success | Fixture GET / POST / other / favicon | Task seconds | Pi retries |");
console.log("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const [stage,subset] of Object.entries(Object.groupBy(scores,r=>r.stage))) {
  for (const [arm,list] of Object.entries(Object.groupBy(subset,r=>r.arm))) {
    summarize(stage+" "+arm,list);
    for (const [kind,group] of Object.entries(Object.groupBy(list,r=>r.kind))) {
      if (stage==="pair") summarize("↳ "+kind+" "+arm,group);
    }
  }
}
summarize("All inference attempts (not a comparison)",scores);
console.log("\n| Stage/task/seed | Arm | Outcome | Tokens | Models | Fixture requests | Task seconds | Operation failures (including recovered) |");
console.log("|---|---|---|---:|---:|---:|---:|---|");
for (const r of scores) {
  const failed=Object.entries(r.checks).filter(([,v])=>!v).map(([k])=>k);
  const outcome=r.success?"pass":[r.failure,...failed].filter(Boolean).join(", ")||"rubric failed";
  const issues=r.calls.filter(c=>c.status!=="ok"||c.flags?.includes("lostView")).map(c=>c.op+":"+
    (c.flags?.includes("lostView")?"lost-readback":c.status));
  console.log(`| ${[r.stage,r.kind,r.seed,r.phase].join("/")} | ${r.arm} | ${outcome} | ${r.complete?"":"≥"}${token(r)} | ${r.rounds} | ${add(requestFields,k=>r.requests[k])} | ${ms(r.modelMs)} | ${issues.join(", ")||"—"} |`);
}
for (const r of errors) console.warn("Harness failure:",r.stage,r.kind,r.seed,r.arm,r.error);
