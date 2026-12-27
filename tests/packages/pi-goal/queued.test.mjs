import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import { checkLimit, jobProvider, open } from "./session.mjs";

const objective = "audit the green build";
const job = "review-42";
const checked = ["Goal met: done.", "Goal met: verified."];

async function busy(t, { prior, queue, interleave } = {}) {
  checkLimit(t);
  const cwd = mkdtempSync(join(tmpdir(), "goal-queued-"));
  const manager = SessionManager.inMemory(cwd);
  let emit, input, notification, choices = 0;
  const provider = pi => {
    emit = pi.sendMessage;
    jobProvider(pi, manager);
    pi.registerTool({
      name: "goal_job", label: "Job", description: "Submit review.", parameters: Type.Object({}),
      async execute() {
        return { content: [{ type: "text", text: "Submitted" }], details: { status: "submitted", id: job } };
      },
    });
  };
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const fake = createFauxCore({});
  const calls = [];
  const previous = prior === "waiting" ? [
    () => reply(fauxToolCall("goal_job", {}), { stopReason: "toolUse" }), "Goal waiting: " + job,
  ] : prior ? checked : [];
  fake.setResponses([
    ...previous,
    async options => {
      entered.resolve(options.signal);
      await release.promise;
      return reply("Ordinary answer");
    },
    ...(queue ? ["Correction received"] : []),
    ...(interleave ? [interleave] : []),
    ...checked, "Unrelated reply", ...checked,
  ].map(step => (context, options) => {
    calls.push(JSON.stringify(context.messages));
    return typeof step === "function" ? step(options) : reply(step);
  }));
  const session = await open(cwd, [], [goal, provider], { manager, fake });
  let work, request;
  t.after(async () => {
    release.resolve();
    await Promise.all([work, request]);
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
    rmSync(cwd, { recursive: true, force: true });
    assert.equal(fake.state.callCount, previous.length + calls.length, "unexpected extra request");
  });
  await session.bindExtensions({
    mode: "tui", commandContextActions: { waitForIdle: () => session.waitForIdle() },
    uiContext: {
      notify(text) { notification = text; }, setStatus() {}, getEditorText: () => "",
      onTerminalInput(fn) { input = fn; return () => { input = undefined; }; },
      async select(_, options) { return options[choices++]; },
    },
  });
  async function inspect() {
    notification = undefined;
    await session.prompt("/goal");
    return notification;
  }
  if (prior) {
    await session.prompt("/goal review documentation");
    await session.waitForIdle();
    assert.equal(calls.length, previous.length);
    if (prior === "waiting") assert.ok((await inspect()).includes(job));
    calls.length = 0;
  }
  const deliver = customType => emit({
    customType, display: false, content: customType, details: { id: job, sessionId: manager.getSessionId() },
  }, { triggerTurn: true, deliverAs: "followUp" });
  // Plain user input after a wait is a goal correction. An independent
  // custom notice occupies Pi without resuming the waiting goal.
  work = prior === "waiting" ? deliver("other") : session.prompt("What time is it?");
  const signal = await entered.promise;
  if (queue) await session.prompt("Use UTC instead", { streamingBehavior: queue });

  async function submit(action = objective) {
    request = session.prompt("/goal " + action);
    await tick();
    assert.equal(choices, prior === "waiting" ? 2 : 0);
    assert.equal(calls.length, 1);
    assert.equal(signal.aborted, false, "must not abort the unrelated turn");
  }
  async function finish(abort = false) {
    const stopped = abort && session.abort();
    release.resolve();
    await Promise.all([work, request, stopped]);
    await tick();
    await session.waitForIdle();
    if (!abort) assert.ok(manager.getBranch().some(({ message: m }) => m?.role === "assistant" && m.stopReason === "stop" &&
      m.content.some(c => c.text === "Ordinary answer")));
  }
  return { session, calls, inspect, deliver, submit, finish, esc: () => input?.("\x1b"), choices: () => choices };
}

for (const options of [{}, { prior: "saved" }, { queue: "followUp" }, { queue: "steer" }]) {
  test("busy prompt finishes before one goal and verification: " + (options.prior ?? options.queue ?? "ordinary"), async t => {
    const { session, calls, submit, finish } = await busy(t, options);
    await submit();
    await finish();
    const ordinary = options.queue ? [false, false] : [false];
    assert.deepEqual(calls.map(c => c.includes(objective)), [...ordinary, true, true]);
    const verification = calls.at(-1);
    assert.ok(verification.lastIndexOf(checked[0]) > verification.indexOf(objective));
    assert.equal(session.messages.filter(m => m.customType === "goal" && m.content === objective).length, 1);
    if (options.queue) {
      for (const call of calls.slice(1)) assert.equal(call.match(/Use UTC instead/g)?.length, 1);
      assert.equal(session.pendingMessageCount, 0);
    }
  });
}

for (const when of ["waiting", "running"]) {
  test("a correction consumed in the queue survives a lossy cut while " + when, async t => {
    const { session, calls, submit, finish } = await busy(t, { queue: "followUp" });
    await submit();
    let cut = false;
    session.subscribe(event => {
      if (!cut && event.type === "message_end" && event.message.role === "assistant" &&
          calls.length === (when === "waiting" ? 2 : 3)) {
        cut = true;
        session.sessionManager.appendCompaction("brief", null, 5000);
      }
    });
    await finish();
    assert.ok(cut && calls.at(-1).includes(objective) && calls.at(-1).includes("Use UTC instead"));
  });
}

test("a correction during queued resume still constrains the next objective after compaction", async t => {
  const { session, calls, submit, finish } = await busy(t, { prior: "saved", queue: "followUp" });
  await submit("resume");
  await finish();
  const from = calls.length;
  let cut = false;
  session.subscribe(event => {
    if (!cut && event.type === "message_end" && event.message.role === "assistant") {
      session.sessionManager.appendCompaction("brief", null, 5000);
      cut = true;
    }
  });
  await session.prompt("/goal another task");
  await session.waitForIdle();
  assert.ok(cut && calls.length >= from + 2);
  assert.ok(calls.slice(from).every(context => context.includes("Use UTC instead")));
});

test("another turn winning the same idle boundary delays a queued goal, not its delivery", async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const { session, calls, submit, finish } = await busy(t, { interleave: async () => {
    entered.resolve();
    await release.promise;
    return reply("Second ordinary answer");
  } });
  await submit();
  const other = session.waitForIdle().then(() => session.prompt("A second prompt"));
  const drained = finish();
  try {
    await entered.promise;
    await tick();
    assert.equal(calls.length, 2);
    assert.ok(!calls.at(-1).includes(objective));
  } finally {
    release.resolve();
    await Promise.all([other, drained]);
  }
  assert.deepEqual(calls.map(c => c.includes(objective)), [false, false, true, true]);
});

test("aborting ordinary work also cancels the queued start without terminal input", async t => {
  const { session, calls, submit, finish } = await busy(t);
  await submit();
  await finish(true);
  await session.prompt("Next question");
  assert.equal(calls.length, 2);
  assert.ok(!calls.at(-1).includes(objective));
});

for (const cancel of ["clear", "Esc", "switch"]) {
  test(cancel + " cancels only the queued goal and leaves later prompts alone", async t => {
    const { session, calls, submit, finish, inspect, esc } = await busy(t);
    await submit();
    assert.ok((await inspect()).includes(objective), "queued objective visible in /goal");
    if (cancel === "clear") await session.prompt("/goal clear");
    if (cancel === "Esc") esc();
    if (cancel === "switch") await session.extensionRunner.emit({ type: "session_before_switch", reason: "new" });
    await finish();
    await session.prompt("Next question");
    assert.equal(calls.length, 2);
    assert.ok(calls[1].includes("Next question") && !calls[1].includes(objective));
  });
}

test("replacing a waiting goal needs consent and does not interrupt an unrelated notice", async t => {
  const { session, calls, submit, finish, inspect, deliver, choices } = await busy(t, { prior: "waiting" });
  await session.prompt("/goal declined task");
  assert.equal(choices(), 1);
  assert.ok((await inspect()).includes(job));
  await submit();
  assert.ok((await inspect()).includes(objective));
  await finish();
  assert.deepEqual(calls.map(c => c.includes(objective)), [false, true, true]);
  deliver("job-finished");
  await session.waitForIdle();
  assert.equal(calls.length, 4);
  assert.ok(calls.at(-1).includes("job-finished"));
  assert.ok((await inspect()).includes(objective));
});
