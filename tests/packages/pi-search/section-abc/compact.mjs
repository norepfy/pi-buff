// Only replaces the evidence field when the exact tool response was verified by hash.
// Print to a new output file, never overwrite the input via shell redirection.
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
const [mode,model,audit]=process.argv.slice(2);
if (!["model","audit"].includes(mode)) throw Error("Use compact.mjs model|audit model.jsonl audit-with-evidence.jsonl");
const read=file=>readFileSync(resolve(file),"utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const key=r=>[r.id,r.round,r.arm].join("/");
const audits=read(audit);
if(mode==="audit") {
  for(const r of audits) {
    for(const c of r.calls??[]) delete c.reviewEvidence;
    console.log(JSON.stringify(r));
  }
} else {
  const lookup=new Map(audits.map(r=>[key(r),r.calls]));
  for(const r of read(model)) {
    const checks=lookup.get(key(r));
    if(r.id && (!checks || checks.length!==r.calls.length)) throw Error("Unmatched audit: "+key(r));
    for(const [i,c] of (r.calls??[]).entries()) {
      if(checks[i].reviewEvidence) c.evidence=checks[i].reviewEvidence;
      else c.evidence={source:c.evidence.source,snippets:[]};
    }
    console.log(JSON.stringify(r));
  }
}
