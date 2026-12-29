// Recompute rows and compare exact rational costs (not rounded display numbers).
import {existsSync,readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {schedule} from "./schedule.mjs";
process.chdir(import.meta.dirname);
const arms=["baseline","diagnostic"];
const keys=["input","cacheRead","cacheWrite","output"];
const hash=[readFileSync("PLAN.sha256","utf8").trim().split("\n").at(-1).split(" ")[0],
            readFileSync("CLOSE.sha256","utf8").split(" ")[0]];
const labels=["original","anchor","prior","discovery","fresh"];
const list=[], absent=[],errors=[];
const sum=(xs,f)=>xs.reduce((a,x)=>a+f(x),0);
const value=u=>sum(keys,k=>Number.isSafeInteger(u[k])&&u[k]>=0 ? u[k]:0);
const expected=[];
for(const s of schedule){
  const rows=existsSync(s.file)?readFileSync(s.file,"utf8").trim().split("\n").filter(Boolean).map(JSON.parse):[];
  const phases=s.kind==="anchor"?["first","continuous"]:["task"];
  const order=s.order==="AB"?arms:arms.toReversed();
  for(const arm of order) for(const phase of phases) {
    const k={set:s.set,kind:s.kind,seed:s.seed,phase,arm};
    expected.push(k);
    const pos=rows.findIndex(r=>r.arm===arm&&r.phase===phase);
    if(pos<0) { absent.push(k); continue; }
    assert.equal(pos,0);
    const r=rows.shift();
    assert.equal(r.seed,s.seed);assert.equal(r.kind,s.kind);assert.equal(r.order,s.order);
    assert.equal(r.pageHash,hash[arms.indexOf(arm)]);
    assert.equal(r.git,"d872fabe107f720b44a9363c21f9c64806fda818");
    assert.equal(r.provider,"openai-codex");assert.equal(r.model,"gpt-6.2-sol");
    assert.equal(r.thinking,"low"); assert.equal(r.piVersion,"1.12.0");
    assert.equal(r.chrome,"Chrome/159.0.8154.107");
    if(s.kind==="anchor") assert.equal(r.anonymous401,true);
    assert.deepEqual(r.budget,phase==="continuous"?{seconds:105,maxRounds:22,softTokens:125000}:{seconds:70,maxRounds:14,softTokens:42000});
    const billable=r.usage.filter(u=>keys.every(k=>Number.isSafeInteger(u[k])&&u[k]>=0)&&value(u)>0);
    const full=r.complete && billable.length===r.usage.length && r.rounds===r.inferenceRequests && r.rounds===r.usage.length;
    if (r.success) assert.ok(!r.failure && !r.safetyRefusals && Object.values(r.checks).every(Boolean) && r.complete);
    list.push({...r,set:s.set,full,billed:billable.length,tokens:sum(r.usage,value),calls:r.calls??[]});
  }
  for(const r of rows) {assert.ok(r.error);errors.push([s.file,r.arm,r.error]);}
}
const flags=(r,f)=>r.calls.filter(c=>c.flags?.includes(f)).length;
const failed=r=>Object.entries(r.checks).filter(([,ok])=>!ok).map(([k])=>k);
const mean=(v,n,complete=true)=>complete&&n?(v/n).toFixed(3):"—";
function stats(rows) {
  const n=rows.filter(r=>r.success).length, t=sum(rows,r=>r.tokens), q=sum(rows,r=>r.inferenceRequests),
    full=rows.length>0 && rows.every(r=>r.full);
  return {n,t,q,full,text:[n+"/"+rows.length,(full?"":"≥")+t,mean(t,n,full),q,mean(q,n)].join(" · ")};
}
console.log("# Model trials: A baseline, B close-only diagnostic (adoption vetoed)\n");
console.log("Received "+list.length+"/"+expected.length+" phase rows; harness errors: "+errors.length+". No replacement samples. No inference from fixed actions.\n");
console.log("Pass / attempted · observed tokens · tokens/success · request hooks · hooks/success. Incomplete usage: lower bound only. Undefined means shown as —.\n");
console.log("|Set / subset|A|B|Cost and success gate only|\n|---|---|---|---|");
function compare(name,filter){
  const rows=list.filter(filter);
  const [a,b]=arms.map(arm=>stats(rows.filter(r=>r.arm===arm)));
  const bad=[];
  if (rows.length!==expected.filter(filter).length || !a.full || !b.full || !a.n || !b.n) bad.push("unresolved");
  if(rows.length===expected.filter(filter).length) {
    if(b.n<a.n)bad.push("success ↓");
    if(a.full && b.full && a.n && b.n){
      const dt=b.t*a.n-a.t*b.n,dq=b.q*a.n-a.q*b.n;
      if(dt>0)bad.push("tokens ↑");
      if(dq>0)bad.push("requests ↑");
      if(!dt&&!dq)bad.push("no decrease");
    }
  }
  console.log("|"+[name,a.text,b.text,bad.join(", ")||"passes numerically"].join("|")+"|");
}
for(const set of labels){
  compare(set,r=>r.set===set);
  const rows=expected.filter(s=>s.set===set);
  for(const kind of new Set(rows.map(s=>s.kind))) if(["fresh","original"].includes(set)) compare("↳ "+kind,r=>r.set===set&&r.kind===kind);
  for(const seed of new Set(rows.map(s=>s.seed))) if(["fresh","original","anchor"].includes(set)) compare("↳ "+seed,r=>r.set===set&&r.seed===seed);
  for(const {kind,seed,phase} of rows.filter(r=>r.arm===arms[0])) compare("↳ "+kind+" "+seed+" "+phase,
    r=>r.set===set&&r.kind===kind&&r.seed===seed&&r.phase===phase);
}
console.log("\n## All attempts by set\n\n|Set|Arm|Input / read / write / output|Assistant / valid usage / hooks|Incomplete phases|Pi retries|s|GET / POST / other / favicon|Tool errors / browse non-ok|Local refusals / STOP|Lost view / closure / changed leaf|Draft previews|\n|---|---|---|---|---|---|---|---|---|---|---|---|");
for(const set of labels)for(const arm of arms){
  const rows=list.filter(r=>r.set===set&&r.arm===arm); if(!rows.length)continue;
  const total=f=>sum(rows,f);
  const calls=rows.flatMap(r=>r.calls);
  console.log("|"+[set,arm,keys.map(k=>total(r=>sum(r.usage,u=>u[k]??0))).join("/"),
    ["rounds","billed","inferenceRequests"].map(k=>total(r=>r[k])).join("/"),rows.filter(r=>!r.full).length,
    total(r=>r.autoRetries),total(r=>r.modelMs)/1000,["get","post","other","favicon"].map(k=>total(r=>r.requests?.[k]??0)).join("/"),
    total(r=>r.toolErrors)+" / "+calls.filter(c=>c.status!=="ok").length,
    total(r=>r.safetyRefusals??0)+" / "+calls.filter(c=>c.status==="restriction").length,
    ["lostView","modalClosed","changedLeaf"].map(k=>total(r=>flags(r,k))).join("/"),calls.filter(c=>c.draftPreview).length].join("|")+"|");
}
console.log("\n## Trial ledger\n\n|Sample|Arm|Outcome / failed truth checks|Known tokens|Hooks|s|GET/POST|Non-ok actions and lost views (including recovered)|\n|---|---|---|---|---|---|---|---|");
for(const r of list){
  const issues=r.calls.filter(c=>c.status!=="ok"||c.flags?.includes("lostView")).map(c=>c.op+":"+(c.flags?.includes("lostView")?"lost-view":c.status));
  console.log("|"+[[r.kind,r.seed,r.phase].join(" "),r.arm,r.success?"pass":[r.failure,...failed(r)].filter(Boolean).join(", ")||"fail",
    (r.full?"":"≥")+r.tokens,r.inferenceRequests,r.modelMs/1000,[r.requests?.get,r.requests?.post].join("/"),issues.join(", ")||"—"].join("|")+"|");
}
console.log("\nAccounting only, not a comparison: "+(list.every(r=>r.full)&&!errors.length?"":"≥")+sum(list,r=>r.tokens)+" known tokens, "+sum(list,r=>r.inferenceRequests)+" hooks, "+sum(list,r=>r.rounds)+" assistant records, "+sum(list,r=>r.autoRetries)+" automatic retries.\n");
if(errors.length)console.log("Harness failures: "+JSON.stringify(errors)+"\n");
if(absent.length)console.log("Missing rows (not counted as attempted): "+absent.map(r=>[r.kind,r.seed,r.phase,r.arm].join("/")).join(", "));
