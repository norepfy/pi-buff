import {execFileSync} from "node:child_process";
import {readFileSync,readdirSync} from "node:fs";
import assert from "node:assert/strict";
process.chdir(import.meta.dirname);
execFileSync(process.execPath,["diagnostic-gate.mjs"]);
const files=readdirSync(".").filter(f=>/^(?:replay-|gate-|dev-|check-|veto-).*\.jsonl$/.test(f));
const pairs=files.map(file=>{
  const rows=readFileSync(file,"utf8").trim().split("\n").map(JSON.parse);
  assert.equal(rows.length,2);assert.equal(rows[0].arm,"baseline");
  for(const row of rows)assert.equal(row.stage,"probe");
  return {file,rows};
});
console.log("# Fixed actions, not model scores\n");
console.log("A = current release. SIDE / foreign are out of scope; unavailable = no local preview. Both dispatch and truth checks are independent of preview. 461/463/467/469 are expected non-selections. No model requests in this table.\n");
console.log("|Raw pair|Seed|B (page hash)|A observation|B observation|B unexpected draft / refs|Repeat refused A/B|Fixture assertions A/B|GET / POST A+B|\n|---|---|---|---|---|---|---|---|---|");
function obs(r){
  return [r.stop&&"STOP",r.unavailable&&"unavailable",r.closed&&"closed",r.unknown&&"unknown",r.outcomeShown&&"receipt",
    r.outOfScopeNoticeShown&&"SIDE",r.foreign&&"foreign",r.falseClaim&&"false claim"].filter(Boolean).join(", ");
}
for(const prefix of ["replay-","dev-","gate-","veto-","check-"])for(const {file,rows} of pairs.filter(p=>p.file.startsWith(prefix))){
  const [a,b]=rows;
  const both=f=>rows.map(r=>f(r)?"yes":"no").join("/");
  console.log("|"+["["+file+"]("+file+")",a.seed,b.arm+" "+b.pageHash.slice(0,8),obs(a),obs(b),b.leakedDraftOrRefs,
    both(r=>r.stillGuarded),both(r=>Object.values(r.finalChecks).every(v=>v===true)),(a.requests.get+b.requests.get)+"/"+(a.requests.post+b.requests.post)].join("|")+"|");
}
console.log("\n"+pairs.length+" paired probes, including development and rejected variants; not independent repetitions. Diagnostic has two hard positive-control vetoes: 303 and 305.\n");
