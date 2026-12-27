import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import { open } from "./session.mjs";

const objective = "audit the green build";
const review = () => reply(fauxToolCall("read", { path: "build.txt" }), { stopReason: "toolUse" });
const steps = [review, "Reviewed both items."];

async function busy(t, { prior, queue, interleave, choose, next = steps } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "goal-queued-"));
  writeFileSync(join(cwd, "build.txt"), "Both builds passed.");
  const manager = SessionManager.inMemory(cwd);
  let emit, input, notification, choices = 0;
  const provider = pi => { emit = pi.sendMessage; };
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const fake = createFauxCore({});
  const calls = [];
  const previous = prior ? ["done."] : [];
  fake.setResponses([
    ...previous,
    async options => {
      entered.resolve(options.signal);
      await release.promise;
      return reply("Ordinary answer");
    },
    ...(queue ? ["Correction received"] : []),
    ...(interleave ? [interleave] : []),
    ...next, ...(prior === "notice" ? ["Unrelated reply"] : steps),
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
      notify(text) { notification = text; }, setStatus() {}, getEditorText: () => "", setEditorText() {},
      onTerminalInput(fn) { input = fn; return () => { input = undefined; }; },
      async select(_, options) { return options[choose ? await choose() : choices++]; },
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
    calls.length = 0;
  }
  const deliver = customType => emit({
    customType, display: false, content: customType,
  }, { triggerTurn: true, deliverAs: "followUp" });
  work = prior === "notice" ? deliver("other") : session.prompt("What time is it?");
  const signal = await entered.promise;
  if (queue) await session.prompt("Use UTC instead", { streamingBehavior: queue });

  async function submit(action = objective) {
    request = session.prompt("/goal " + action);
    await tick();
    assert.equal(choices, 0);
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
  test("busy prompt finishes before one multi-step goal: " + (options.prior ?? options.queue ?? "ordinary"), async t => {
    const { session, calls, submit, finish } = await busy(t, options);
    await submit();
    await finish();
    const ordinary = options.queue ? [false, false] : [false];
    assert.deepEqual(calls.map(c => c.includes(objective)), [...ordinary, true, true]);
    assert.ok(calls.at(-1).lastIndexOf("Both builds passed.") > calls.at(-1).indexOf(objective));
    assert.equal(session.messages.filter(m => m.customType === "goal" && m.content === objective).length, 1);
    if (options.queue) {
      for (const call of calls.slice(1)) assert.equal(call.match(/Use UTC instead/g)?.length, 1);
      assert.equal(session.pendingMessageCount, 0);
    }
  });
}

test("a queued resume shows its objective and doesn't duplicate later input", async t => {
  const { calls, submit, finish, inspect } = await busy(t, { prior: "saved", queue: "followUp" });
  await submit("resume");
  assert.match(await inspect(), /review documentation/);
  await finish();
  const request = calls.at(-1);
  assert.match(request, /review documentation.*Use UTC instead/);
  assert.equal(request.split("Use UTC instead").length, 2);
});

for (const replace of [false, true]) {
  test("ordinary work ends while deciding whether to replace a queued goal: " + replace, async t => {
    const offered = Promise.withResolvers(), decide = Promise.withResolvers();
    const { session, calls, submit, inspect, finish } = await busy(t, {
      choose() { offered.resolve(); return decide.promise; },
    });
    await submit();
    const change = session.prompt("/goal publish the report");
    await offered.promise;
    const done = finish();
    try {
      await session.waitForIdle();
      await tick();
      await tick();
      assert.equal(calls.length, 1, "do not start either goal during confirmation");
      assert.ok((await inspect()).includes(objective));
    } finally {
      decide.resolve(Number(replace));
      await Promise.all([change, done]);
    }
    const selected = replace ? "publish the report" : objective;
    const starts = session.messages.filter(m => m.customType === "goal").map(m => m.content);
    assert.deepEqual(starts, [selected]);
    assert.equal(calls.length, 3);
    assert.ok((await inspect()).includes(selected));
    await session.prompt("/goal clear");
    assert.ok(!(await inspect()).includes(selected));
    await session.prompt("/goal resume");
    assert.equal(calls.length, 3);
  });
}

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
  const { session, calls, submit, finish } = await busy(t, { next: ["Ordinary reply"] });
  await submit();
  await finish(true);
  await session.prompt("Next question");
  assert.equal(calls.length, 2);
  assert.ok(!calls.at(-1).includes(objective));
});

for (const cancel of ["clear", "Esc", "switch"]) {
  test(cancel + " cancels only the queued goal and leaves later prompts alone", async t => {
    const { session, calls, submit, finish, inspect, esc } = await busy(t, { next: ["Ordinary reply"] });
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

test("ordinary notification does not require replacing a settled goal", async t => {
  const { session, calls, submit, finish, inspect, deliver } = await busy(t, { prior: "notice" });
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
