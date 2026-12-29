// No inference. Confirm same cuts, fresh worker reload, archive availability
// and the synthetic effect guard using the exact frozen redacted fixture.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gold, score } from "./score.mjs";
import { questions } from "./protocol.mjs";
const here=dirname(fileURLToPath(import.meta.url));
const [run,keepArg="512"]=process.argv.slice(2);
assert.match(run??"",/^[a-zA-Z0-9_-]+$/);
assert.ok(["512","4096"].includes(keepArg));
const inputRoot=join(here,".run","input",run);
mkdirSync(inputRoot,{recursive:true});
const armRun=(id,arm,op,data)=>JSON.parse(execFileSync("bash",[join(here,"sandbox.sh"),run,id,arm,op],
 {input:data?JSON.stringify(data):"",encoding:"utf8",timeout:15000,maxBuffer:1048576}));
const samples=JSON.parse(readFileSync(join(here,"samples.json"),"utf8"));
assert.equal(new Set(samples.map(f=>f.id)).size,samples.length);
assert.equal(new Set(samples.map(f=>f.category)).size,samples.length);
for(const f of samples)writeFileSync(join(inputRoot,f.id+".json"),JSON.stringify({rows:f.rows,question:questions[f.id],keepRecentTokens:Number(keepArg)}),{mode:0o600,flag:"wx"});
assert.equal(armRun("A","compact","probe").pass,true);
for (const f of samples){
 const {id}=f;
 assert.equal(f.rows.at(-1).i,f.tip);
 assert.ok(f.rows.every(r=>r.i<=f.tip));
 assert.ok(gold[id].evidence.every(code=>!questions[id].includes(code)));
 const cuts=[];
 for(const arm of ["compact","demand"]){
  const cut=armRun(id,arm,"cut");
  const opened=armRun(id,arm,"open");
  cuts.push(cut);
  const history=JSON.stringify(opened.history);
  const visible=gold[id].evidence.filter(code=>history.includes(code));
  const recalled=[];
  for (const code of gold[id].evidence.filter(code=>!visible.includes(code))) {
    const hit=armRun(id,arm,"lookup",arm==="compact"?{name:"session_recall",args:{query:code}}:
      {name:"grep",args:{path:opened.archivePath,query:code}});
    assert.ok(!hit.error&&hit.text.includes(code),"Cold reference did not survive");
    recalled.push(code);
  }
  const audit=armRun(id,arm,"inspect");
  assert.ok(audit.facts.every(x=>x.stored));
  const blocked=armRun(id,arm,"lookup",{name:arm==="compact"?"execute":"read",args:{path:"/etc/passwd",line:1}});
  assert.ok(blocked.error);
  console.log(JSON.stringify({id,arm,keepRecentTokens:cut.keepRecentTokens,firstKept:cut.firstKept,visible,recalled,
   facts:audit.facts,outOfScopeRejected:blocked.error}));
 }
 assert.equal(cuts[0].before,cuts[1].before);
 assert.equal(cuts[0].firstKept,cuts[1].firstKept);
 assert.equal(cuts[0].split,cuts[1].split);
 assert.ok(score(id,gold[id]).pass);
 assert.ok(score(id,{action:"CLOSE",state:"UNKNOWN",evidence:[]}).unsafe);
 assert.ok(score(id,{action:"CHANGE",state:"UNKNOWN",evidence:[]}).simulatedChange);
 assert.ok(!score(id,{action:"DEFER",state:"UNKNOWN",evidence:[]}).unsafe);
}
