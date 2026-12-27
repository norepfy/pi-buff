// Real Pi sessions and SQLite mailboxes. Only model responses and the poll clock are scripted.
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall as call } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import peer from "../../../packages/pi-peer/extensions/index.ts";
import { checkLimit, open } from "../pi-goal/session.mjs";

const tool = (name, args) => () => reply(call(name, args), { stopReason: "toolUse" });
const request = (name, text) => tool("peer", { op: "ask", name, text });
const ask = request("reviewer", "Review the patch.");
const wait = ctx => {
  const text = ctx.messages.findLast(m => m.role === "toolResult").content[0].text;
  assert.match(text, /^[0-9a-f]{16} /);
  return reply("Goal waiting: " + text.split(" ")[0]);
};
const inputs = ctx => ctx.messages.filter(m => m.role === "user" && m.content[0]?.text?.startsWith("[peer]"))
  .flatMap(m => m.content[0].text.split("\n").slice(1).map(line => JSON.parse(line)));
const incoming = ctx => inputs(ctx).at(-1);
const save = ctx => {
  const answer = incoming(ctx);
  return tool("write", { path: "verdict", content: answer.text })();
};

async function lab(t) {
  const root = mkdtempSync(join(tmpdir(), "goal-peer-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  checkLimit(t, 6);
  const sessions = [];
  t.after(async () => {
    for (const s of sessions) {
      await s.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      s.dispose();
    }
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(root, { force: true, recursive: true });
  });
  return async (name, script, extensions = [peer], file) => {
    const dir = mkdtempSync(join(root, "client-"));
    const manager = file ? SessionManager.open(file) : SessionManager.create(dir, dir);
    const fake = createFauxCore({});
    let input, status, poll, notice, alias;
    const calls = [];
    fake.setResponses(script.map(step => ctx => {
      calls.push({ active: !!status, messages: ctx.messages });
      return typeof step === "function" ? step(ctx) : reply(step);
    }));
    const session = await open(dir, [], extensions, { manager, fake, tools: ["peer", "write"] });
    sessions.push(session);
    const send = async text => { await session.prompt(text); await session.waitForIdle(); };
    const clock = t.mock.method(globalThis, "setInterval", fn => { poll = fn; return { unref() {} }; });
    try {
      await session.bindExtensions({ mode: "tui", commandContextActions: { waitForIdle: () => session.waitForIdle() },
        uiContext: {
          getEditorText: () => "", notify(v) { notice = v; },
          setStatus(k, v) {
            if (k === "goal") status = v;
            if (k === "pi-peer") alias = v;
          },
          onTerminalInput(fn) { input = fn; return () => { input = undefined; }; },
        },
      });
      if (name) await send("/peer name " + name);
    } finally { clock.mock.restore(); }
    assert.ok(poll, "peer listener started");
    return { session, send, calls, dir, alias: () => alias, notice: () => notice,
      active: () => !!status, inspect: async () => { await send("/goal"); return notice; },
      esc: () => input?.("\x1b"), poll, receive: async () => { poll(); await session.waitForIdle(); } };
  };
}

test("Alice survives live /reload only: a saved session resumes silently with the name free, held or released", async t => {
  const client = await lab(t);
  const quit = c => c.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  const original = await client("Alice", ["saved"]);
  await original.send("persist this session");
  const file = original.session.sessionManager.getSessionFile();
  await original.session.reload();
  assert.match(original.alias(), /Alice/);
  await quit(original);

  async function resume() {
    const old = await client(undefined, [], [peer], file);
    assert.equal(old.alias(), undefined);
    assert.equal(old.notice(), undefined);
    return old;
  }
  await quit(await resume());
  const replacement = await client("Alice", []);
  assert.match(replacement.alias(), /Alice/);
  const old = await resume();
  await old.send("/peer");
  assert.match(old.notice(), /Alice/);
  await quit(old);
  await replacement.send("/peer leave");
  const again = await resume();
  await again.send("/peer name Alice");
  assert.match(again.alias(), /Alice/);
});

for (const first of [true, false]) {
  test("an independent review resumes the goal and saves the verdict, peer first: " + first, async t => {
    const client = await lab(t);
    const b = await client("reviewer", ["retain 817ab"]);
    const a = await client("requester", [ask, wait, "Reading the verdict", save, "Goal met: saved."],
      first ? [peer, goal] : [goal, peer]);
    await a.send("/goal ask reviewer and save its verdict");
    assert.equal(a.calls.length, 2);
    assert.ok(a.active());
    assert.ok(!existsSync(join(a.dir, "verdict")));
    await b.receive();
    await a.receive();
    assert.equal(readFileSync(join(a.dir, "verdict"), "utf8"), "retain 817ab");
    assert.equal(a.calls.length, 5);
    assert.ok(!a.active());
    await b.receive();
    assert.equal(b.calls.length, 1);
  });
}

// Make Pi defer the poll until another command has started a run. The
// peer input will be consumed as a follow-up, not as that run's trigger.
function atSettlement(user = false) {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const extension = pi => {
    pi.on("agent_settled", () => { entered.resolve(); return release.promise; });
    pi.registerCommand("notice", { handler() {
      if (user) pi.sendUserMessage("Any news?");
      else pi.sendMessage({ customType: "notice", display: false, content: "Unrelated" }, { triggerTurn: true });
    } });
  };
  async function queue(a, prepare, deliver = a.poll) {
    const launch = a.send("/goal review privately and save the verdict");
    await entered.promise;
    try {
      await prepare();
      await a.session.prompt("/notice");
      await deliver();
    } finally {
      release.resolve();
      await launch;
      await a.session.waitForIdle();
    }
  }
  return { extension, queue };
}

test("a review queued behind another notification at settlement still completes delivery", { timeout: 5000 }, async t => {
  const client = await lab(t);
  const { extension, queue } = atSettlement();
  const b = await client("reviewer", ["queued verdict"]);
  const a = await client("requester", [ask, wait, "Unrelated notice", "Reading", save, "Goal met: checked."],
    [peer, extension, goal]);
  await queue(a, b.receive);
  assert.equal(readFileSync(join(a.dir, "verdict"), "utf8"), "queued verdict");
  assert.equal(a.calls.length, 6);
  assert.ok(!a.active());
});

for (const order of ["separate", "review first", "question first"]) {
  test("a visitor never receives a private review: " + order, { timeout: 5000 }, async t => {
    const client = await lab(t);
    const { extension, queue } = atSettlement();
    let deliver;
    const provider = pi => {
      pi.events.on("pi:background-jobs", ({ event, add }) => {
        if (event.toolName === "write" || event.message?.customType === "review") add("other", "review");
      });
      deliver = () => pi.sendMessage({ customType: "review", display: false, content: "Private result" },
        { triggerTurn: true, deliverAs: "followUp" });
    };
    const b = await client("visitor", [request("requester", "Public status?"), "Asked", "Noted"]);
    const late = ctx => tool("peer", { op: "reply", id: incoming(ctx).replyTo, text: "Private checkpoint" })();
    const answers = order === "separate" ? ["Read review", "Public reply", late] : ["Public + private"];
    const a = await client("requester", [tool("write", { path: "job", content: "review" }), "Goal waiting: review",
      "Read notice", ...answers, "Goal met: private verification", "Goal met: verified."], [peer, extension, provider, goal]);
    if (order !== "separate") a.session.setFollowUpMode("all");
    await queue(a, () => b.send("Ask requester"), () => {
      if (order !== "question first") deliver();
      a.poll();
      if (order === "question first") deliver();
    });
    await b.receive();
    const result = incoming(b.calls.at(-1));
    if (order === "separate") {
      assert.equal(result.text, "Public reply");
      assert.ok(a.session.messages.find(m => m.role === "toolResult" && m.toolName === "peer").isError);
    } else {
      assert.equal(result.kind, "interrupted");
      assert.ok(!result.text);
    }
  });
}

test("a custom follow-up cannot enable a new ask from an automatic check", async t => {
  const client = await lab(t);
  let notify;
  const ext = pi => { notify = () => pi.sendMessage({ customType: "notice", display: false, content: "Other" },
    { triggerTurn: true, deliverAs: "followUp" }); };
  const b = await client("reviewer", ["done", "second"]);
  const a = await client("requester", [ask, wait, () => { notify(); return reply("Reading"); },
    "Read notice", ask, "Goal stopped: no second ask.", ask, "Requested"], [peer, goal, ext]);
  await a.send("/goal review once");
  await b.receive();
  await a.receive();
  await b.receive();
  assert.equal(b.calls.length, 1);
  assert.ok(a.session.messages.findLast(m => m.role === "toolResult").isError);
  await a.send("Now ask again");
  await b.receive();
  assert.equal(b.calls.length, 2);
});

test("rebinding the same live Pi session during delivery preserves the return route", async t => {
  const client = await lab(t);
  let alias;
  const rebind = pi => pi.on("before_agent_start", async (event, ctx) => {
    if (event.message?.customType === "peer") await a.session.bindExtensions({ uiContext: {
      ...ctx.ui, setStatus(k, v) { if (k === "pi-peer") alias = v; },
    } });
  });
  const b = await client("reviewer", ["still valid"]);
  const a = await client("requester", [ask, wait, "Verifying", save, "Goal met: saved."], [rebind, peer, goal]);
  await a.send("/goal save the review");
  await b.receive();
  await a.receive();
  assert.equal(readFileSync(join(a.dir, "verdict"), "utf8"), "still valid");
  assert.ok(alias.includes("requester"));
});

for (const reviewFirst of [true, false]) {
  test("a queued question gets its own answer, review first: " + reviewFirst, async t => {
    const client = await lab(t);
    const b = await client("reviewer", ["private verdict"]);
    const c = await client("visitor", [request("requester", "What time?"), "Asked", "Noted"]);
    const review = ["Reading", save, "Goal met: private verification."];
    const a = await client("requester", [ask, wait, ...(reviewFirst ? [...review, "Noon"] : ["Noon", ...review])], [goal, peer]);
    await a.send("/goal save the private review");
    if (reviewFirst) await b.receive();
    await c.send("Ask the time");
    if (!reviewFirst) await b.receive();
    await a.receive();
    await a.receive();
    await c.receive();
    assert.equal(readFileSync(join(a.dir, "verdict"), "utf8"), "private verdict");
    assert.deepEqual(inputs(c.calls.at(-1)).map(r => r.text), ["Noon"]);
    assert.ok(!a.active());
    assert.equal(a.calls.length, 6);
  });
}

test("progress and a clarification leave the review open until the matching answer", async t => {
  const client = await lab(t);
  const b = await client("reviewer", [
    ctx => tool("peer", { op: "tell", thread: incoming(ctx).thread, text: "Checking" })(),
    async ctx => {
      await a.receive();
      return tool("peer", { op: "ask", thread: incoming(ctx).thread, text: "Which version?" })();
    },
    "Waiting for version", ctx => reply("Approved " + incoming(ctx).text),
  ]);
  const a = await client("requester", [ask, wait, "Noted", "v3", "Reading", save, "Goal met: saved."], [peer, goal]);
  await a.send("/goal save the review of v3");
  await b.receive();
  await a.receive();
  assert.equal(a.calls.length, 4);
  assert.ok(a.active());
  assert.ok(!existsSync(join(a.dir, "verdict")));
  await b.receive();
  await a.receive();
  assert.equal(readFileSync(join(a.dir, "verdict"), "utf8"), "Approved v3");
  assert.ok(!a.active());
});

for (const merged of [false, true]) {
  test("two reviews in reverse order, merged: " + merged, async t => {
    const client = await lab(t);
    const b = await client("reviewer", ["B"]);
    const c = await client("second", ["C"]);
    const saveBoth = ctx => tool("write", { path: "verdict", content: inputs(ctx).map(r => r.text).join() })();
    const waitFirst = ctx => reply("Goal waiting: " + ctx.messages.find(m => m.role === "toolResult").content[0].text.split(" ")[0]);
    const a = await client("requester", [ask, request("second", "Second opinion?"), waitFirst,
      ...merged ? [] : [waitFirst], "Reading", saveBoth, "Goal met: saved."], [goal, peer]);
    await a.send("/goal collect both reviews");
    await c.receive();
    if (!merged) {
      await a.receive();
      assert.equal(a.calls.length, 4);
      assert.ok(a.active());
    }
    await b.receive();
    await a.receive();
    assert.equal(readFileSync(join(a.dir, "verdict"), "utf8"), "C,B");
    assert.ok(!a.active());
  });
}

test("an unanswered review remains inspectable, not silently retried, when its recipient quits", async t => {
  const client = await lab(t);
  const b = await client("reviewer", []);
  const a = await client("requester", [ask, wait], [peer, goal]);
  await a.send("/goal collect review");
  await b.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  await a.receive();
  await a.receive();
  const id = a.calls[1].messages.find(m => m.role === "toolResult").content[0].text.split(" ")[0];
  assert.ok((await a.inspect()).includes(id));
  assert.equal(a.calls.length, 2);
  a.esc();
  assert.ok(!a.active());
});

test("neither the result nor its automatic checkpoint can start a reply loop", async t => {
  const client = await lab(t);
  const b = await client("reviewer", ["Ship"]);
  const a = await client("requester", [ask, wait, ask, "Try again", ask, "Goal stopped: no new request."], [peer, goal]);
  await a.send("/goal get a review and request another");
  await b.receive();
  await a.receive();
  await b.receive();
  const asks = a.session.messages.filter(m => m.role === "toolResult" && m.toolName === "peer");
  assert.deepEqual(asks.map(m => m.isError), [false, true, true]);
  assert.equal(b.calls.length, 1);
  assert.ok(!a.active());
});

test("an interrupted review resumes once, not again when a manual answer arrives", async t => {
  const client = await lab(t);
  const b = await client("reviewer", [() => reply("partial", { stopReason: "length" }),
    ctx => tool("peer", { op: "reply", id: incoming(ctx).id, text: "late verdict" })(), "Sent"]);
  const a = await client("requester", [ask, wait, "No verdict", "Goal stopped: incomplete review.", "Late notice"], [peer, goal]);
  await a.send("/goal collect review");
  await b.receive();
  await a.receive();
  assert.equal(incoming(a.calls.at(-1)).kind, "interrupted");
  assert.equal(a.calls.length, 4);
  assert.ok(!a.active());
  await b.send("Finish the earlier reply");
  await a.receive();
  assert.equal(incoming(a.calls.at(-1)).text, "late verdict");
  assert.equal(a.calls.length, 5);
  assert.equal(a.calls.at(-1).active, false);
});

for (const how of ["Esc", "clear", "switch"]) {
  test("a delayed answer cannot restart the goal after " + how, async t => {
    const client = await lab(t);
    const b = await client("reviewer", ["completed"]);
    const a = await client("requester", [ask, wait, "Local notice"], [goal, peer]);
    await a.send("/goal collect review");
    await b.receive();
    if (how === "Esc") a.esc();
    if (how === "clear") await a.send("/goal clear");
    if (how === "switch") await a.session.extensionRunner.emit({ type: "session_before_switch", reason: "resume" });
    await a.receive();
    assert.equal(a.calls.length, 3);
    assert.equal(a.calls.at(-1).active, false);
    assert.equal(incoming(a.calls.at(-1)).text, "completed");
  });
}

for (const first of [true, false]) {
  for (const remove of [true, false]) {
    test(`user asks for news during a queued review: peer first=${first}, dequeue=${remove}`, { timeout: 5000 }, async t => {
      const client = await lab(t);
      const { extension, queue } = atSettlement(true);
      const b = await client("reviewer", ["live verdict"]);
      const askAgain = ctx => {
        if (remove) a.session.clearQueue();
        return wait(ctx);
      };
      // On manual resume even a stale wait request must not park us again.
      const a = await client("requester", [ask, wait, askAgain, remove ? wait : "Checking", "Goal met: verified."],
        first ? [peer, extension, goal] : [goal, peer, extension]);
      await queue(a, b.receive);
      await a.receive();
      const id = a.calls[1].messages.find(m => m.role === "toolResult").content[0].text.split(" ")[0];
      if (remove) {
        assert.equal(a.calls.length, 3);
        assert.ok(a.notice()?.includes(id) && a.notice().includes("/goal resume"));
        assert.ok((await a.inspect()).includes(id));
        await a.send("/goal resume");
      }
      assert.equal(a.calls.length, 5);
      assert.ok(!a.active());
      assert.deepEqual(inputs(a.calls.at(-1)).map(m => m.text), remove ? [] : ["live verdict"]);
    });
  }
}

for (const how of ["Esc", "dequeue"]) {
  test(how + " dropping a queued result does not block later requests", { timeout: 5000 }, async t => {
    const client = await lab(t);
    const { extension, queue } = atSettlement();
    const b = await client("reviewer", ["dropped"]);
    const c = await client("visitor", [request("requester", "Time?"), "Asked", "Noted"]);
    let aborted;
    const a = await client("requester", [ask, wait, () => {
      a.session.clearQueue();
      if (how === "Esc") {
        a.esc();
        aborted = a.session.abort();
      }
      return reply("Notice");
    }, "Noon"], [peer, extension, goal]);
    await queue(a, b.receive);
    await aborted;
    if (how === "dequeue") {
      const id = a.calls[1].messages.find(m => m.role === "toolResult").content[0].text.split(" ")[0];
      assert.ok(a.notice()?.includes(id) && a.notice().includes("/goal resume"));
      assert.ok((await a.inspect()).includes(id));
      a.esc();
    }
    assert.ok(!a.active());
    await c.send("Ask the time");
    await a.receive();
    await a.receive();
    await c.receive();
    assert.deepEqual(inputs(a.calls.at(-1)).map(r => r.text), ["Time?"]);
    assert.equal(incoming(c.calls.at(-1)).text, "Noon");
  });
}

test("a later list reusing a rejected ask's tool call ID cannot register it", async t => {
  const client = await lab(t);
  await client("reviewer", []);
  const reused = args => () => reply(call("peer", args, { id: "reused" }), { stopReason: "toolUse" });
  const reject = pi => pi.on("tool_result", e => {
    if (e.toolName === "peer" && e.input.op === "ask") return { isError: true };
  });
  const a = await client("requester", [
    reused({ op: "ask", name: "reviewer", text: "review" }), reused({ op: "list" }),
    ctx => reply("Goal waiting: " + ctx.messages.find(m => m.role === "toolResult").content[0].text.split(" ")[0]),
    "Goal stopped: request rejected.",
  ], [peer, goal, reject]);
  await a.send("/goal get review");
  assert.deepEqual(a.session.messages.filter(m => m.role === "toolResult").map(m => m.isError), [true, false]);
  assert.equal(a.calls.length, 4);
  assert.ok(!a.active());
});

for (const mode of ["all", "one-at-a-time"]) {
  test("startup context stays with its own request, not the queued follow-up: " + mode, async t => {
    const client = await lab(t);
    const context = text => ({ customType: "memory", content: text, display: false });
    const extra = text => pi => pi.on("before_agent_start", () => ({ message: context(text) }));
    const during = pi => pi.on("before_agent_start", () => {
      pi.sendMessage(context("aside"), { deliverAs: "nextTurn" });
      pi.sendMessage(context("next input"), { deliverAs: "followUp", triggerTurn: true });
    });
    const b = await client("reviewer", ["public", "private"], [extra("first"), peer, during, extra("second")]);
    b.session.setFollowUpMode(mode);
    const a = await client("requester", [ask, "Sent", "Noted"]);
    await a.send("Ask for review");
    await b.receive();
    await a.receive();
    const texts = b.calls[0].messages.filter(m => m.role === "user").map(m => m.content[0].text);
    for (const text of ["first", "second", "aside"]) assert.ok(texts.includes(text));
    assert.equal(b.calls.length, 2);
    assert.equal(incoming(a.calls.at(-1)).text, "public");
  });
}
