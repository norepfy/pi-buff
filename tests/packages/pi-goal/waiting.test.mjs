import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall as call } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import wake from "../../../packages/pi-wake/extensions/index.ts";
import { open } from "./session.mjs";

const job = "11223344556677889900aabbccddeeff";
const receipt = JSON.stringify({ status: "submitted", wake: true, wakeId: job });
const shell = command => () => reply(call("bash", { command }), { stopReason: "toolUse" });
const submit = shell("printf '%s\\n' 'receipt=example' '" + receipt + "'");

async function setup(t, script, { before = [], extensions = [goal, wake] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pi-goal-events-"));
  const manager = SessionManager.inMemory(dir);
  const env = { PI_WAKE_ROOT: join(dir, "pi-wake"), PI_SESSION_ID: manager.getSessionId() };
  for (const [name, value] of Object.entries(env)) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let poll, status;
  const fake = createFauxCore({});
  const calls = [];
  fake.setResponses(script.map(step => context => {
    calls.push({ active: !!status, messages: context.messages });
    return typeof step === "function" ? step(context) : reply(step);
  }));
  const session = await open(dir, [], [...before, ...extensions], { manager, fake, tools: ["bash", "write", "goal_*"] });
  t.after(async () => {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
  });
  const clock = t.mock.method(globalThis, "setInterval", fn => { poll = fn; return { unref() {} }; });
  await session.bindExtensions({ mode: "tui", commandContextActions: { waitForIdle: () => session.waitForIdle() },
    uiContext: {
      getEditorText: () => "", notify() {}, setStatus(k, value) { if (k === "goal") status = value; },
      onTerminalInput() { return () => {}; },
    },
  });
  clock.mock.restore();
  const send = async text => { await session.prompt(text); await session.waitForIdle(); };
  const inbox = join(dir, "pi-wake", "inbox", manager.getSessionId());
  let now = Date.now();
  const deliver = async key => {
    mkdirSync(inbox, { recursive: true });
    for (const id of [key].flat()) {
      writeFileSync(join(inbox, id + ".json"), JSON.stringify({
        source: id, kind: "exit_0", count: 1, time: Math.floor(now / 1000),
      }));
    }
    // Advance past pi-wake's inbox cooldown without changing the model turn's clock.
    now += 10_000;
    const tick = t.mock.method(Date, "now", () => now);
    try { await poll(); } finally { tick.mock.restore(); }
    await session.waitForIdle();
  };
  return { dir, send, session, manager, calls, deliver, poll, active: () => !!status };
}

for (const queue of ["steer", "followUp"]) {
  test(queue + " queued before settlement reaches the model without a spurious turn", async t => {
    let sent = false;
    const enqueue = pi => pi.on("agent_before_settle", async () => {
      if (sent) return;
      sent = true;
      await session[queue]("stop now");
    });
    const { send, calls, session, active } = await setup(t, [
      "Still working", "request withdrawn.", "Extra work",
    ], { before: [enqueue] });
    await send("/goal verify inventory");
    assert.ok(calls[1].messages.some(m => m.role === "user" && JSON.stringify(m.content).includes("stop now")));
    assert.equal(calls.length, 2);
    assert.equal(active(), false);
  });
}

for (const channel of ["steer", "followUp"]) {
  test(channel + " after a launch receipt prevents a stale write", { timeout: 5000 }, async t => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const { send, session, dir, active } = await setup(t, [
      submit,
      async () => { entered.resolve(); await release.promise; return reply(
        call("write", { path: "release", content: "stale" }), { stopReason: "toolUse" });
      },
      "user withdrew permission.",
    ]);
    const work = send("/goal launch a review and prepare the release");
    await Promise.race([entered.promise, work]);
    try { await session[channel]("Stop now. Do not write anything."); }
    finally { release.resolve(); await work; }
    assert.equal(existsSync(join(dir, "release")), false);
    assert.equal(active(), false);
    assert.ok(session.messages.some(m => m.role === "user" && JSON.stringify(m.content).includes("Stop now")));
  });
}

test("the requested file, not an outstanding receipt, decides when to finish", async t => {
  const { send, active, dir, calls, deliver } = await setup(t, [
    submit, shell("echo delivered > result"), "saved", "Noted",
  ]);
  await send("/goal start the optional review and save the file; no need to wait for the review");
  assert.equal(readFileSync(join(dir, "result"), "utf8"), "delivered\n");
  assert.equal(active(), false);
  await deliver(job);
  assert.equal(calls.length, 4);
  assert.equal(calls.at(-1).active, false);
});

test("Pi keeps all 40 native tool steps even with identical acknowledgments", async t => {
  const step = shell("echo x >> backlog; echo ok");
  const { send, dir, active } = await setup(t, [...Array(40).fill(step), "Saved all batches."]);
  await send("/goal append 40 batches to backlog");
  assert.equal(readFileSync(join(dir, "backlog"), "utf8"), "x\n".repeat(40));
  assert.equal(active(), false);
});

test("a recurring diagnostic failure must not stop batches that are still delivering", async t => {
  const sample = shell("exit 2"), save = shell("echo x >> backlog");
  const { send, dir } = await setup(t, [
    ...Array.from({ length: 5 }, () => [sample, save]).flat(), "Five results verified.",
  ]);
  await send("/goal record five negative-test batches");
  assert.equal(readFileSync(join(dir, "backlog"), "utf8"), "x\n".repeat(5));
});

for (const [first, second] of [[goal, wake], [wake, goal]]) {
  test("only the provider triggers a new turn; late results do not reopen old work: " +
    (first === goal ? "goal first" : "wake first"), async t => {
    const { send, session, active, calls, deliver, dir } = await setup(t, [
      submit, "external dependency.",
      "Progress", "Noted", "saved.", "Late notice",
    ], { extensions: [first, second] });
    await send("/goal ask for review");
    assert.ok(!active());
    assert.equal(calls.length, 2);
    await deliver("unrelated");
    await send("/goal clear");
    await deliver(job);
    await send("/goal make a new plan");
    await deliver(["other", "one-more"]);
    assert.deepEqual(calls.map(c => c.active), [true, true, false, false, true, false]);
    assert.equal(session.messages.filter(m => m.customType === "pi-wake").length, 3);
    assert.ok(!active());
  });
}

test("a real background job survives a project cache override and completes a dependent file", async t => {
  const wakeCLI = resolve(import.meta.dirname, "../../../packages/pi-wake/skills/pi-wake/scripts/pi-wake");
  const { dir, send, calls, active, manager, poll, session } = await setup(t, [
    shell(`XDG_CACHE_HOME="$PWD/project-cache" "${wakeCLI}" watch --background --label inventory -- sh -c 'printf 72 > count'`),
    ctx => {
      const result = JSON.parse(ctx.messages.findLast(m => m.role === "toolResult").content[0].text);
      assert.equal(result.status, "started");
      return reply("the count is not available yet.");
    },
    ctx => {
      const history = JSON.stringify(ctx.messages);
      assert.ok(history.includes("verify inventory") && history.includes("inventory:"));
      return shell("cp count verified")();
    },
    "verified.",
  ]);
  await send("/goal verify inventory");
  assert.ok(!active());
  assert.equal(calls.length, 2);
  assert.equal(existsSync(join(dir, "verified")), false);
  const inbox = join(dir, "pi-wake", "inbox", manager.getSessionId());
  for (let i = 0; i < 100 && !existsSync(inbox); i++) await new Promise(r => setTimeout(r, 20));
  assert.ok(existsSync(inbox), "the event reached the listener's queue");
  assert.ok(!existsSync(join(dir, "project-cache", "pi-wake")));
  await poll();
  await session.waitForIdle();
  assert.equal(readFileSync(join(dir, "verified"), "utf8"), "72");
  assert.deepEqual(calls.map(c => c.active), [true, true, false, false]);
  assert.equal(active(), false);
});
