import {readFileSync} from "node:fs";
import {join} from "node:path";

const here=process.argv[2]??import.meta.dirname;
const jsonl=file=>readFileSync(join(here,file),"utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const key=r=>r.id+"/"+r.round+"/"+r.arm;
const usage=["input","cacheRead","cacheWrite","output"];
const sum=(xs,f)=>xs.reduce((s,x)=>s+f(x),0);
const round=n=>Number.isFinite(n)?Number(n.toFixed(2)):null;
const rows=jsonl("model.jsonl");
const verdict=new Map(readFileSync(join(here,"review.tsv"),"utf8").trim().split("\n").filter(s=>s&&!s.startsWith("#")).map(line=>{
  const [id,v]=line.split(/\s+/);
  if (!/^[+!\-]{2}$/.test(v)) throw Error("Invalid grade: "+line);
  return [id,v];
}));
const audit=new Map(jsonl("audit.jsonl").filter(r=>r.id).map(r=>[key(r),r.calls]));
const probes=jsonl("probes.jsonl");
if (new Set(rows.filter(r=>r.id).map(key)).size!==rows.filter(r=>r.id).length) throw Error("Duplicate sample ID.");
const byArm={};
function calc(rows,stage) {
  const att=rows.flatMap(r=>r.attempts.filter(a=>!stage||a.stage===stage)),
    calls=rows.flatMap(r=>r.calls.filter(c=>!stage||c.stage===stage));
  const u=Object.fromEntries(usage.map(k=>[k,sum(att,a=>a.usage?.[k]??0)]));
  const total=sum(usage,k=>u[k]), missing=att.filter(a=>!a.usage).length;
  const grades=rows.map(r=>verdict.get(key(r)));
  const success=stage?grades.filter(v=>v?.[stage-1]==="+").length:
    rows.filter(r=>!r.failure&&verdict.get(key(r))==="++").length;
  return {
    samples: rows.length, graded:grades.filter(Boolean).length, success,
    attribution:grades.join("").split("!").length-1, failures:rows.filter(r=>r.failure).length,
    ...u,newTokens:total-u.cacheRead-u.cacheWrite,total,
    usageMissing:missing,totalPerSuccess:round(total/success),
    newPerSuccess:round((total-u.cacheRead-u.cacheWrite)/success),
    usageDisagreement:att.filter(a=>a.usage&&a.usageTotalReported!==sum(usage,k=>a.usage[k])).length,
    attempts:att.length,inferenceRequests:sum(att,a=>a.requests),
    errorAttempts:att.filter(a=>a.error || a.reason==="aborted").length,
    tools:calls.length,toolErrors:calls.filter(c=>c.error).length,
    toolMs:sum(calls,c=>c.ms),noMatch:calls.filter(c=>c.noMatch).length,partial:calls.filter(c=>c.partial).length,
    activations:calls.filter(c=>c.activation).length, publicHttp:sum(calls,c=>c.requests),
    replayFetches:sum(calls,c=>c.replay.length),
    inferredWarmHits:calls.filter(c=>!c.error&&c.replay.length===0).length,
    inferenceSeconds:round(sum(att,a=>a.ms)/1000),
    meanSampleSeconds:!stage?round(sum(rows,r=>r.ms)/rows.length/1000):null
  };
}
const valid=rows.filter(r=>r.id);
const ids=[...new Set(valid.map(r=>r.id))];
for(const arm of ["A","B","C"]) {
  const rs=valid.filter(r=>r.arm===arm);
  const eligibleDocs=new Set(), activeDocs=new Set();
  const counterfactual={calls:0,eligible:0,coldEligible:0,warmEligible:0,notReplayable:0,differentGate:0,differentUntriggered:0,
    differentFresh:0,differentOriginal:0,activationMismatch:0};
  for(const r of rs) {
    const as=audit.get(key(r));
    if(r.calls.some(c=>c.activation))activeDocs.add(r.id);
    for (const a of as??[]) {
      counterfactual.calls++;
      if (!a.replayable) {counterfactual.notReplayable++;continue;}
      if(a.eligible){eligibleDocs.add(r.id);counterfactual.eligible++;counterfactual[a.stage===1?"coldEligible":"warmEligible"]++;}
      if(!a.sameGate)counterfactual.differentGate++;
      if(a.unchanged===false)counterfactual.differentUntriggered++;
      if(!a.sameFresh)counterfactual.differentFresh++;
      if(!a.originalHashMatches)counterfactual.differentOriginal++;
      if(!a.agrees)counterfactual.activationMismatch++;
    }
  }
  byArm[arm]={...calc(rs),cold:calc(rs,1),warm:calc(rs,2),counterfactual,
    activeDocs:[...activeDocs],eligibleDocs:[...eligibleDocs],
    naturallyUntriggered:calc(rs.filter(r=>audit.has(key(r))&&audit.get(key(r)).every(c=>c.replayable&&!c.eligible))),
    perDoc:Object.fromEntries(ids.map(id=>[id,calc(rs.filter(r=>r.id===id))])),
    leaveOneOut:Object.fromEntries(ids.map(id=>[id,calc(rs.filter(r=>r.id!==id)).totalPerSuccess]))};
}
const pairedUntriggered={};
for (const a of ["B","C"]) {
  const pairs=valid.filter(r=>r.arm===a).flatMap(r=>{
    const other=valid.find(x=>x.arm==="A"&&x.id===r.id&&x.round===r.round);
    if (other&&[r,other].every(s=>audit.has(key(s))&&audit.get(key(s)).every(c=>c.replayable&&!c.eligible)))
      return [[other,r]];
    return [];
  });
  pairedUntriggered[a]={pairs:pairs.length, A:calc(pairs.map(p=>p[0])),candidate:calc(pairs.map(p=>p[1]))};
}
console.log(JSON.stringify({probes:{total:probes.length,pass:probes.filter(r=>r.pass).length,
  fallbackCases:probes.filter(r=>r.expected).length,fail:probes.filter(r=>!r.pass).map(r=>r.label)},
  totals:calc(valid),missingExpected:36-valid.length,blocked:rows.filter(r=>r.blocked),
  ungraded:valid.filter(r=>!verdict.has(key(r))).map(key), byArm, pairedUntriggered},null,2));
