import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { ask, boundary, results, tool } from "./boundary.mjs";

const script = fileURLToPath(new URL("../../../packages/pi-wake/skills/pi-wake/scripts/pi-wake", import.meta.url));
test("a wake does not authorize a new send", async t => {
  const h = await boundary(t, {localWake:true, tools:["peer","bash"], script:[ask("Check"), ""],
    reviewer:[timer("after"), "local", tool({op:"send",name:"third",text:"Private"}), "Local"]});
  await h.input("Ask");
  await h.b.receive(); await h.poll();
  assert.equal(h.grants(), 0);
  advance(t, h.b);
  for (const poll of h.b.polls) await poll();
  await h.b.session.waitForIdle();
  await h.poll();
  assert.equal(results(h.b).at(-1) === true, false);
  assert.deepEqual(h.chat, []);
});

// Real CLI receipts, sessions, mailbox and worker IPC. Advance only the wall
// clock used to select due timers; never depend on a one-second sleep.
const timer = command => () => fauxAssistantMessage(fauxToolCall("bash", {
  command: `unset PI_WAKE_SESSION_ID; PI_WAKE_ACTIVE_SESSION="$PI_SESSION_ID" python3 '${script}' ${command} 3600`,
}), { stopReason: "toolUse" });
function advance(t, client) {
  const {job} = JSON.parse(client.session.messages.find(m => m.role === "toolResult").content[0].text);
  let now = job.due;
  t.mock.method(Date, "now", () => now);
  return () => { now += job.interval; };
}
