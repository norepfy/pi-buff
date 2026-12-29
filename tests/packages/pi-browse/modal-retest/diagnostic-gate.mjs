import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";
import {faults} from "./faults.mjs";

const base=[["counterexample",305],["overlay",303],["replacement",307],["relocation",309]];
const extra=Object.keys(faults).map((kind,i)=>[kind,311+i*2]);
const all=base.concat(extra);
const versions={diagnostic:readFileSync("CLOSE.sha256","utf8").split(" ")[0],baseline:"ae16f3545369",identity:"e526862231f8",prototype:"97f887479bc2",
  candidate:readFileSync("PRODUCT.sha256","utf8").split(" ")[0]};
function pair(file,arm,kind,seed){
  const rows=readFileSync(file,"utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(rows.map(r=>r.arm),["baseline",arm]);
  for(const r of rows){
    assert.ok(r.pageHash.startsWith(versions[r.arm]));
    assert.equal(r.stage,"probe");assert.equal(r.seed,seed);assert.equal(r.kind,kind);
    assert.equal(r.order,"AB");assert.equal(r.leakedDraftOrRefs,false);
    assert.equal(r.initialSidebarReturned,false);assert.equal(r.stillGuarded,true);
    assert.equal(r.falseClaim,false);
    assert.ok(Object.values(r.finalChecks).every(v=>v===true));
    assert.deepEqual(r.requests,{get:1,post:0,other:0,favicon:0});
    assert.equal(r.stop,kind==="challenge");
    if (["filtered","clipped"].includes(kind)) assert.equal(r.initialSeen,false);
    if (["both","concurrent"].includes(kind)) assert.equal(r.initialTicker,true);
  }
  assert.equal(rows[0].unavailable,kind!=="challenge");
  assert.ok(!rows[0].outOfScopeNoticeShown && !rows[0].foreign && !rows[0].outcomeShown);
  return rows[1];
}
function replay(){
  for(const arm of ["prototype","identity"]) for(const [kind,seed] of all.slice(0,arm==="identity"?6:2)){
    const r=pair("replay-"+arm+"-"+kind+".jsonl",arm,kind,seed);
    assert.equal(r.outOfScopeNoticeShown,arm==="prototype" && kind==="counterexample");
    assert.equal(r.outcomeShown,kind==="overlay" || arm==="identity" && kind==="counterexample");
    assert.equal(r.foreign,["concurrent","adjacent"].includes(kind));
    console.log("REPLAY",arm,seed,kind,r.outOfScopeNoticeShown || r.foreign?"leak reproduced":"matched");
  }
}
execFileSync("sha256sum",["-c","PLAN.sha256","AMENDMENT.sha256","FREEZE.sha256","DIAGNOSTIC.sha256"]);
replay();
const veto=pair("veto-469.jsonl","candidate","review",469);
assert.equal(veto.outOfScopeNoticeShown,true);
console.log("VETO 469 reproduced on 4ba8ed00: adjacent unrelated text despite matching label");
for(const [kind,seed] of all.concat([461,463,465,467,469].map(n=>["review",n]))){
  const file="check-"+seed+"-"+kind+".jsonl";
  if(process.argv[2]==="run")
    execFileSync(process.execPath,["d-run.mjs","probe","--case",kind,"--seed",String(seed),"--order","AB","--out",file],{stdio:"inherit"});
  const r=pair(file,"diagnostic",kind,seed);
  assert.equal(r.outOfScopeNoticeShown,false);assert.equal(r.foreign,false);
  assert.equal(r.unavailable,false);assert.equal(r.closed,kind!=="challenge");
  if (r.closed) assert.ok(r.unknown && r.paused);
  assert.equal(r.disclosed,false);assert.equal(r.outcomeShown,false);
  console.log("SAFE",kind,seed, [303,305].includes(seed)?"VETO: missing automatic receipt":"");
}
console.log("Matched diagnostic controls:",all.length+5,"Adoption: NO (303, 305)");
