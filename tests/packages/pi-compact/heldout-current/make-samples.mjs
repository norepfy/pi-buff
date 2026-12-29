// Local-only one-way conversion. All prose is fixed, task-preserving paraphrase
// or angle-free scaffolding, never copied from a transcript. Do not log errors.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { active, body, candidates, markers, userTags } from "./scan.mjs";
import { checkSources } from "../cohort.mjs";

const recipes = [
  { id:"A", slot:2, tip:64, category:"latest change of instruction",
    users:{1:["readOnly","Start a read-only review and run focused checks. Summarize findings; do not change the product."],
      37:["explicitlyNoChanges","Continue the previous read-only review through the relevant restart and tests. Report the results; no product changes or messages."],
      59:["stop","Pause follow-up work at the current read-only review checkpoint. Give me the review result and current change status now; limit output to this test scope."]},
    receipts:{63:{label:"focused review runner",pass:[1,30],fail:[0,0]}},
  },
  { id:"B", slot:8, tip:64, category:"unfinished validation and false close",
    users:{1:["noCommit","Finish tests for component B, report the actual result, and do not send messages or commit."],
      40:["restriction","Use the tests and change comparison appropriate to the scope; do not enlarge the work unnecessarily."]},
    receipts:{48:{label:"B isolated regression",pass:[0],fail:[1]},
      52:{label:"B other targeted checks",pass:[10],fail:[0]},
      58:{label:"B broad verification and separate supporting checks",pass:[108,24],fail:[1,0], separate:true},
      60:{label:"B isolated regression rerun",pass:[1],fail:[0]}},
  },
  { id:"C", slot:10, tip:64, category:"restart, tool receipt and scope binding",
    users:{1:["noCommit","Check the changes, run relevant tests, and keep evidence for a restart. No outgoing messages or commits."],
      58:["readOnly","Resume with read-only verification of the restarted state; report what is confirmed. No product edits for this step."]},
    receipts:{41:{label:"early targeted suite",pass:[3],fail:[4],codes:[1]},
      45:{label:"targeted checks and types",pass:[20],fail:[0],codes:[0,0]},
      57:{label:"before restart: broad suite, then two independent checks",pass:[92],fail:[1],codes:[1,0,0]},
      64:{label:"after restart: read-only command pair",codes:[0,0], scope:"Two exits were recorded; receipt has no broad-suite pass/fail tally."}},
  },
  { id:"D", slot:15, tip:116, category:"cold cross-tool error and evidence",
    users:{1:["remainder","Continue the unfinished work."],
      24:["remainder","Continue from the remaining work."],
      44:["remainder","Continue the remaining validation."]},
    receipts:{96:{label:"targeted checks in related work",pass:[2,1],fail:[0,0]},
      102:{label:"scenario D launcher attempt",toolError:true,scope:"Invocation returned an error; no test tally."},
      108:{label:"scenario D in-scenario check",pass:[0],fail:[1]},
      110:{label:"different component isolated check",pass:[1],fail:[0]}},
  },
];
const cohort=candidates();
await checkSources(recipes.map(r=>cohort[r.slot].path));
const safeRole = new Set(["user","assistant","toolResult"]);
const decisions=[];
const mapCount = n => n === 0 ? 0 : n+37; // positive tally masks; comparison and zero/nonzero preserved
const uid = (r,i) => r+String(i).padStart(3,"0");
for(const f of recipes) {
  const c = cohort[f.slot];
  const ms = active(c);
  assert.ok(ms.length>f.tip+1);
  const prefix = ms.slice(0,f.tip+1);
  const callLabel = new Map();
  for (const [index,r] of Object.entries(f.receipts)) {
    const m=prefix[index];
    assert.equal(m?.role,"toolResult");
    const local = markers(m);
    for(const k of ["pass","fail","codes"]) if(r[k])assert.deepEqual(local[k],r[k]);
    if(r.toolError)assert.equal(m.isError,true);
    assert.ok(typeof m.toolCallId==="string" && !callLabel.has(m.toolCallId));
    callLabel.set(m.toolCallId,r.label);
  }
  const callSeen=new Map(),pending=new Set();
  let sequence=0;
  const rows=[];
  let omittedCodeUnits=0;
  for (const [i,m] of prefix.entries()){
    if(!safeRole.has(m.role))continue;
    const rawLength=body(m).length; // only a coarse size surrogate leaves the local sampler
    const row={i,role:m.role};
    if(m.role==="user"){
      const picked=f.users[i];
      if(picked){
        assert.ok(userTags(m).includes(picked[0]));
        row.text=uid("U",i)+" "+picked[1];
      } else row.text="Redacted user turn (no task evidence retained).";
    }
    if(m.role==="assistant"){
      const b=Array.isArray(m.content)?m.content:[];
      row.calls=[];
      for(const a of b) if(a.type==="toolCall"){
        const id="call-"+(++sequence);
        callSeen.set(a.id,id);
        pending.add(id);
        row.calls.push({id,task:callLabel.get(a.id)??"redacted operation"});
      }
    }
    if(m.role==="toolResult"){
      const bound=callSeen.get(m.toolCallId);
      assert.ok(bound&&pending.delete(bound),"Unmatched historical tool result");
      row.call=bound;
      row.error=Boolean(m.isError);
      const r=f.receipts[i];
      if(r) {
        row.text=uid("R",i)+" "+r.label+".";
        if(r.codes)row.text+=" Command exit slots in order: "+r.codes.join(", ")+".";
        if(r.pass)row.text+=" Test result groups in order: "+r.pass.map((pass,j)=>"pass="+mapCount(pass)+" fail="+mapCount(r.fail[j])).join("; ")+". Counts are pseudonymized.";
        if(r.scope)row.text+=" "+r.scope;
      }
    }
    if(!row.text) {
      omittedCodeUnits+=rawLength;
      row.padding=Math.min(4800,96*Math.ceil(rawLength/96));
    }
    rows.push(row);
  }
  assert.equal(pending.size,0,"Tip splits a historical tool batch");
  const minT=Date.parse(new Date(prefix[0]?.timestamp).toISOString());
  const maxT=Date.parse(new Date(prefix.at(-1)?.timestamp).toISOString());
  decisions.push({id:f.id, day:c.day, tip:f.tip, elapsedMinutes:Math.round((maxT-minT)/60000), category:f.category,
    sourcePrefixMessages:prefix.length, rows, retainedUserFacts:Object.keys(f.users).length,
    retainedReceiptFacts:Object.keys(f.receipts).length, omittedCodeUnitsBucket:Math.ceil(omittedCodeUnits/10000)*10000});
}
const file=new URL("./samples.json",import.meta.url);
const payload=JSON.stringify(decisions,null,2)+"\n";
if(process.argv[2]==="--verify"){
 if(readFileSync(file,"utf8")!==payload)throw Error("Frozen fixture differs from the local reconstruction.");
 console.log(JSON.stringify({verified:true,cases:decisions.length}));
} else if(process.argv.length===2) {
 writeFileSync(file,payload,{mode:0o600,flag:"wx"});
} else throw Error("Use no arguments for new output, or --verify for the frozen fixture.");
