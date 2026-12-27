import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import { createFauxCore, fauxAssistantMessage as reply } from "@earendil-works/pi-ai";
import { CustomMessageComponent, initTheme } from "@earendil-works/pi-coding-agent";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import { open } from "./session.mjs";

async function fixture(t, responses, observer, manager) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-goal-"));
  const fake = createFauxCore({});
  const calls = [];
  fake.setResponses(responses.map(response => async (context, options) => {
    calls.push(JSON.stringify(context.messages));
    return typeof response === "function" ? response(options) : reply(response);
  }));
  const extensions = Array.isArray(observer) ? observer : [goal, observer].filter(Boolean);
  const session = await open(cwd, [], extensions, { manager, fake });
  // TUI and RPC bind this command action; the bare SDK default is a no-op.
  await session.bindExtensions({ commandContextActions: { waitForIdle: () => session.waitForIdle() } });
  t.after(() => {
    session.dispose();
    rmSync(cwd, { recursive: true });
    assert.equal(fake.state.callCount, calls.length, "unexpected extra requests");
  });
  async function send(text) {
    await session.prompt(text);
    await session.waitForIdle();
  }
  return { session, calls, send };
}

test("ordinary prompts are unchanged on either side of a goal", async t => {
  const { send, calls } = await fixture(t, ["Hi", "The tests pass.", "Bye"]);
  await send("hello");
  await send("/goal finish GOAL.md");
  await send("goodbye");
  assert.equal(calls.length, 3);
  assert.match(calls[1], /finish GOAL.md/);
  assert.deepEqual(calls.map(c => JSON.parse(c).filter(m => m.role === "user").length), [1, 3, 3]);
});

function card(session, message, width = 80) {
  initTheme("dark", false);
  const renderer = session.extensionRunner.getMessageRenderer(message.customType);
  return new CustomMessageComponent(message, renderer).render(width)
    .map(line => stripVTControlCharacters(line).trim()).join("\n");
}

test("resume shows the original goal in the transcript, not a second copy in the request", async t => {
  const { session, send, calls } = await fixture(t, ["pending", "done"]);
  await send("/goal run checks");
  assert.equal(calls.length, 1);
  await send("/goal resume");
  const visible = session.messages.filter(m => m.role === "custom" && m.display);
  assert.deepEqual(visible.map(m => m.customType), ["goal", "goal"]);
  assert.match(card(session, visible[1]), /run checks/);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].match(/run checks/g)?.length, 1);
});

test("resume cards follow edits and hides of their own goal, even after a later goal", async t => {
  const { session, send } = await fixture(t, Array(3).fill("done"));
  const manager = session.sessionManager;
  await send("/goal old draft");
  const start = manager.getBranch().find(e => e.type === "custom_message" && e.customType === "goal");
  manager.appendContextEdit(start.id, { content: "修复登录\n再跑测试" });
  await send("/goal resume");
  const resume = session.messages.findLast(m => m.customType === "goal");
  await send("/goal another task");
  const view = () => card(session, resume, 30);
  assert.match(view(), /修复登录\n再跑测试/);
  assert.doesNotMatch(view(), /another task|old draft/);
  manager.appendContextEdit(start.id, null);
  assert.doesNotMatch(view(), /修复登录|再跑测试|another task|old draft/);
});

test("blockers and provider errors terminate without polling", async t => {
  const { send, calls } = await fixture(t, [
    "Missing credentials.",
    () => reply("", { stopReason: "error", errorMessage: "offline" }),
  ]);
  await send("/goal upload");
  assert.equal(calls.length, 1);
  await send("/goal retry upload");
  assert.equal(calls.length, 2);
});

for (const boundary of [false, true]) {
  test("Esc " + (boundary ? "during settlement" : "while streaming") + " cannot restart on ordinary input", async t => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    async function hold() {
      entered.resolve();
      await release.promise;
      return reply("unfinished");
    }
    const { session, calls, send } = await fixture(t, [boundary ? "unfinished" : hold, "ordinary answer"],
      pi => {
        pi.on("agent_before_settle", async () => {
          if (boundary) await hold();
        });
      });
    const active = send("/goal old task");
    await entered.promise;
    session.clearQueue();
    const stopped = session.abort();
    release.resolve();
    await Promise.all([active, stopped]);
    assert.equal(calls.length, 1);
    await send("new question");
    assert.equal(calls.length, 2);
  });
}

for (const choice of ["default", "dismiss", "replace", "leave", "stale", "no UI"]) {
  test("running goal replacement: " + choice, async t => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const offered = Promise.withResolvers();
    const decide = Promise.withResolvers();
    const cancelled = ["replace", "leave", "stale"].includes(choice);
    let signal, prompts = 0;
    const { session, calls, send } = await fixture(t, [
      async options => {
        signal = options.signal;
        entered.resolve();
        await release.promise;
        return reply("original done");
      },
      "second done",
    ]);
    if (choice !== "no UI") await session.bindExtensions({ mode: "tui", uiContext: {
      notify() {}, setStatus() {}, onTerminalInput() { return () => {}; },
      async select(_, options) {
        prompts++;
        offered.resolve();
        if (choice === "stale") await decide.promise;
        return choice === "default" ? options[0] : choice === "dismiss" ? undefined : options[1];
      },
    } });
    const original = send("/goal original");
    await entered.promise;
    const pending = session.prompt("/goal replacement");
    try {
      if (choice === "stale") {
        await offered.promise;
        await session.prompt("/goal clear");
        decide.resolve();
      }
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(prompts, choice === "no UI" ? 0 : 1);
      assert.equal(signal.aborted, cancelled);
      assert.equal(calls.length, 1);
      if (choice === "leave") {
        await session.extensionRunner.emit({ type: "session_before_switch", reason: "new" });
      }
    } finally {
      release.resolve();
      await Promise.all([original, pending]);
    }
    assert.equal(calls.length, choice === "replace" ? 2 : 1);
    if (choice === "replace") assert.match(calls[1], /replacement/);
    else assert.ok(!session.messages.some(m => m.role === "custom" && m.content === "replacement"));
  });
}

for (const phase of ["stream", "settlement", "clear again", "Esc", "exit", "compact", "short compact", "tree"]) {
  test("clear then immediately set a goal: " + phase, async t => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const hold = async () => {
      entered.resolve();
      await release.promise;
      return reply("partial");
    };
    const { session, calls, send } = await fixture(t, [
      phase === "stream" ? hold : "partial", "replacement", "resumed",
    ], pi => {
      pi.on("agent_before_settle", async () => {
        if (phase !== "stream") await hold();
      });
      pi.on("session_before_compact", () => ({ cancel: true }));
    });
    let input;
    const warnings = [];
    await session.bindExtensions({ mode: "tui", uiContext: {
      notify(text, type) { if (type === "warning") warnings.push(text); },
      setStatus() {},
      select() { assert.fail("clear must bypass replacement confirmation"); },
      onTerminalInput(fn) { input = fn; return () => { input = undefined; }; },
    } });
    if (phase === "compact") {
      session.settingsManager.getCompactionSettings = () => ({ enabled: true, reserveTokens: 100, keepRecentTokens: 1 });
      session.sessionManager.appendMessage({ role: "user", content: "intro".repeat(100), timestamp: 1 });
      session.sessionManager.appendMessage(reply("response".repeat(100)));
      session.refreshContext();
    }
    const active = send("/goal original");
    await entered.promise;
    const original = session.sessionManager.getBranch().find(e => e.type === "custom_message" && e.details?.history?.kind === "objective");
    await session.prompt("/goal clear");
    const replacement = session.prompt("/goal replacement");
    let operation;
    try {
      if (phase === "clear again") await session.prompt("/goal clear");
      if (phase === "Esc") input?.("\x1b");
      if (phase === "exit") operation = session.abort().then(() =>
        session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }));
      if (phase === "compact" || phase === "short compact") operation = assert.rejects(session.compact());
      if (phase === "tree") operation = session.abort().then(() => session.navigateTree(original.id));
      assert.equal(calls.length, 1);
    } finally {
      release.resolve();
      await Promise.all([active, operation, replacement]);
    }
    assert.equal(input, undefined);
    if (["clear again", "Esc", "exit", "tree"].includes(phase)) {
      if (phase === "clear again") await send("/goal resume");
      assert.equal(calls.length, 1);
      return;
    }
    assert.deepEqual(warnings, []);
    assert.equal(calls.length, 2);
    assert.match(calls[1], /replacement/);
    await send("/goal resume");
    assert.equal(calls.length, 3);
    const starts = session.messages.filter(m => m.role === "custom" && m.details?.history?.kind === "objective");
    assert.deepEqual(starts.map(m => m.content), ["original", "replacement"]);
  });
}

test("only the current objective can start after a replacement, including during shutdown", async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const { session, calls, send } = await fixture(t, [
    async () => { entered.resolve(); await release.promise; return reply("unfinished"); },
    "done",
  ]);
  const choices = [1, 0, 1];
  const notices = [];
  await session.bindExtensions({ mode: "tui", uiContext: {
    notify(text) { notices.push(text); }, setStatus() {}, onTerminalInput() { return () => {}; },
    select: async (_, options) => options[choices.shift()],
  } });
  const original = send("/goal original");
  await entered.promise;
  const change = session.prompt("/goal second");
  await new Promise(resolve => setImmediate(resolve));
  await session.prompt("/goal declined");
  await session.prompt("/goal");
  assert.match(notices.at(-1), /second/);
  const final = session.prompt("/goal final");
  await new Promise(resolve => setImmediate(resolve));
  await session.prompt("/goal");
  assert.match(notices.at(-1), /final/);
  release.resolve();
  await Promise.all([original, change, final]);
  assert.equal(calls.length, 2);
  const starts = session.messages.filter(m => m.role === "custom" && m.details?.history?.kind === "objective");
  assert.deepEqual(starts.map(m => m.content), ["original", "final"]);
});

test("a new goal submitted during settlement does not wait for itself", { timeout: 3000 }, async t => {
  const { session, send, calls } = await fixture(t, ["old", "new"], pi => {
    let first = true;
    pi.on("agent_settled", async () => {
      if (!first) return;
      first = false;
      await session.prompt("/goal replacement");
    });
  });
  await send("/goal old");
  assert.equal(calls.length, 2);
  assert.match(calls[1], /replacement/);
});

for (const mode of ["tui", "rpc"]) {
  test(mode + " exit with an earlier slow shutdown handler cannot launch the replacement", async t => {
    const input = new EventEmitter();
    t.mock.getter(process, "stdin", () => input);
    const entered = Promise.withResolvers(), release = Promise.withResolvers(), cleanup = Promise.withResolvers();
    const { session, send, calls } = await fixture(t, [
      async () => { entered.resolve(); await release.promise; return reply("partial"); },
      "should not run",
    ], [pi => pi.on("session_shutdown", () => cleanup.promise), goal]);
    await session.bindExtensions({ mode, uiContext: {
      setStatus() {}, notify() {}, onTerminalInput() { return () => {}; },
    } });
    const original = send("/goal original");
    await entered.promise;
    await session.prompt("/goal clear");
    const change = session.prompt("/goal replacement");
    await new Promise(resolve => setImmediate(resolve));
    // Interactive Pi stops terminal input before disposing; RPC disposes on EOF.
    input.emit(mode === "tui" ? "pause" : "end");
    const shutdown = session.abort().then(() =>
      session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }));
    release.resolve();
    try {
      await Promise.all([original, change]);
      assert.equal(calls.length, 1);
    } finally {
      cleanup.resolve();
      await shutdown;
    }
  });
}

test("confirmation during settlement starts a real replacement goal", async t => {
  const entered = Promise.withResolvers(), finish = Promise.withResolvers();
  const offered = Promise.withResolvers(), settling = Promise.withResolvers(), release = Promise.withResolvers();
  let active = false, activeAtReplacement;
  const { session, send, calls } = await fixture(t, [
    async () => { entered.resolve(); await finish.promise; return reply("old"); },
    () => { activeAtReplacement = active; return reply("new"); },
  ], [pi => {
    pi.on("agent_settled", async () => { settling.resolve(); await release.promise; });
  }, goal]);
  let editor = "";
  await session.bindExtensions({ mode: "tui", uiContext: {
    setStatus(key, value) { if (key === "goal") active = !!value; },
    notify() {}, onTerminalInput() { return () => {}; },
    getEditorText: () => editor, setEditorText(text) { editor = text; },
    async select(_, options) { offered.resolve(); await settling.promise; return options[1]; },
  } });
  const original = send("/goal old");
  await entered.promise;
  const change = session.prompt("/goal replacement");
  await offered.promise;
  finish.resolve();
  await settling.promise;
  await new Promise(resolve => setImmediate(resolve));
  release.resolve();
  await Promise.all([original, change]);
  assert.equal(editor, "");
  assert.equal(calls.length, 2);
  assert.match(calls[1], /replacement/);
  assert.equal(activeAtReplacement, true, "the deferred prompt must run in goal mode");
  const last = session.messages.findLast(m => m.customType === "goal");
  assert.equal(last.content, "replacement");
});

for (const queue of ["steer", "followUp"]) {
  test("RPC clear and replace preserves Pi's " + queue + " without a second command", async t => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const { session, send, calls } = await fixture(t, [
      async () => { entered.resolve(); await release.promise; return reply("partial"); },
      "partial", "new",
    ]);
    await session.bindExtensions({ mode: "rpc", uiContext: { setStatus() {}, notify() {} } });
    const active = send("/goal original");
    await entered.promise;
    await session[queue]("avoid red");
    await session.prompt("/goal clear");
    const replacement = session.prompt("/goal replacement");
    release.resolve();
    await Promise.all([active, replacement]);
    assert.equal(calls.length, queue === "steer" ? 2 : 3);
    assert.match(calls[1], /replacement/);
    assert.equal(calls.at(-1).match(/avoid red/g)?.length, 1);
    assert.equal(session.pendingMessageCount, 0);
  });
}

test("failed start cannot latch goal mode or hijack a later ordinary message", async t => {
  const { session, send, calls } = await fixture(t, ["fixed", "Hello"]);
  const model = session.model;
  session.agent.state.model = undefined;
  await send("/goal missing model");
  session.agent.state.model = model;
  await send("/goal clear");
  await send("/goal fixed");
  assert.equal(calls.length, 1);
  assert.match(calls[0], /fixed/);
  await send("hello");
  assert.equal(calls.length, 2);
});

for (const draft of ["", "unsent"]) {
  test("goal finishes while replacement is unconfirmed; preserve editor " + JSON.stringify(draft), async t => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers(), offered = Promise.withResolvers();
    const { session, calls, send } = await fixture(t, [
      async () => { entered.resolve(); await release.promise; return reply("done"); },
    ]);
    let editor = draft;
    const notifications = [];
    await session.bindExtensions({ mode: "tui", uiContext: {
      setStatus() {}, notify(text) { notifications.push(text); },
      getEditorText: () => editor, setEditorText(text) { editor = text; },
      select(_, options, { signal }) {
        offered.resolve();
        return new Promise(resolve => signal.addEventListener("abort", () => resolve(undefined), { once: true }));
      },
    } });
    const original = send("/goal original");
    await entered.promise;
    const replacement = session.prompt("/goal not confirmed");
    await offered.promise;
    release.resolve();
    await Promise.all([original, replacement]);
    assert.equal(calls.length, 1);
    assert.equal(editor, draft || "/goal not confirmed");
    assert.ok(notifications.length);
  });
}

test("steering arrives in order and explicit resume doesn't repeat either input", async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const { session, send, calls } = await fixture(t, [
    async () => { entered.resolve(); await release.promise; return reply("original"); },
    "Updated", "Done",
  ]);
  const active = send("/goal paint blue");
  await entered.promise;
  try { await session.steer("green instead"); }
  finally { release.resolve(); await active; }
  await send("/goal resume");
  assert.equal(calls.length, 3);
  for (const body of calls.slice(1)) {
    assert.match(body, /paint blue.*green instead/);
    assert.equal(body.split("green instead").length, 2);
  }
});

test("branch, restart, clearing and viewing do not grant execution", async t => {
  const first = await fixture(t, ["A", "B", "A again"]);
  await first.send("/goal task A");
  const manager = first.session.sessionManager;
  const leaf = manager.getLeafId();
  await first.send("/goal task B");
  await first.session.navigateTree(leaf);
  await first.send("/goal");
  assert.equal(first.calls.length, 2);
  await first.send("/goal resume");
  assert.equal(first.calls.length, 3);
  assert.match(first.calls[2], /task A/);
  assert.doesNotMatch(first.calls[2], /task B/);

  const second = await fixture(t, ["Hi", "no data"], undefined, manager);
  await second.send("hello");
  assert.doesNotMatch(second.calls[0], /task B/);
  await second.send("/goal resume");
  assert.match(second.calls[1], /task A/);
  await second.send("/goal clear");
  await second.send("/goal resume");
  assert.equal(second.calls.length, 2);
});

test("a separate session cannot resume a goal from another session", async t => {
  const first = await fixture(t, ["done"]);
  await first.send("/goal private task");
  assert.equal(first.calls.length, 1);
  const other = await fixture(t, ["Hi"]);
  await other.send("/goal resume");
  await other.send("hello");
  assert.equal(other.calls.length, 1);
  assert.doesNotMatch(other.calls[0], /private task/);
});

test("resume does not supersede a correction from an ordinary turn", async t => {
  const { send, calls } = await fixture(t, ["no paint", "OK", "green"]);
  await send("/goal paint blue");
  await send("use green instead");
  await send("/goal resume");
  const request = calls.at(-1);
  assert.ok(request.includes("paint blue"));
  assert.ok(request.lastIndexOf("use green instead") > request.lastIndexOf("paint blue"));
});

test("Esc during pre-start compaction stops the goal; an extension declining a cut does not", async t => {
  let interrupt = false;
  let interrupted = false;
  let preAborted;
  const { session, calls, send } = await fixture(t, ["setup", "ok", options => {
    // Pi still enters streamSimple; an already aborted signal must prevent network work.
    preAborted = options.signal.aborted;
    return reply("cancelled");
  }, "ordinary"], pi => {
    pi.on("session_before_compact", () => {
      if (interrupt) {
        interrupted = true;
        session.abortCompaction();
      }
      return { cancel: true };
    });
  });
  session.settingsManager.getCompactionSettings = () => ({ enabled: true, reserveTokens: 127999, keepRecentTokens: 1 });
  await send("setup ".repeat(50));
  await send("/goal test");
  assert.equal(calls.length, 2);
  interrupt = true;
  await send("/goal second");
  assert.equal(interrupted, true);
  assert.equal(preAborted, true);
  assert.equal(session.messages.at(-1).stopReason, "aborted");
  interrupt = false;
  await send("ordinary");
  assert.equal(calls.length, 4);
});
