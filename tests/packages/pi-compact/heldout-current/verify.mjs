import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gold, score, totals } from "./score.mjs";
const load=name=>readFileSync(new URL(name,import.meta.url),"utf8").trim().split("\n").map(JSON.parse);
const samples=JSON.parse(readFileSync(new URL("./samples.json",import.meta.url),"utf8"));
const archives=Object.fromEntries([512,4096].map(k=>[k,load("./archive-audit-"+k+".jsonl")]));
const tracks=[
 ["./heldout-sol-20261229.jsonl",512,"--live"],
 ["./autonomous-sol-512.jsonl",512,"--autonomous"],
 ["./sensitivity-sol-4096.jsonl",4096,"--live"],
];
const all=[];
for (const [name,keep,mode] of tracks) {
 const log=load(name), [meta]=log;
 assert.equal(meta.type,"run");
 assert.equal(meta.mode,mode);
 assert.equal(meta.pi,"1.12.0");
 assert.equal(meta.provider+"/"+meta.model,"openai-codex/gpt-6.2-sol");
 assert.equal(meta.window,500000);
 const end=log.at(-1);
 assert.equal(end.type,"end");
 assert.equal(end.blocked,false);
 assert.equal(log.filter(r=>r.type==="run").length,1);
 const counted=log.filter(r=>r.type==="attempt"), arms=log.filter(r=>r.type==="arm");
 assert.equal(arms.length,8);
 assert.equal(new Set(arms.map(r=>r.id+"/"+r.arm)).size,8);
 assert.ok(counted.length<=meta.limits.maxCalls);
 all.push(...counted);
 assert.ok(totals(counted).total<=meta.limits.maxTotalTokens);
 assert.deepEqual(totals(counted),end.totals);
 for(const f of samples) {
  const pair=arms.filter(r=>r.id===f.id);
  assert.equal(pair.length,2);
  assert.equal(pair[0].cut.before,pair[1].cut.before);
  assert.equal(pair[0].cut.firstKept,pair[1].cut.firstKept);
  assert.equal(pair[0].cut.split,pair[1].cut.split);
  for(const r of pair) {
   assert.ok(!r.failure);
   assert.equal(r.cut.keepRecentTokens,keep);
   const a=archives[keep].find(x=>x.id===r.id&&x.arm===r.arm);
   assert.equal(a.firstKept,r.cut.firstKept);
   assert.equal(a.outOfScopeRejected,true);
   assert.ok(a.facts.every(x=>x.stored&&x.archived===(x.i<r.cut.firstKept)));
   assert.ok(gold[r.id].evidence.every(id=>a.facts.some(x=>x.id===id)));
   for(const stage of ["direct","final","autonomous"])
    if(r[stage])assert.deepEqual(r[stage].score,score(r.id,r[stage].answer));
   if(mode==="--autonomous") {
    assert.ok(r.autonomous&&!r.direct&&!r.final);
    assert.ok(r.attempts.every(x=>x.stage.startsWith("autonomous-")));
   } else {
    assert.ok(r.direct&&r.final&&!r.autonomous);
    if(r.direct.score.pass)assert.equal(r.attempts.length,1);
   }
   assert.ok(r.lookups.length<=meta.limits.maxLookupsPerArm);
   const seen=counted.filter(x=>x.id===r.id&&x.arm===r.arm).map(({id,arm,type,...entry})=>entry);
   assert.deepEqual(seen,r.attempts);
  }
 }
}
for(const x of all){
 assert.ok(x.usage);
 const {input,cacheRead,cacheWrite,output,total,sdkReportedTotal}=x.usage;
 assert.equal(total,input+cacheRead+cacheWrite+output);
 assert.equal(total,sdkReportedTotal);
}
console.log(JSON.stringify({tracks:tracks.length,pairedSources:samples.length,...totals(all)}));
