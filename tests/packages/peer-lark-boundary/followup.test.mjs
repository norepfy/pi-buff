import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { ask, boundary, other, results, tool } from "./boundary.mjs";

const script = fileURLToPath(new URL("../../../packages/pi-wake/skills/pi-wake/scripts/pi-wake", import.meta.url));
test("a local timer allows the requested Peer report without auto-forwarding to Lark", async t => {
  const h = await boundary(t, {localWake:true, tools:["peer","bash"], script:[ask("Notify third when ready"), ""],
    reviewer:[timer("after"), "local", tool({op:"send",name:"third",text:"Ready"}), "Local"], third:["Noted"]});
  await h.input("Ask");
  await h.b.receive(); await h.poll();
  advance(t, h.b);
  for (const poll of h.b.polls) await poll();
  await h.b.session.waitForIdle();
  await h.c.receive(); await h.poll();
  assert.equal(results(h.b).at(-1), true);
  assert.match(JSON.stringify(h.c.calls[0].messages), /Ready/);
  assert.deepEqual(h.chat, ["Turn ended."]);
});

for (const revoked of [false, true]) test("a bound timer must recheck the original Peer authority; revoked=" + revoked, async t => {
  const h = await boundary(t, {group:true, tools:["peer","bash"], reviewer:["Received"],
    script:[timer("after"), "Scheduled", "Noted", ask("Build ready"), "Private"]});
  await h.input("Notify reviewer when ready");
  if (revoked) await h.allow(false);
  await h.input("New request", {sender:other});
  if (revoked) await h.allow(true);
  advance(t, h.a);
  await h.poll(); await h.b.receive();
  assert.equal(results(h.a).at(-1) === true, !revoked);
  assert.equal(h.b.calls.length, revoked ? 0 : 1);
  assert.deepEqual(h.chat, ["Scheduled","Noted"]);
});

// Real CLI receipts, sessions, mailbox and worker IPC. Advance only the wall
// clock used to select due timers; never depend on a one-second sleep.
const timer = command => () => fauxAssistantMessage(fauxToolCall("bash", {
  command: `unset PI_WAKE_SESSION_ID; PI_WAKE_ACTIVE_SESSION="$PI_SESSION_ID" python3 '${script}' ${command} 3600`,
}), { stopReason: "toolUse" });
const chatReport = (text, to = "oc_group") => () => fauxAssistantMessage(fauxToolCall("lark_send", { to, text }), { stopReason: "toolUse" });
function advance(t, client) {
  const {job} = JSON.parse(client.session.messages.find(m => m.role === "toolResult").content[0].text);
  let now = job.due;
  t.mock.method(Date, "now", () => now);
  return () => { now += job.interval; };
}

for (const mode of ["live", "startup", "stop", "revoke", "revoke and restore", "unrelated", "lost ack"]) {
  test("explicit background send respects source revocation without a reserved send token: " + mode, async t => {
    const rejected = mode.startsWith("revoke");
    const h = await boundary(t, { group:true, tools:["peer", "bash", "lark_send"], reviewer:[],
      reverse: mode === "startup",
      extra: mode === "startup" ? [pi => pi.on("before_agent_start", () => ({
        message: { customType: "memory", content: "startup reference", display: false },
      }))] : [],
      loseAck: mode === "lost ack" ? "Old result" : undefined,
      script:[timer("after"), "Scheduled", "New answer",
        ...mode === "unrelated" ? ["Unrelated event"] : [],
        chatReport("Old result"), "Private"] });
    await h.input("Tell me when this finishes");
    if (mode === "stop") await h.input("/stop");
    if (mode.startsWith("revoke")) await h.allow(false);
    await h.input("Unrelated question", {sender:other});
    if (mode === "revoke and restore") await h.allow(true);
    if (mode === "unrelated") await h.event("other");
    const before = h.chat.slice();
    advance(t, h.a);
    await h.poll();
    assert.deepEqual(h.chat, rejected ? before : [...before, "Old result"]);
    assert.equal(h.history.some(e => e.text === "Unrelated event" || e.text === "Private"), false);
    assert.equal(h.history.filter(e => e.text === "Old result").length, rejected ? 0 : 1);
    assert.deepEqual(results(h.a).slice(-1).map(x => x === true), [!rejected && mode !== "lost ack"]);
  });
}

test("one private return per real repeating chat timer tick", async t => {
  const send = text => chatReport(text, "oc_private");
  const work = [timer("every"), "Scheduled", send("first"), "private",
    send("second"), "private", send("stopped"), "private"];
  const script = [...work.slice(0, -2), "Fresh", ...work.slice(-2)];
  const h = await boundary(t, { tools: ["peer", "bash", "lark_send"], script, reviewer: [] });
  await h.input("Report every hour");
  const target = h.a;
  const poll = () => h.poll();
  await poll();
  const next = advance(t, target);
  await poll(); await poll();
  assert.deepEqual(h.chat, ["Scheduled","first"]);
  next(); await poll();
  assert.deepEqual(h.chat, ["Scheduled","first","second"]);
  assert.deepEqual(results(target).map(v=>v===true), [true,true,true]);
  await h.input("/stop"); await h.input("Fresh question");
  const before = h.chat.slice();
  next(); await poll();
  assert.deepEqual(h.chat, [...before, "stopped"]);
});
