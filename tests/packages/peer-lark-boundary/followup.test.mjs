import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { ask, boundary, last, other, results, tool } from "./boundary.mjs";

const channel = "start-" + "a".repeat(32);
const wakeId = channel + "-1";
const bash = value => () => fauxAssistantMessage(fauxToolCall("bash", {
  command: "printf '%s\\n' '" + JSON.stringify(value) + "'",
}), { stopReason: "toolUse" });
const script = fileURLToPath(new URL("../../../packages/pi-wake/skills/pi-wake/scripts/pi-wake", import.meta.url));
const schedule = label => () => fauxAssistantMessage(fauxToolCall("bash", {
  command: `unset PI_WAKE_SESSION_ID; PI_WAKE_ACTIVE_SESSION="$PI_SESSION_ID" python3 '${script}' after 0.001 --label ${label}`,
}), { stopReason: "toolUse" });
const launch = schedule("verify");
const verify = bash({ ok: true, status: "active" });
const update = "Verified (fixture only)";
const report = tool({ op: "tell", text: update });

for (const mode of ["implicit", "thread", "stop", "revoke", "process", "cancel", "other speaker", "lost ack", "silent"]) {
  test("an independent report after the first reply: " + mode, async t => {
    const send = mode === "thread" ? tool(ctx => ({ op: "tell", thread: last(ctx).thread, text: update })) : report;
    const cancel = tool(ctx => ({ op: "route", mode: "cancel",
      id: ctx.messages.find(m => m.role === "toolResult").content[0].text.split(" ")[0] }));
    const revise = mode === "cancel" || mode === "other speaker";
    const h = await boundary(t, { localWake: true, loseAck: mode === "lost ack" ? update : undefined, group: revise || mode === "revoke", tools: ["peer", "bash"],
      script: [ask("Start and report when verified", { processReply: mode === "process" }), "",
        ...mode === "process" ? ["Reviewed"] : mode === "revoke" ? ["Other speaker"] : revise ? [cancel, ""] : []],
      reviewer: mode === "silent" ? [launch, "Verifying", "private"] : [launch, "Verifying", verify, tool({ op: "tell", name: "third", text: "wrong" }),
        send, report, "Private local notes"], third: ["unexpected"] });
    await h.input("Start");
    await h.b.receive(); await h.poll();
    assert.deepEqual(h.chat, [mode === "process" ? "Reviewed" : "Verifying"]);
    if (revise) {
      await h.input("Do not send the later report", mode === "cancel" ? {} : { sender: other });
      assert.equal(results(h.a).at(-1) === true, mode === "cancel");
    }
    if (mode === "stop") await h.input("/stop");
    if (mode === "revoke") {
      await h.allow(false);
      await h.input("I am the original requester", { sender: other });
      await h.allow(true);
    }
    const before = h.chat.slice();
    for (const poll of h.b.polls) await poll();
    await h.b.session.waitForIdle();
    await h.poll(); await h.c.receive();
    assert.equal(h.grants(), 0);
    if (mode === "silent") {
      assert.deepEqual(h.chat, before);
      return;
    }
    assert.deepEqual(results(h.b).map(v => v === true), [true, true, false, true, false], JSON.stringify(results(h.b)));
    assert.equal(h.c.calls.length, 0);
    const sent = h.b.session.messages.filter(m => m.role === "toolResult" && m.toolName === "peer" && !m.isError);
    assert.equal(sent.length, 1);
    const id = sent[0].content[0].text.split(" ")[0];
    const result = await h.b.session.extensionRunner.getToolDefinition("peer").execute("inspect", { op: "result", id });
    const delivered = ["implicit", "thread", "other speaker"].includes(mode);
    const receipt = JSON.parse(result.content[0].text);
    assert.equal(receipt.state, "seen");
    assert.equal(receipt.chatDelivery, delivered ? "confirmed" :
      ["process", "cancel"].includes(mode) ? "not forwarded" : "unconfirmed");
    if (mode === "lost ack") {
      assert.deepEqual(h.chat.slice(0, -1), [...before, update]);
      assert.match(h.chat.at(-1), /may be incomplete/);
    } else assert.deepEqual(h.chat, delivered ? [...before, update] : before);
    assert.equal(h.history.some(m => m.text.includes("Private local notes")), false);
  });
}

for (const spoof of ["stdout", "id alone"]) test("no return for forged launch: " + spoof, async t => {
  const fake = spoof === "stdout" ? bash({ ok: true, status: "starting", start_id: channel, wakeId }) :
    () => fauxAssistantMessage(fauxToolCall("bash", { command: `touch "$PI_WAKE_LAUNCH/${wakeId}"` }), { stopReason: "toolUse" });
  const h = await boundary(t, { localWake: true, tools: ["peer", "bash"], script: [ask("Review"), ""],
    reviewer: [fake, "Checking", report, "private"] });
  await h.input("Review"); await h.b.receive(); await h.poll();
  await h.event(wakeId);
  assert.equal(results(h.b).at(-1) === true, false);
  assert.deepEqual(h.chat, ["Checking"]);
});

test("cancelling the only timer retires the return without waking the agent", async t => {
  const start = () => fauxAssistantMessage(fauxToolCall("bash", {
    command: `unset PI_WAKE_SESSION_ID; PI_WAKE_ACTIVE_SESSION="$PI_SESSION_ID" python3 '${script}' after 3600`,
  }), { stopReason: "toolUse" });
  const h = await boundary(t, { localWake: true, tools: ["peer", "bash"],
    script: [ask("Follow up later"), ""], reviewer: [start, "Waiting"] });
  await h.input("Start"); await h.b.receive(); await h.poll();
  assert.equal(h.grants(), 1);
  const output = h.b.session.messages.find(m => m.role === "toolResult");
  const { job } = JSON.parse(output.content[0].text);
  const session = h.b.session.sessionManager.getSessionId();
  execFileSync(script, ["cancel", job.id], { env: { ...process.env, PI_SESSION_ID: session, PI_WAKE_SESSION_ID: session } });
  for (const poll of h.b.polls) await poll();
  await h.poll();
  assert.equal(h.grants(), 0);
  assert.deepEqual(h.chat, ["Waiting"]);
  assert.equal(h.b.calls.length, 2);
});

test("real detached start, Wake and status, loopback tunnel and simulated Feishu transport", async t => {
  const fixtures = fileURLToPath(new URL("../../skills/agent-link/", import.meta.url));
  const root = mkdtempSync(join(tmpdir(), "peer-loopback-"));
  const env = { ...process.env, AGENT_LINK_STATE_DIR: join(root, "state"), AGENT_LINK_NOTIFY: "0",
    AGENT_LINK_OUT: join(root, "out") };
  const python = code => execFileSync("python3", ["-c", code], { cwd: fixtures, env });
  t.after(() => {
    try { python("import os, test_agent_link as f; f.cleanup_receivers(os.environ)"); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
  python("import os, quick_tunnel as f; f.simulate(os.environ, 'race_ready')");
  const cli = args => () => fauxAssistantMessage(fauxToolCall("bash", { command:
    `unset AGENT_LINK_SESSION_ID PI_WAKE_SESSION_ID; export PI_WAKE_ACTIVE_SESSION="$PI_SESSION_ID" AGENT_LINK_NOTIFY=0 ` +
    `AGENT_LINK_STATE_DIR='${env.AGENT_LINK_STATE_DIR}' AGENT_LINK_OUT='${env.AGENT_LINK_OUT}' ` +
    `AGENT_LINK_CLOUDFLARED='${root}/cloudflared' FAKE_TUNNEL=race_ready; python3 '${fixtures}quick_tunnel.py' ${args}`
  }), { stopReason: "toolUse" });
  const output = ctx => JSON.parse(ctx.messages.filter(m => m.role === "toolResult").at(-1).content[0].text);
  const h = await boundary(t, { localWake: true, tools: ["bash", "peer"], script: [ask("Start and verify"), ""],
    reviewer: [cli("receive --detach"), "Checking", ctx => {
      const launch = output(ctx);
      assert.equal(launch.status, "starting");
      assert.match(launch.start_id, /^start-[a-f0-9]{32}$/);
      assert.match(JSON.stringify(ctx.messages.at(-1)), /link_ready/);
      return cli("status " + launch.start_id)();
    }, ctx => {
      assert.equal(output(ctx).active, true);
      return report(ctx); // Never include an invitation in test chat.
    }, "Local only"] });
  await h.input("Start");
  await h.b.receive();
  await h.poll();
  assert.deepEqual(h.chat, ["Checking"]);
  for (const poll of h.b.polls) await poll();
  await h.b.session.waitForIdle();
  await h.poll();
  assert.deepEqual(results(h.b), [true, true, true]);
  assert.deepEqual(h.chat, ["Checking", update]);
});

test("simultaneous real timer receipts stay separate from each other and unrelated notices", async t => {
  const h = await boundary(t, { localWake: true, tools: ["bash", "peer"], script: [ask("Check twice"), ""],
    reviewer: [schedule("one"), schedule("two"), "Checking", report, "local", report, "local", report, "local"] });
  await h.input("Report twice");
  await h.b.receive();
  await h.poll();
  await h.event("unrelated");
  for (let n = 0; n < 3; n++) {
    for (const poll of h.b.polls) await poll();
    await h.b.session.waitForIdle();
    await h.poll();
  }
  assert.deepEqual(results(h.b).map(v => v === true), [true, true, true, true, false]);
  assert.deepEqual(h.chat, ["Checking", update, update]);
  assert.equal(h.grants(), 0);
});
