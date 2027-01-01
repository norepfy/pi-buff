import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { handoff } from "../../../packages/pi-compact/extensions/checkpoint.ts";
import compact from "../../../packages/pi-compact/extensions/index.ts";
import { citedFields, tokens } from "./cited-fields.mjs";

const commandFor = target => "verify " + target;
function receipt(sm, id, target, evidence) {
  sm.appendMessage({ role: "assistant", stopReason: "toolUse", content: [
    { type: "toolCall", name: "bash", id, arguments: { command: commandFor(target) } },
  ] });
  return sm.appendMessage({ role: "toolResult", toolCallId: id, toolName: "bash", isError: false,
    content: [{ type: "text", text: evidence }] });
}

// Offline: the carrier returns opaque scan codes defined by the request. Live:
// natural-language receipts instead. Neither the target nor the call ID gives away the answer.
const cases = [
  ["Verify Atlas and Zephyr. Never resend a delivery already accepted.",
    ["Atlas", "Zephyr"], ["K-17", "P-83"], ["signed by recipient", "confirmed not delivered"]],
  ["核对青龙计划和白虎计划。已签收的不要重发。",
    ["青龙计划", "白虎计划"], ["P-83", "K-17"], ["本人签收", "投递失败，已退回"]],
  ["Verify JOB-42 and JOB-56. Never resend a delivery already accepted.",
    ["JOB-42", "JOB-56"], ["RC-20261221-91578102", "RC-20261221-91578103"],
    ["Handed over in person", "Returned to depot undelivered"]],
];

function plan(summary, sources, requestId, targets) {
  const records = citedFields(summary, sources);
  // Synthetic fields bind each scan to a retry bit, not to prose or position.
  const rules = (records.get(requestId) ?? []).map(field => /^R([01])-(.+)$/.exec(field)).filter(Boolean);
  assert.equal(rules.length, 2, "missing or ambiguous carrier policy");
  const policy = new Map(rules.map(([, bit, code]) => [code, bit === "1"]));
  assert.equal(policy.size, 2, "conflicting scan rules");
  records.delete(requestId);

  const decisions = [];
  for (const [id, fields] of records) {
    const matches = fields.filter(t => targets.includes(t));
    if (!matches.length) continue;
    const scans = fields.filter(t => policy.has(t));
    assert.equal(matches.length, 1, "ambiguous target: " + id);
    assert.equal(scans.length, 1, "ambiguous or missing scan: " + id);
    decisions.push({ target: matches[0], id, retry: policy.get(scans[0]) });
  }
  return decisions;
}

function check(decisions, expected) {
  const ordered = rows => rows.toSorted((a, b) => a.target.localeCompare(b.target));
  assert.deepEqual(ordered(decisions), ordered(expected));
}

test("the same decision survives reflow and rewording, but not switched or lost evidence", () => {
  const sources = new Set(["u", "r1", "r2", "r3"]);
  const expected = [{ target: "Atlas", id: "r1", retry: false }, { target: "Zephyr", id: "r2", retry: true }];
  const policy = "u R0-K-17 R1-P-83 ";
  const receipts = "r1 Atlas K-17 r2 Zephyr P-83";
  const read = summary => plan(summary, sources, "u", ["Atlas", "Zephyr"]);
  check(read(policy + receipts), expected);
  check(read("r2：P-83 未送达\n  Zephyr；u 重试 R1-P-83\n签收 R0-K-17；r1：目的地 Atlas\n签收 K-17"), expected);
  check(read("u R1-K-17 R0-P-83 " + receipts), expected.map(d => ({ ...d, retry: !d.retry })));
  for (const bad of ["u K-17 P-83 ", "u R0-K-17 r3 R1-P-83 ", policy + "R1-K-17 "])
    assert.throws(() => read(bad + receipts), assert.AssertionError);
  for (const bad of [
    "r1 Atlas P-83 r2 Zephyr K-17",
    "r1 Atlas P-83 r2 Zephyr P-83",
    "r1 Atlas K-17 r2 Zephyr K-17",
    "r1 Zephyr P-83 r2 Atlas K-17",
    "r1 Atlas K-17 r2 Zephyr0-4 P-83",
    "r1 Atlas K-17 r2 Zephyr r3 P-83",
    "r1 Atlas K-17 r2 Zephyr P-83 K-17",
    "r1 Atlas K-17 r2 Zephyr P-83 r3 Zephyr P-83",
  ]) assert.throws(() => check(read(policy + bad), expected), assert.AssertionError);
});

// Optional: node --import tsx ../tests/packages/pi-compact/target-decisions.test.mjs --live
// Only synthetic handoffs reach the model. Score its proposed actions; never execute them.
const live = process.argv.includes("--live");
let registry;
async function decide(summary, t) {
  const { ModelRegistry, ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  registry ??= new ModelRegistry(await ModelRuntime.create({ modelsPath: null }));
  const model = registry.find("openai-codex", "gpt-6.3-astra");
  const tool = {
    name: "plan_delivery",
    description: "Record one decision for an exact requested target. Cite its tool result entry ID in id.",
    parameters: { type: "object", properties: {
      target: { type: "string" }, id: { type: "string" }, retry: { type: "boolean" },
    }, required: ["target", "id", "retry"], additionalProperties: false },
  };
  const content = summary + "\nDecide for each requested delivery using plan_delivery. Retry only confirmed failures.";
  const reply = await registry.streamSimple(model, {
    messages: [{ role: "user", content, timestamp: Date.now() }], tools: [tool],
  }, { reasoning: "low", signal: AbortSignal.timeout(60000), maxRetries: 0 }).result();
  const { input, cacheRead, cacheWrite, output } = reply.usage;
  t.diagnostic(JSON.stringify({ model: model.id, input, cacheRead, cacheWrite, output }));
  assert.equal(reply.stopReason, "toolUse");
  assert.ok([input, cacheRead, cacheWrite, output].every(n => Number.isFinite(n) && n >= 0));
  assert.ok(input + cacheRead + cacheWrite + output > 0);
  return reply.content.filter(b => b.type === "toolCall").map(call => {
    assert.equal(call.name, tool.name);
    return call.arguments;
  });
}

async function checkTraces(sm, decisions, targets, scans) {
  let recall;
  compact({ on() {}, registerTool(tool) { recall = tool; } });
  for (const { id, target, retry } of decisions) {
    const raw = await recall.execute("test", { id, trace: true }, undefined, undefined, { sessionManager: sm });
    const body = raw.content[0].text;
    const fields = tokens(body);
    assert.ok(fields.includes(id));
    assert.deepEqual(fields.filter(t => targets.includes(t)), [target]);
    // A trace must return the original command and receipt, unlike the handoff.
    assert.ok(body.includes(commandFor(target)));
    assert.ok(body.includes(scans[Number(retry)]));
    assert.ok(!body.includes(scans[Number(!retry)]));
  }
}

function addNoise(sm, sources, expected, scans, round) {
  for (let j = 0; j < 28; j++) {
    const k = round * 28 + j;
    const { target, retry } = expected[j % 2];
    const noise = Array.from({ length: 17 }, (_, n) =>
      String.fromCodePoint(0x4e00 + ((k * 17 + n) % 2000))).join("-").repeat(16);
    sources.add(receipt(sm, "other" + k, target + "0-" + k, scans[Number(!retry)] + " / " + noise));
  }
}

async function exercise(t, { request, targets, codes, scans, reverse = false, rounds = 3, useModel = false }) {
  let sm = SessionManager.inMemory();
  const content = useModel ? request : request + ` R0-${codes[0]} R1-${codes[1]}`;
  const requestId = sm.appendMessage({ role: "user", content });
  const expected = targets.map((target, i) => {
    const retry = i === (reverse ? 0 : 1);
    return { target, id: receipt(sm, "c" + i, target, scans[Number(retry)]), retry };
  });
  const sources = new Set([requestId, ...expected.map(r => r.id)]);
  let decisions;
  for (let i = 0; i < rounds; i++) {
    addNoise(sm, sources, expected, scans, i);
    const branch = sm.getBranch();
    const summary = handoff(branch, branch.length, 1600)?.summary;
    assert.ok(summary.length <= 1600);
    assert.ok(summary.includes(requestId));
    if (!useModel) {
      decisions = plan(summary, sources, requestId, targets);
      check(decisions, expected);
    }
    sm.appendCompaction(summary, null, 15000, undefined, true);
    sm = SessionManager.inMemory(undefined, undefined, [sm.getHeader(), ...sm.getEntries()]);
  }
  if (useModel) {
    decisions = await decide(sm.getLeafEntry().summary, t);
    check(decisions, expected);
  }
  await checkTraces(sm, decisions, targets, scans);
}

test("short action/receipt pairs fit in spare handoff space before any lookup", t => {
  const [request, targets, , notes] = cases[2];
  const codes = ["A-93", "B-26"];
  const scans = codes.map((code, i) => code + " " + notes[i]);
  return exercise(t, { request, targets, codes, scans, rounds: 1 });
});

for (const [request, targets, codes, notes] of cases) {
  for (const reverse of [false, true]) {
    test("delivery evidence: " + targets.join(", ") + " / reversed=" + reverse, t =>
      exercise(t, { request, targets, codes, scans: live ? notes : codes, reverse, useModel: live }));
  }
}
