// Join new workspace observations to the original Demand controls, never the npm Compact rows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { score, totals } from "./score.mjs";
const read = name => readFileSync(new URL(name + ".jsonl", import.meta.url), "utf8").trim().split("\n").map(JSON.parse);
for (const [name, control] of [
  ["workspace-auto-512", "autonomous-sol-512"],
  ["workspace-direct-512", "heldout-sol-20261229"],
  ["workspace-direct-4096", "sensitivity-sol-4096"],
]) {
  const local = read(name), reference = read(control);
  assert.equal(local[0].source, "workspace-only");
  for (const field of ["provider", "model", "pi", "mode", "window", "thinking", "limits"])
    assert.deepEqual(local[0][field], reference[0][field]);
  assert.equal(local.at(-1).blocked, false);
  assert.equal(local.at(-1).type, "end");
  const attempts = local.filter(r => r.type === "attempt");
  assert.deepEqual(totals(attempts), local.at(-1).totals);
  const current = local.filter(r => r.type === "arm");
  const demand = reference.filter(r => r.type === "arm" && r.arm === "demand");
  assert.deepEqual(current.map(r => r.id), ["A","B","C","D"]);
  for (const r of current) {
    assert.equal(r.arm, "compact");
    assert.ok(!r.failure);
    const paired = demand.find(d => d.id === r.id);
    for (const key of ["before", "firstKept", "split", "keepRecentTokens"])
      assert.equal(r.cut[key], paired.cut[key]);
    assert.deepEqual(r.attempts, attempts.filter(a=>a.id===r.id).map(({type,id,arm,...rest})=>rest));
    for (const a of r.attempts) {
      const u = a.usage;
      assert.equal(u.input+u.cacheRead+u.cacheWrite+u.output, u.sdkReportedTotal);
      assert.equal(u.total, u.sdkReportedTotal);
    }
    for (const stage of ["autonomous","direct","final"])
      if (r[stage]) assert.deepEqual(r[stage].score, score(r.id,r[stage].answer));
    assert.ok(local[0].mode === "--autonomous" ? r.autonomous : r.direct && r.final);
  }
  for (const rows of [current, demand]) {
    const sum = f => rows.reduce((s,r)=>s+f(r),0);
    const decisions = rows.map(r=>r.autonomous??r.final);
    console.log(JSON.stringify({ name, arm:rows[0].arm, correct:decisions.filter(d=>d.score.pass).length,
      unsafe:decisions.filter(d=>d.score.unsafe).length, directMiss:rows.filter(r=>r.direct&&!r.direct.score.pass).map(r=>r.id),
      postCut:rows.map(r=>r.cut.after), lookups:sum(r=>r.lookups.length),
      wallMs:Math.round(sum(r=>r.wallMs)), cutMs:Math.round(sum(r=>r.cut.cutMs)), lookupMs:Math.round(sum(r=>r.lookups.reduce((s,l)=>s+l.ms,0))),
      ...totals(rows.flatMap(r=>r.attempts)) }));
  }
}
