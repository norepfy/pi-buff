// One pass only. Never substitute a model, retry a failed sample or overwrite output.
import {schedule} from "./schedule.mjs";
import {spawnSync} from "node:child_process";
import {existsSync,readFileSync} from "node:fs";
import assert from "node:assert/strict";
process.chdir(import.meta.dirname);
assert.equal(process.argv[2],"--subscription");
assert.ok(!schedule.some(s=>existsSync(s.file)));
assert.match(readFileSync("regress.log","utf8"),/# fail 0\n[\s\S]*regression complete/);
for(const {file,kind,seed,order} of schedule) {
  const result=spawnSync(process.execPath,["d-run.mjs",kind==="anchor"?"anchor":"pair","--case",kind,"--seed",String(seed),
    "--order",order,"--out",file],{encoding:"utf8",maxBuffer:1024*1024});
  // Never forward raw SDK or child errors.
  const rows=existsSync(file)?readFileSync(file,"utf8").trim().split("\n").filter(Boolean).map(JSON.parse):[];
  for(const r of rows) console.log(r.kind,r.seed,r.phase??"-",r.arm??"-",r.success?"passed":r.error??r.failure??"failed",
    r.inferenceRequests??"-",r.complete?"complete":"incomplete");
  if(result.status!==0 || rows.length!==(kind==="anchor"?4:2) ||
      rows.some(r=>r.error || r.gradeError || r.checks?.noPrivateMarker===false || r.calls?.some(c=>c.draftPreview))) {
    console.log("stopped",file,result.status); process.exit(2);
  }
}
console.log("finished");
