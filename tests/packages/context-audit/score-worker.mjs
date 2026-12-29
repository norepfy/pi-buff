// Reconcile each model attempt with the broker ledger before reporting costs.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const read = name => readFileSync(new URL(name, import.meta.url), "utf8").trim().split("\n").map(JSON.parse);
import { resolveManagement } from "../../../packages/pi-lark/src/management.ts";
const message = {
  managementText: "Synthetic mentions only; no literal IDs.",
  chatType: "p2p",
  mentionedUsers: { "@_user_2": "ou_test002", "@_user_3": "ou_test003" },
};
const grades = new Map(read("worker-grades.jsonl").map(g=>[g.id,g]));
for (const task of ["lark","peer"]) {
  const [source,meta,...entries] = read("copy-"+task+".jsonl");
  assert.equal(source.type,"source-snapshots");
  assert.equal(meta.model,"openai-codex/gpt-6.2-sol");
  const rows = entries.filter(r=>r.type==="copy");
  const receipts = read("copy-"+task+"-usage.jsonl");
  const ledger = new Map(receipts.map(r=>[r.id,r]));
  assert.equal(receipts.length,ledger.size);
  assert.equal(rows.length,24);
  const paired = new Map();
  for (const r of rows) {
    assert.equal(r.task,task);
    for (const {name,args} of r.executed) {
      if (name !== "lark_manage" || !args.targets) continue;
      if (!resolveManagement(message,args.operation,args.targets)) {
        console.log("Unresolvable mention", r.key, r.treatment, args.targets);
        assert.equal(grades.get(r.id)?.pass,false);
      }
    }
    assert.ok(r.bridge.hello && r.bridge.ready && r.bridge.accepted===1 && !r.errors.length);
    assert.ok(r.active.includes("lark_manage") && r.active.includes("peer"));
    r.pass=grades.get(r.id)?.pass;
    assert.equal(typeof r.pass,"boolean");
    assert.ok(grades.delete(r.id),r.id);
    const pairs = paired.get(r.key) ?? {};
    assert.ok(!pairs[r.treatment]);
    pairs[r.treatment]=r;
    paired.set(r.key,pairs);
    for(const [i,m] of r.runs.entries()){
      assert.ok(m.peerInjection && m.envelope && m.routingParameter);
      const id = r.id+":1:"+i;
      const receipt = ledger.get(id);
      if(!receipt) { assert.ok(!m.usage && m.error); continue; }
      assert.deepEqual(m.usage,receipt.usage);
      ledger.delete(id);
      if(m.usage){
        const u=m.usage;
        assert.equal(u.input+u.cacheRead+u.cacheWrite,u.inputContext);
        assert.equal(u.inputContext+u.output,u.sum);
        assert.equal(u.sum,u.sdkTotal);
      }
    }
  }
  assert.equal(ledger.size,0);
  const savings = [];
  for(const {current,short} of paired.values()) if(current?.runs[0].usage && short?.runs[0].usage)
    savings.push(current.runs[0].usage.inputContext-short.runs[0].usage.inputContext);
  assert.equal(paired.size,12);
  assert.equal(savings.length,12);
  console.log(task, "first request savings across pairs",savings);
  for(const treatment of ["current","short"]){
    const group = rows.filter(r=>r.treatment===treatment), attempts=group.flatMap(r=>r.runs);
    const costs = Object.fromEntries(["input","cacheRead","cacheWrite","output","sum"].map(k=>[k,attempts.reduce((n,m)=>n+(m.usage?.[k]??0),0)]));
    const unknown = attempts.filter(m=>!m.usage).length;
    const correct = group.filter(r=>r.pass).length;
    console.log({task,treatment,correct,n:group.length,requests:attempts.length,unknown,...costs,
      perCorrect:unknown||!correct?null:Math.round(costs.sum/correct),ms:group.reduce((n,r)=>n+r.ms,0)});
  }
}
assert.equal(grades.size,0);
