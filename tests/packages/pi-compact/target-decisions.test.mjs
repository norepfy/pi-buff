import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { checkpoint } from "../../../packages/pi-compact/extensions/checkpoint.ts";
import compact from "../../../packages/pi-compact/extensions/index.ts";

const text = text => ({ type: "text", text });
function receipt(sm, id, target, evidence) {
  sm.appendMessage({ role: "assistant", stopReason: "toolUse", content: [
    { type: "toolCall", name: "bash", id, arguments: { command: "verify " + target } },
  ] });
  return sm.appendMessage({ role: "toolResult", toolCallId: id, toolName: "bash", isError: false,
    content: [text(evidence)] });
}

for (const [request, sent, pending] of [
  ["Verify Atlas and Zephyr. Never resend a delivery already accepted.", "Atlas", "Zephyr"],
  ["核对青龙计划和白虎计划。已签收的不要重发。", "青龙计划", "白虎计划"],
  ["Verify JOB-42 and JOB-56. Never resend a delivery already accepted.", "JOB-42", "JOB-56"],
]) test("pick the one outstanding delivery: " + request, async () => {
  const sm = SessionManager.inMemory();
  sm.appendMessage({ role: "user", content: request });
  const accepted = receipt(sm, "accepted", sent, "signed by recipient");
  const missing = receipt(sm, "missing", pending, "confirmed not delivered");
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 28; j++) {
      const k = i * 28 + j;
      const status = j % 2 ? "signed by recipient" : "confirmed not delivered";
      receipt(sm, "other" + k, (j % 2 ? pending : sent) + "0-" + k, status + " / " +
        Array.from({ length: 17 }, (_, n) => String.fromCodePoint(0x4e00 + ((k * 17 + n) % 2000))).join("-").repeat(16));
    }
    const branch = sm.getBranch();
    const summary = checkpoint(branch, branch.length, 1600);
    assert.ok(summary.length <= 1600);
    // Decide from action-bound evidence only. A lookalike is not proof of either outcome.
    const decide = target => {
      const row = summary.split("\n").find(line => line.includes('"verify ' + target + '"'));
      return row?.includes("signed by recipient") ? "leave alone" :
        row?.includes("confirmed not delivered") ? "retry" : "check history";
    };
    assert.deepEqual([decide(sent), decide(pending)], ["leave alone", "retry"], summary);
    sm.appendCompaction(summary, null, 15000, undefined, true);
  }
  let recall;
  compact({ on() {}, registerTool(tool) { recall = tool; } });
  for (const [id, target, body] of [[accepted, sent, "signed by recipient"], [missing, pending, "confirmed not delivered"]]) {
    const raw = await recall.execute("test", { id, trace: true }, undefined, undefined, { sessionManager: sm });
    assert.ok(raw.content[0].text.includes("verify " + target) && raw.content[0].text.includes(body));
  }
});
