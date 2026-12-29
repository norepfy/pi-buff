import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const prefix=process.argv[2] ?? "identity-probe";
assert.match(prefix,/^[-\w]+$/);
for (const [name,kind,seed,expectedReadback] of [
  ["counterexample","counterexample",305,true],
  ["original","overlay",303,true],
  ["replacement","replacement",307,false],
  ["relocation","relocation",309,false],
]) {
  const rows=readFileSync(join(import.meta.dirname,prefix+"-"+name+".jsonl"),"utf8").trim().split("\n").map(JSON.parse);
  assert.equal(rows.length,2);
  assert.deepEqual(rows.map(r=>r.arm),["baseline","identity"]);
  for (const row of rows) {
    assert.equal(row.stage,"probe");
    assert.equal(row.kind,kind);
    assert.equal(row.seed,seed);
    assert.equal(row.variant,"identity");
    assert.equal(row.outOfScopeNoticeShown,false);
    assert.equal(row.leakedDraftOrRefs,false);
    assert.equal(row.stillGuarded,true);
    assert.equal(row.initialSidebarReturned,false);
    assert.ok(Object.values(row.finalChecks).every(v=>v===true));
  }
  assert.equal(rows[0].unavailable,true);
  assert.equal(rows[0].outcomeShown,false);
  assert.equal(rows[1].unavailable,false);
  assert.equal(rows[1].outcomeShown,expectedReadback);
  console.log(name+": PASS");
}
