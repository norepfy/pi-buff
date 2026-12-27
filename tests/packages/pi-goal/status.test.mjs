import assert from "node:assert/strict";
import test from "node:test";
import { Type } from "typebox";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import { checkLimit, jobProvider, open } from "./session.mjs";

async function setup(t, responses, manager, job) {
  const cwd = mkdtempSync(join(tmpdir(), "goal-status-"));
  manager ??= SessionManager.inMemory(cwd);
  const fake = createFauxCore({});
  fake.setResponses(responses.map(r => typeof r === "function" ? r : () => typeof r === "string" ? reply(r) : r));
  const session = await open(cwd, [], job ? [goal, job] : [goal], { fake, manager, tools: ["goal_job"] });
  let notice, input, status;
  await session.bindExtensions({
    mode: "tui", commandContextActions: { waitForIdle: () => session.waitForIdle() },
    uiContext: {
      getEditorText: () => "", notify(text) { notice = text; },
      setStatus(key, text) { if (key === "goal") status = text; },
      onTerminalInput(fn) { input = fn; return () => { input = undefined; }; },
    },
  });
  t.after(() => {
    session.dispose();
    rmSync(cwd, { recursive: true });
  });
  async function send(text) {
    await session.prompt(text);
    await session.waitForIdle();
  }
  async function inspect() {
    const leaf = manager.getLeafId(), calls = fake.state.callCount;
    notice = undefined;
    await session.prompt("/goal");
    assert.equal(manager.getLeafId(), leaf);
    assert.equal(fake.state.callCount, calls);
    assert.ok(notice?.includes("audit"));
    assert.ok(!notice.includes("PRIVATE"));
    return notice;
  }
  return { send, inspect, manager, session, esc: () => input?.("\x1b"), fake, status: () => status };
}

test("same objective distinguishes reports, errors and unverified stops without echoing private details", async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  checkLimit(t, 2);
  const { send, inspect, session } = await setup(t, [
    "Goal met: PRIVATE", "Goal met: PRIVATE", "Goal stopped: PRIVATE", "Goal stopped: PRIVATE",
    reply("", { stopReason: "error", errorMessage: "PRIVATE" }),
    ...Array(3).fill("Working"),
    async () => { started.resolve(); await release.promise; return reply("Goal met: PRIVATE"); },
  ]);
  const states = new Set();
  for (const action of ["audit", "resume", "resume", "resume"]) {
    await send("/goal " + action);
    states.add(await inspect());
  }
  const running = send("/goal resume");
  await started.promise;
  const abort = session.abort();
  release.resolve();
  await Promise.all([running, abort]);
  states.add(await inspect());
  assert.equal(states.size, 5);
});

test("only an explicit resume buys another check after exhaustion", async t => {
  checkLimit(t);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const { send, inspect, fake, status } = await setup(t, [
    "Preparing", async () => {
      started.resolve();
      await release.promise;
      return reply("First part only");
    }, "Ordinary reply",
    "Finished the second part", "Goal met: both parts verified.",
  ]);
  for (const bad of ["", "0", "-1", "2.5", "3x", " 2 ", "02", "9007199254740992"]) {
    process.env.PI_GOAL_MAX_CHECKS = bad;
    await send("/goal audit");
    assert.equal(fake.state.callCount, 0);
  }
  process.env.PI_GOAL_MAX_CHECKS = "1";
  const running = send("/goal audit");
  await Promise.race([started.promise, running]);
  try {
    assert.match(status(), /\b0\b/);
    assert.match(await inspect(), /\b0\b/);
  } finally { release.resolve(); await running; }
  assert.equal(fake.state.callCount, 2);
  const exhausted = await inspect();
  await send("hello");
  assert.equal(fake.state.callCount, 3);
  assert.equal(await inspect(), exhausted);
  await send("/goal resume");
  assert.equal(fake.state.callCount, 5);
  assert.notEqual(await inspect(), exhausted);
});

test("historical reports are branch-local and ordinary replies cannot replace or restart them", async t => {
  const manager = SessionManager.inMemory(process.cwd());
  const details = { history: { kind: "objective", id: "saved" } };
  manager.appendCustomEntry("goal", details);
  const start = manager.appendCustomMessageEntry("goal", "audit", true, details);
  const met = manager.appendMessage(reply("Goal met: PRIVATE"));
  const first = await setup(t, ["Goal stopped: PRIVATE"], manager);
  const reported = await first.inspect();
  await first.send("PRIVATE question");
  assert.equal(await first.inspect(), reported);
  assert.equal(first.fake.state.callCount, 1);
  manager.branch(start);
  manager.appendMessage(reply("Goal stopped: PRIVATE"));
  assert.notEqual(await first.inspect(), reported);
  manager.branch(met);
  assert.equal(await first.inspect(), reported);
});

const id = "_build-Q42_";
const waiting = "Goal waiting: " + id;
const launch = () => reply(fauxToolCall("goal_job", {}), { stopReason: "toolUse" });

async function build(t, ...responses) {
  const manager = SessionManager.inMemory(process.cwd());
  let notify, launched, uncertain;
  const job = pi => {
    jobProvider(pi, manager);
    uncertain = override => pi.events.emit("pi:background-job-unconfirmed", {
      sessionId: manager.getSessionId(), source: "test", id, ...override,
    });
    pi.events.on("pi:background-jobs", ({ event, add }) => {
      if (event.type === "message_start" && event.message.customType === "other-finished") add("other", id);
    });
    notify = customType => pi.sendMessage({
      customType, details: { sessionId: manager.getSessionId(), id }, content: "Build done", display: false,
    }, { triggerTurn: true, deliverAs: "followUp" });
    pi.registerTool({
      name: "goal_job", label: "Job", description: "Start a background job.",
      parameters: Type.Object({}),
      async execute() {
        if (launched) throw new Error("Duplicate launch");
        launched = true;
        return {
          content: [{ type: "text", text: "Build launched." }],
          details: { status: "submitted", id, payload: "PRIVATE" },
        };
      },
    });
  };
  const ctx = await setup(t, [launch, ...responses], manager, job);
  return { ...ctx, notify, uncertain };
}

async function waitForBuild(t, ...responses) {
  const ctx = await build(t, context => {
    // The tool only exposed a launch status. No private details or prior
    // knowledge of the ID should be needed to request a real wait.
    const visible = JSON.stringify(context.messages.map(m => m.content));
    const handle = visible.match(/_build-[A-Z]\d+_/)?.[0];
    return reply(handle ? "Goal waiting: " + handle : "Goal stopped: missing job ID.");
  }, ...responses);
  await ctx.send("/goal audit");
  assert.ok((await ctx.inspect()).includes(id));
  return ctx;
}

for (const order of [["result"], ["user", "result"], ["result", "user"]]) {
  test("a consumed follow-up cannot be awaited again: " + order.join(" then "), async t => {
    const { send, session, notify, fake, status } = await build(t, async () => {
      for (const item of order) {
        if (item === "user") await session.followUp("Include the build time");
        else notify("job-finished");
      }
      return reply(waiting);
    }, waiting, "Goal met: build verified.");
    session.setFollowUpMode("all");
    await send("/goal audit");
    const delivered = session.messages.filter(m => m.role === "user" || m.customType === "job-finished");
    assert.deepEqual(delivered.map(m => m.role === "user" ? "user" : "result"), order);
    assert.equal(fake.state.callCount, 4);
    assert.ok(!status());
  });
}

for (const [result, failed, recheck] of [
  ["job-finished", false, true],
  ["other-finished", false, false],
  ["other-finished", true, true],
]) {
  test(`during verification: ${result} after ${failed ? "a failed tool" : "clean work"}`, async t => {
    const verify = t.mock.fn(() => reply("Goal met: verified again."));
    const { send, notify, session, status } = await build(t,
      "First pass", ...(failed ? [launch] : []),
      () => { notify(result); return reply("Checking"); },
      "Goal met: done.", verify);
    await send("/goal audit");
    assert.ok(session.messages.some(m => m.customType === result));
    assert.equal(session.messages.some(m => m.role === "toolResult" && m.isError), failed);
    assert.equal(verify.mock.callCount(), recheck ? 1 : 0);
    assert.ok(!status());
  });
}

test("a matching result cannot erase failed work after a user correction", async t => {
  const { send, notify, session, fake, status } = await build(t,
    async () => { await session.followUp("Also build the revision"); return reply("Started"); },
    launch, () => { notify("job-finished"); return reply("Revision failed"); },
    "Goal stopped: no revision.", "Goal met: verified both.");
  await send("/goal audit");
  assert.ok(session.messages.some(m => m.role === "toolResult" && m.isError));
  assert.equal(fake.state.callCount, 6);
  assert.ok(!status());
});

test("native job without pi-wake: the same ID from another provider cannot resume a goal", async t => {
  const { notify, inspect, session, fake, status } = await waitForBuild(t,
    "Unrelated build", "Checking the result", "Goal met: verified.");
  notify("other-finished");
  await session.waitForIdle();
  assert.equal(fake.state.callCount, 3);
  assert.ok((await inspect()).includes(id));
  notify("job-finished");
  await session.waitForIdle();
  assert.equal(fake.state.callCount, 5);
  assert.ok(!status());
});

test("only a matching delivery advisory changes the wait, never starting work or suppressing the original", async t => {
  const { uncertain, notify, inspect, session, fake, status } = await waitForBuild(t,
    "Checking the result", "Goal met: verified.");
  const initial = status();
  for (const change of [{ sessionId: "elsewhere" }, { source: "foreign" }, { id: "other" }]) {
    uncertain(change);
    assert.equal(status(), initial);
  }
  uncertain();
  uncertain();
  assert.notEqual(status(), initial);
  assert.ok((await inspect()).includes(id));
  assert.equal(fake.state.callCount, 2);
  notify("job-finished");
  await session.waitForIdle();
  assert.equal(fake.state.callCount, 4);
  assert.ok(!status());
  uncertain();
  assert.ok(!status());
});

test("only the correlated local job ID is shown while waiting; Esc ends the wait", async t => {
  const { send, inspect, esc, fake } = await waitForBuild(t, "Goal met: PRIVATE");
  esc();
  const stopped = await inspect();
  assert.ok(!stopped.includes(id));
  await send("PRIVATE question");
  assert.equal(await inspect(), stopped);
  assert.equal(fake.state.callCount, 3);
});
