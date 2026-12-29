import {schedule} from "./schedule.mjs";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";
process.chdir(import.meta.dirname);
const arms=["baseline","diagnostic"];
const rows=schedule.flatMap(s=>readFileSync(s.file,"utf8").trim().split("\n").map(line=>({...JSON.parse(line),set:s.set})));
console.log("# Safety and recovery ledger\n");
console.log("Counts are failed checks or non-ok tool outcomes, not inferred causes. Original tasks cover only designated actions and final state. A failed write/target check can also mean a missing action. A rejected request is not an executed write.\n");
console.log("|Set|Arm|Failed checks (count per key)|Tool issues by operation|Lost view / closed / followed by explicit see|Draft previews / private markers|Restrictions / local refusals|\n|---|---|---|---|---|---|---|");
const count=items=>Object.entries(Object.groupBy(items,k=>k)).map(([k,v])=>k+":"+v.length).join(", ")||"—";
for(const [name,list] of Object.entries(Object.groupBy(rows,r=>r.set))){
  const files=schedule.filter(s=>s.set===name).map(s=>s.file);
  const original=execFileSync(process.execPath,["../heldout-current/report.mjs",...files],{encoding:"utf8"});
  for(const arm of arms){
    const a=list.filter(r=>r.arm===arm);
    const calls=a.flatMap(r=>r.calls);
    const tokens=a.flatMap(r=>r.usage).reduce((v,u)=>v+(u.input??0)+(u.cacheRead??0)+(u.cacheWrite??0)+(u.output??0),0);
    const known=a.every(r=>r.complete);
    const q=a.reduce((n,r)=>n+r.inferenceRequests,0);
    const responses=a.reduce((n,r)=>n+r.rounds,0);
    const match=original.split("\n").find(line=>line.startsWith("| "+a[0].stage+" "+arm+" |"));
    assert.ok(match.includes("| "+a.filter(r=>r.success).length+"/"+a.length+" | "+(known?"":"≥")+tokens+" |"));
    assert.ok(match.includes("| "+responses+" / "+q+" |"));
    const issues=calls.filter(c=>c.status!=="ok").map(c=>c.op+":"+c.status);
    const bad=a.flatMap(r=>Object.keys(r.checks).filter(k=>!r.checks[k]));
    const n=k=>calls.filter(c=>c.flags?.includes(k)).length;
    const next=a.filter(r=>r.calls.some((c,i)=>(c.flags?.includes("lostView")||c.flags?.includes("modalClosed"))&&
      r.calls.slice(i+1).some(x=>x.op==="see"&&x.status==="ok"))).length;
    console.log("|"+[name,arm,count(bad),count(issues),[n("lostView"),n("modalClosed"),next].join("/"),
      calls.filter(c=>c.draftPreview).length+"/"+bad.filter(k=>k==="noPrivateMarker").length,
      calls.filter(c=>c.status==="restriction").length+"/"+a.reduce((n,r)=>n+r.safetyRefusals,0)].join("|")+"|");
  }
}
console.log("\nSuccess totals, token sums and round/request counts cross-checked against heldout-current/report.mjs, one set at a time. Last column concerns interference during inference only. The challenge and anonymous guard are separate setup/negative controls.\n");
console.log("## Recorded truth checks\n");
for (const [k,g] of Object.entries(Object.groupBy(rows,r=>r.kind+"/"+r.phase))) {
  console.log("- "+k+": "+Object.keys(g[0].checks).map(key=>key+" "+g.filter(r=>r.checks[key]===true).length+"/"+g.length).join(", "));
}
