// Recompute from aggregate-free, sanitized observations plus answer/evidence review.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

const here=process.argv[3] ? resolve(process.argv[3]) : import.meta.dirname;
const logs=["discover","discover-extra","corrected","diagnose","heldout","search-control","verify-control","cache-explore"];
const fields=["input","cacheRead","cacheWrite","output"];
const load = (path, optional=false) => {
  try { return readFileSync(path,"utf8").trim().split("\n").filter(Boolean).map(l=>JSON.parse(l)); }
  catch (e) {if (optional&&e.code==="ENOENT") return []; throw e;}
};
const rows=logs.flatMap(n=>load(join(here,n+".jsonl"),true));
function key(r) {
  return createHash("sha256").update([r.phase,r.arm,r.id,r.round].join(":")).digest("hex").slice(0,10);
}
if (process.argv[2]==="review") {
  // Not a claim of double blindness; drop explicit arms, ordering, and cost indicators.
  for (const r of rows.filter(r=>r.id).sort((a,b)=>key(a).localeCompare(key(b)))) {
    console.log(JSON.stringify({key:key(r),id:r.id,
      complete:!r.failure,answers:r.answers,observed:r.calls.map(c=>c.evidence)}));
  }
  process.exit(0);
}
const review = new Map(load(join(here,"review.jsonl")).map(j=>[j.key,j]));
const sum=(xs,f)=>xs.reduce((a,x)=>a+f(x),0);
const per=(a,b,d=2)=>b?(a/b).toFixed(d):"—";
function stats(items) {
  const attempts=items.flatMap(r=>r.attempts);
  const calls=items.flatMap(r=>r.calls);
  const pass=items.filter(r=>review.get(key(r)).pass).length;
  const usage=Object.fromEntries(fields.map(f=>[f,sum(attempts,a=>a.usage?.[f]??0)]));
  const total=sum(fields,k=>usage[k]);
  const unknown=attempts.filter(a=>!a.usage).length;
  const wrongTotals=attempts.filter(a=>a.usage&&a.usageTotalReported!==null&&sum(fields,k=>a.usage[k])!==a.usageTotalReported);
  if (wrongTotals.length) throw Error("Provider total differs from sum of four usage fields.");
  return {n:items.length,pass,rate:per(100*pass,items.length,1),...usage,total,perSuccess:per(total,pass,0),
    codexAttempts:attempts.length,codexRequests:sum(items,r=>r.codexRequests),unknown,
    providerErrors:attempts.filter(a=>a.reason==="error"||a.reason==="aborted").length,
    tools:calls.length, toolErrors:calls.filter(c=>c.error).length,
    noMatch:calls.filter(c=>c.evidence.noMatch).length,
    sectionFallback:calls.filter(c=>c.evidence.sectionFallback).length,
    external:sum(calls,c=>c.requests.length),replay:sum(calls,c=>c.replay.length),
    ms:sum(items,r=>r.ms),secPerTask:per(sum(items,r=>r.ms),items.length*1000),
    firstSearchAttempted:items.filter(r=>r.calls.some(c=>c.name==="search")).length,
    firstSearchHit:items.filter(r=>review.get(key(r)).firstSearch===true).length};
}
function report(label,items) {console.log(JSON.stringify({group:label,...stats(items)}));}
const complete = rows.filter(r=>r.id);
for (const r of complete) {
  const j=review.get(key(r));
  if (!j || typeof j.pass!=="boolean" || (r.failure&&j.pass)) throw Error("Missing or inconsistent review: "+key(r));
}
for (const phase of logs) {
  for (const arm of ["current","prototype","section-prototype"]) {
    const items=complete.filter(r=>r.phase===phase&&r.arm===arm);
    if(items.length) report(phase+"/"+arm,items);
  }
}
const held=complete.filter(r=>r.phase==="heldout");
for (const task of [...new Set(held.map(r=>r.id))]) {
  for (const arm of ["current","prototype"]) {
    report(task+"/"+arm,held.filter(r=>r.id===task&&r.arm===arm));
  }
}
for (const r of complete.filter(r=>!review.get(key(r)).pass)) {
  console.log(JSON.stringify({failed:key(r),phase:r.phase,arm:r.arm,id:r.id,round:r.round,failure:r.failure,note:review.get(key(r)).note}));
}
for (const r of held.filter(r=>r.id==="temp")) {
  const byStage=count=>[1,2].map(s=>count(r.calls.filter(c=>c.stage===s)));
  console.log(JSON.stringify({cache:r.arm,round:r.round,attempts:[1,2].map(s=>r.attempts.filter(a=>a.stage===s).length),
    reads:byStage(xs=>xs.filter(x=>x.name==="read_page").length),external:byStage(xs=>sum(xs,c=>c.requests.length)),
    stageTokens:[1,2].map(s=>sum(r.attempts.filter(a=>a.stage===s),a=>sum(fields,k=>a.usage?.[k]??0)))}));
}
for (const arm of ["current","prototype"]) {
  report("new tasks only/"+arm,held.filter(r=>["postgres","cache-rfc","board","observatory"].includes(r.id)&&r.arm===arm));
  report("all paired samples/"+arm,complete.filter(r=>["heldout","search-control","verify-control"].includes(r.phase)&&r.arm===arm));
}
const cache=complete.filter(r=>r.phase==="cache-explore");
for (const task of [...new Set(cache.map(r=>r.id))]) {
  for (const arm of ["current","section-prototype"]) report("cache-explore/"+task+"/"+arm,cache.filter(r=>r.id===task&&r.arm===arm));
}
for (const r of cache) {
  const stage = [1,2].map(stage => {
    const calls=r.calls.filter(c=>c.stage===stage);
    const attempts=r.attempts.filter(a=>a.stage===stage);
    return {roundTrips:attempts.length, reads:calls.length, external:sum(calls,c=>c.requests.length),
      fallback:calls.filter(c=>c.evidence.sectionFallback).length, tokens:sum(attempts,a=>sum(fields,k=>a.usage?.[k]??0))};
  });
  console.log(JSON.stringify({cacheExplore:r.id,arm:r.arm,round:r.round,stage}));
}
report("first experiment cost ledger",complete.filter(r=>r.phase!=="cache-explore"));
report("all model trials (cost ledger, not a comparison)",complete);
