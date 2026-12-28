import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import peer from "../../../packages/pi-peer/extensions/index.ts";

const theme = { fg: (_, s) => s, bold: s => s };
const lines = view => view.render(500).map(line => line.trimEnd()).join("\n");
const settle = () => new Promise(resolve => setImmediate(resolve));
const delivery = input => ({ type: "message_start", message: { role: "custom", ...input } });

// Real extension and SQLite. Model output and Pi input events are under test control.
async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "peer-turns-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.mock.timers.enable({ apis: ["setInterval"] });
  const opened = [];
  t.after(() => {
    for (const s of opened) s.emit("session_shutdown");
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });

  async function session(id, named = true, entrance) {
    const events = {}, file = join(dir, id + ".jsonl");
    writeFileSync(file, "");
    let tool, handler, seq = 0;
    const s = { id, file, mode: "tui", draft: "", turns: [], notices: [], confirms: [], choices: [], model: { id: "model" } };
    const ctx = {
      get mode() { return s.mode; }, get model() { return s.model; },
      isProjectTrusted: () => !s.untrusted, isIdle: () => !s.busy, hasPendingMessages: () => !!s.queued,
      sessionManager: { getSessionId: () => s.id, getSessionFile: () => s.file,
        getHeader: () => ({ timestamp: "birth" }), getLeafId: () => s.leaf },
      ui: { setStatus: (_, text) => { s.status = text; }, getEditorText: () => s.draft,
        notify: text => s.notices.push(text),
        async confirm(title, text) { s.confirms.push([title, text]); return true; },
        async select(title, labels, options) {
          s.choices.push({ title, options });
          return s.agree ? labels.at(-1) : labels[0];
        } },
    };
    s.emit = (name, event = {}) => events[name]?.(event, ctx);
    s.command = async args => { await handler(args, ctx); return s.notices.at(-1); };
    s.execute = async (request, toolCallId = String(++seq), isError = false) => {
      const result = await tool.execute(toolCallId, request);
      const event = { type: "tool_execution_end", toolName: tool.name, toolCallId, result, isError };
      await s.emit(event.type, event);
      return event;
    };
    s.tool = async (request, key) => (await s.execute(request, key)).result.content[0].text;
    s.mail = (id) => {
      const db = new DatabaseSync(join(dir, "pi-peer", "mail.db"), { readOnly: true });
      try { return db.prepare("SELECT * FROM mail WHERE id=?").get(id); }
      finally { db.close(); }
    };
    s.display = (message = s.turns.at(-1), expanded = false) =>
      lines(s.render(message, { expanded, outputPad: 0 }, theme));
    s.start = message => s.emit("message_start", { message });
    s.answer = (text, stopReason = "stop", extra = []) => {
      const message = { role: "assistant", stopReason, content: [{ type: "text", text }, ...extra] };
      s.start(message);
      s.emit("message_end", { message });
    };
    s.finish = (text = "done", stopReason = "stop", extra = []) => {
      s.answer(text, stopReason, extra);
      s.busy = false;
      s.emit("agent_settled", { aborted: stopReason === "aborted" });
    };
    s.rows = () => s.turns.at(-1).content.split("\n").slice(1).map(line => JSON.parse(line));
    s.receive = (input = s.turns.at(-1)) => {
      const event = delivery(input);
      s.busy = true;
      s.start(event.message);
    };
    const on = (name, fn) => {
      events[name] = fn;
      return () => { delete events[name]; };
    };
    const api = { on, events: { on, emit: s.emit }, registerMessageRenderer(_, render) { s.render = render; }, registerFlag() {}, getFlag: () => s.flag,
      registerTool: value => { s.definition = tool = value; },
      sendMessage(input, options) {
        assert.equal(input.display, true);
        assert.deepEqual(options, { triggerTurn: true, deliverAs: "followUp" });
        s.turns.push(input);
        if (!s.drop) s.receive(input);
      },
      registerCommand(_, value) { handler = value.handler; s.complete = value.getArgumentCompletions; } };
    const old = process.env.PI_SESSION_ENTRY;
    if (entrance) process.env.PI_SESSION_ENTRY = "managed";
    try { peer(api); } finally {
      if (old === undefined) delete process.env.PI_SESSION_ENTRY; else process.env.PI_SESSION_ENTRY = old;
    }
    s.rebind = (current, entryFirst = false) => {
      const offer = () => s.emit("pi:session-entry", { ctx, current });
      if (current && entryFirst) offer();
      s.emit("session_start", { reason: "startup" });
      if (current && !entryFirst) offer();
    };
    s.rebind(entrance);
    opened.push(s);
    if (named) await s.command("name " + id);
    return s;
  }
  const tick = async () => { t.mock.timers.tick(1000); await settle(); };
  return { a: await session("first", false), b: await session("main"), session, tick,
    lock() { const db = new DatabaseSync(join(dir, "pi-peer", "mail.db")); db.exec("BEGIN IMMEDIATE"); return db; } };
}

test("replaying the original call cannot deliver a second ask", async t => {
  const { a, b, tick } = await setup(t);
  const message = { op: "ask", name: "main", text: "status?" };
  const original = await a.tool(message, "original");
  assert.equal(await a.tool(message, "original"), original);
  await tick();
  assert.deepEqual(b.rows().map(r => r.text), ["status?"]);
});

for (const op of ["ask", "tell"]) {
  test(op + " from unnamed caller: one regular run each way, no reply loop", async t => {
    const { a, b, tick } = await setup(t);
    const id = (await a.tool({ op, name: "main", text: "status?" })).split(" ")[0];
    await tick();
    assert.equal(b.turns.length, 1);
    assert.equal(b.rows()[0].replyTo, id);
    assert.match(b.rows()[0].from, /^\(unnamed\)#/);
    b.finish("running", "stop", [{ type: "text", text: "internal", textSignature: '{"phase":"commentary"}' }]);
    await tick();
    assert.equal(a.rows()[0].text, "running");
    assert.equal(a.rows()[0].kind, "reply");
    await assert.rejects(a.tool({ op: "ask", name: "main", text: "again" }), /replyTo/);
    await assert.rejects(a.tool({ op: "reply", id, text: "again" }), /replyTo/);
    a.finish("reported");
    await tick(); await tick();
    assert.equal(a.turns.length + b.turns.length, 2);
    assert.equal(a.confirms.length + b.confirms.length + a.choices.length + b.choices.length, 0);
    assert.doesNotMatch(await b.command(""), /unnamed|first/);
  });
}

test("progress and reverse clarification return to the right request without a new conversation", async t => {
  const { a, b, tick, session } = await setup(t);
  const c = await session("other");
  await a.tool({ op: "ask", name: "main", text: "refund units?" });
  await tick();
  const [{ thread, replyTo }] = b.rows();
  await assert.rejects(c.tool({ op: "ask", thread, text: "wrong" }), /Unknown/);
  await b.tool({ op: "tell", thread, text: "checking" });
  await tick();
  assert.equal(a.rows()[0].kind, "progress");
  assert.equal(a.display(), "[peer] main reports progress\nchecking");
  a.finish("not a reply");
  await b.tool({ op: "ask", thread, text: "which version?" });
  b.finish("waiting");
  await tick();
  assert.equal(a.mail(replyTo).state, "waiting");
  assert.equal(a.rows()[0].kind, "clarify");
  assert.equal(a.display(), "[peer] main follows up\nwhich version?");
  await assert.rejects(a.tool({ op: "ask", thread, text: "clarify again" }), /clarify/);
  a.finish("v2");
  await tick();
  assert.equal(b.rows()[0].replyTo, replyTo);
  assert.equal(b.rows()[0].text, "v2");
  assert.equal(b.rows()[0].original, "refund units?");
  b.finish("cents");
  await tick();
  assert.equal(a.rows()[0].text, "cents");
  a.finish("reported");
  await tick();
  assert.equal(b.turns.length, 2);
});

test("3 + 2 across senders and drafts: no splits, broadcasts, stale carryover or detours", async t => {
  const { a, b, session, tick } = await setup(t);
  const c = await session("Carol");
  b.busy = true;
  await a.tool({ op: "ask", name: "main", text: "first" });
  await c.tool({ op: "tell", name: "main", text: "second" });
  await a.tool({ op: "ask", name: "main", text: "third" });
  await tick();
  b.busy = false;
  b.emit("ui_prompt_start"); await tick(); b.emit("ui_prompt_end");
  b.queued = true; await tick(); b.queued = false;
  b.draft = "typing"; await tick(); b.draft = "";
  assert.equal(b.turns.length, 0);
  await tick();
  assert.deepEqual(b.rows().map(r => r.text), ["first", "second", "third"]);
  const first = b.rows();
  assert.equal(b.display(), `[peer] unnamed peer #${first[0].from.slice(-8)} asks
first

[peer] Carol says
second

[peer] unnamed peer #${first[2].from.slice(-8)} asks
third`);
  await a.tool({ op: "ask", name: "main", text: "fourth" });
  const newer = (await c.tool({ op: "tell", name: "main", text: "fifth" })).split(" ")[0];
  await tick();
  assert.equal(b.turns.length, 1);
  await assert.rejects(b.tool({ op: "reply", text: "guess" }), /replyTo/);
  await assert.rejects(b.tool({ op: "reply", id: newer, text: "unseen" }), /replyTo/);
  for (const r of first) await b.tool({ op: "reply", id: r.replyTo, text: "for " + r.text });
  b.finish("private joint summary");
  await tick();
  assert.deepEqual(a.rows().map(r => r.text), ["for first", "for third"]);
  assert.deepEqual(c.rows().map(r => r.text), ["for second"]);
  assert.deepEqual(b.rows().map(r => r.text), ["fourth", "fifth"]);
  await assert.rejects(b.tool({ op: "reply", id: first[0].id, text: "again" }), /replyTo/);
  b.finish("do not broadcast this");
  await tick(); await tick();
  assert.equal(b.turns.length, 2);
  assert.equal(c.mail(newer).state, "interrupted");
  assert.equal(c.mail(newer).answer, null);
});

test("a delayed handoff and a slow settlement handler cannot lose a result", async t => {
  const { a, b, tick } = await setup(t);
  b.drop = true;
  await a.tool({ op: "ask", name: "main", text: "slow" });
  await tick(); await tick();
  assert.equal(b.turns.length, 1);
  b.start({ role: "custom", ...b.turns[0] });
  const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "FINAL" }] };
  b.start(message);
  b.emit("message_end", { message });
  await a.tool({ op: "tell", name: "main", text: "later" });
  await tick(); await tick();
  assert.equal(b.turns.length, 1);
  b.emit("agent_settled");
  await tick();
  assert.equal(b.turns.length, 2);
  assert.equal(a.rows()[0].text, "FINAL");
});

test("a slow preceding agent_settled listener blocks the next batch even while the host reports idle", async t => {
  const { a, b, tick } = await setup(t);
  b.emit("agent_start");
  await a.tool({ op: "ask", name: "main", text: "pending" });
  await tick(); await tick();
  assert.equal(b.turns.length, 0);
  b.emit("agent_settled");
  await tick();
  assert.equal(b.turns.length, 1);
});

test("a clarification can still be answered manually after interruption", async t => {
  const { a, b, tick } = await setup(t);
  await a.tool({ op: "ask", name: "main", text: "which units?" });
  await tick();
  const [root] = b.rows();
  await b.tool({ op: "ask", thread: root.thread, text: "which version?" });
  b.finish();
  await tick();
  const id = a.rows()[0].id;
  a.finish("partial", "aborted");
  await tick();
  assert.equal(a.mail(root.id).state, "waiting");
  b.finish("no answer yet");
  assert.match(await a.tool({ op: "reply", id, text: "v2" }), /answered/);
  await tick();
  assert.equal(b.rows()[0].replyTo, root.id);
  assert.equal(b.rows()[0].text, "v2");
  b.finish("cents");
  await tick();
  assert.equal(a.rows()[0].text, "cents");
  a.finish("reported");
  await assert.rejects(a.tool({ op: "reply", id, text: "duplicate" }), /Not an open/);
});

test("peer view keeps literal bodies, with routing and full input only on expansion", async t => {
  const { a, b, tick } = await setup(t);
  const body = 'check "__init__.py" and C:\\tmp *x*\n脚本';
  const tell = { op: "tell", name: "main", text: body };
  const sent = await a.definition.execute("send", tell);
  assert.equal(render(a, tell, sent), "[peer] tell main\n" + body);
  await tick();
  const [message] = b.turns;
  assert.equal(b.display(), "[peer] unnamed peer #" + b.rows()[0].from.slice(-8) + " says\n" + body);
  assert.equal(b.display(message, true), message.content);
  assert.equal(b.rows()[0].text, body);
  b.finish("收到");
  await tick();
  assert.equal(a.display(), "[peer] main replies\n收到");
  assert.equal(a.display({ content: "[peer] old\nnot json" }), "[peer] old\nnot json");
  assert.equal(a.display({ content: [{ type: "text", text: a.turns.at(-1).content }] }), "[peer] main replies\n收到");
  assert.equal(a.display({ content: "\x1b[31mred\x1b[0m" }), "red");
});

function render(s, args, result, expanded = false, isError = false, isPartial = false) {
  // Pi shares state between the two render slots, but not the context object.
  const context = { args, state: {}, outputPad: 0, expanded, isError, isPartial };
  const header = s.definition.renderCall(args, theme, { ...context });
  if (!result) return lines(header);
  const body = s.definition.renderResult(result, context, theme, { ...context });
  return [lines(header), lines(body)].filter(Boolean).join("\n");
}

test("outgoing view shows the actual destination, not a delivery receipt; errors stay visible", async t => {
  const { a, b, tick } = await setup(t);
  const ask = { op: "ask", name: "MAIN", text: "请回复收到" };
  const sent = await a.definition.execute("send", ask);
  assert.equal(render(a, ask, sent), "[peer] ask main\n请回复收到");
  assert.match(render(a, ask, sent, true), /delivered · thread/);
  await tick();
  const [{ from, replyTo }] = b.rows();
  const reply = { op: "reply", id: replyTo, text: "收到" };
  const result = await b.definition.execute("reply", reply);
  assert.equal(render(b, reply, result), "[peer] reply to unnamed peer #" + from.slice(-8) + "\n收到");
  assert.equal(render(a, ask, { content: [{ type: "text", text: "offline" }] }, false, true),
    "[peer] · ask\noffline");
});

test("the UI never infers delivery or the recipient from tool output text", async t => {
  const { a } = await setup(t);
  const receipt = "Message answered → Alice#12345678";
  const result = { details: {}, content: [{ type: "text", text: receipt }] };
  assert.equal(render(a, { op: "reply", text: "hi" }, result), "[peer] · reply\n" + receipt);
  assert.equal(render(a, { op: "list" }, result), "[peer] · list\n" + receipt);
});

test("outgoing calls remain visible before a result and if the result never arrives", async t => {
  const { a } = await setup(t);
  for (const op of ["ask", "tell", "reply"]) {
    const args = { op, text: "hello" };
    for (const partial of [true, false]) {
      assert.equal(render(a, args, undefined, false, false, partial), "[peer] · " + op);
      assert.match(render(a, args, undefined, true, false, partial), /hello/);
    }
  }
});

async function managed(t) {
  const { b, session, tick } = await setup(t);
  const auth = [], answers = [], receipts = [];
  const lifetime = new AbortController();
  let current;
  const dm = await session("dm", false, () => current);
  const input = (content, { approve = false, check } = {}) => {
    current = {
      signal: lifetime.signal,
      async authorize(preview) {
        auth.push(preview);
        await check?.();
        if (preview && !approve) throw Error("denied");
      },
      receipt: text => receipts.push(text),
      defer: () => async answer => { answers.push(answer); },
    };
    dm.start({ role: "custom", customType: "managed-input", content });
  };
  const ask = (name = "main", text = "status") => dm.tool({ op: "ask", name, text });
  return { dm, b, session, tick, auth, answers, input, ask, lifetime, receipts };
}

for (const entryFirst of [false, true]) {
  test("managed rebind preserves an in-flight peer answer, entry first: " + entryFirst, async t => {
    const { a, session, tick } = await setup(t);
    const remote = await session("remote", true, () => { throw Error("stale entrance"); });
    const id = (await a.tool({ op: "ask", name: "remote", text: "question" })).split(" ")[0];
    await tick();
    assert.equal(remote.rows()[0].replyTo, id);
    remote.rebind(() => { throw Error("new entrance"); }, entryFirst);
    remote.finish("answer");
    await tick();
    assert.deepEqual(a.rows().map(r => [r.kind, r.id, r.text]), [["reply", id, "answer"]]);
    a.finish();
    await tick();
    assert.equal(a.turns.length, 1);
    assert.equal(remote.turns.length, 1);
    // Reusing a live mailbox does not mean reusing an old authorization callback.
    await assert.rejects(remote.tool({ op: "list" }), /new entrance/);
  });
}

test("managed rebind retains a deferred reply's original destination", async t => {
  const { dm, b, tick, input, ask, answers } = await managed(t);
  input("ask main status");
  await ask();
  dm.finish();
  await tick();
  dm.rebind(() => { throw Error("not a new message"); });
  b.finish("answer for original DM");
  await tick();
  await tick();
  assert.deepEqual(answers, ["answer for original DM"]);
  assert.equal(dm.turns.length, 0);
});

test("one DM can send a request and a separate update without confirmation", async t => {
  const { dm, b, tick, auth, input, ask, receipts, answers } = await managed(t);
  input("Check the build first, then ask main to review it and pass along the test results.");
  const thread = (await ask("MAIN", "Can you review this build?")).split(" ")[0];
  await dm.tool({ op: "tell", thread, text: "All checks passed." });
  dm.finish();
  await tick();
  assert.deepEqual(auth, [undefined, undefined]);
  assert.ok(receipts.some(text => text.includes("main")));
  assert.deepEqual(b.rows().map(row => [row.thread, row.kind, row.text]), [
    [thread, "ask", "Can you review this build?"], [thread, "progress", "All checks passed."],
  ]);
  await b.tool({ op: "reply", id: thread, text: "Reviewed" });
  b.finish();
  await tick();
  assert.deepEqual(answers, ["Reviewed"]);
});

test("a follow-up uses the original thread after other inputs and alias reuse", async t => {
  const { dm, b, session, tick, input, ask, auth, answers } = await managed(t);
  input("Ask main for an update");
  const thread = (await ask()).split(" ")[0];
  dm.finish();
  await tick();
  b.finish("ready");
  await tick();
  input("Something else");
  dm.finish();
  await b.command("leave");
  const other = await session("main-replacement");
  await other.command("name main");
  input("Ask them about the remaining work");
  await dm.tool({ op: "ask", thread, text: "What's left?" });
  dm.finish();
  await tick();
  assert.deepEqual(auth, [undefined, undefined]);
  assert.equal(other.turns.length, 0);
  assert.equal(b.rows()[0].text, "What's left?");
  b.finish("nothing");
  await tick();
  assert.deepEqual(answers, ["ready", "nothing"]);
});

test("a DM can answer an interrupted request by id without a card", async t => {
  const { dm, b, tick, auth, input } = await managed(t);
  await dm.command("name bridge");
  const id = (await b.tool({ op: "ask", name: "bridge", text: "ETA?" })).split(" ")[0];
  await tick();
  dm.finish("", "aborted");
  input("Tell them Friday");
  await dm.tool({ op: "reply", id, text: "Friday" });
  dm.finish();
  await tick();
  assert.deepEqual(auth, [undefined]);
  assert.deepEqual(b.rows().map(r => [r.id, r.text]), [[id, "Friday"]]);
});

test("access is checked again on every send, including the same turn", async t => {
  const { dm, b, input, ask, tick, lifetime, receipts } = await managed(t);
  let allowed = true;
  input("Check progress", { check() { if (!allowed) throw Error("revoked"); } });
  const thread = (await ask()).split(" ")[0];
  allowed = false;
  await assert.rejects(dm.tool({ op: "tell", thread, text: "extra" }), /revoked/);
  await assert.rejects(dm.tool({ op: "list" }), /revoked/);
  allowed = true;
  lifetime.abort();
  await assert.rejects(ask(), /abort/i);
  await tick();
  assert.deepEqual(b.rows().map(r => r.text), ["status"]);
  assert.equal(receipts.length, 1);
});

test("a named send reaches whoever holds the name at delivery", async t => {
  const { dm, b, session, input, ask, tick, auth } = await managed(t);
  const other = await session("other");
  input("Ask main");
  await ask();
  dm.finish();
  input("Ask main again", { async check() {
    await b.command("leave");
    await other.command("name main");
  } });
  await ask("main", "update");
  dm.finish();
  await tick();
  assert.deepEqual(b.rows().map(r => r.text), ["status"]);
  assert.deepEqual(other.rows().map(r => r.text), ["update"]);
  assert.deepEqual(auth, [undefined, undefined]);
});

test("changing the current DM during an access check cancels the send", async t => {
  const { b, input, ask, tick, receipts } = await managed(t);
  input("Ask main", { check() { input("Stop"); } });
  await assert.rejects(ask(), /changed/);
  await tick();
  assert.equal(b.turns.length, 0);
  assert.deepEqual(receipts, []);
});

test("naming by tool needs a new decision for every change; reset never transfers an old reply", async t => {
  const { dm, b, input, auth, ask, tick, session } = await managed(t);
  input("Name this session alpha", { approve: true });
  await dm.tool({ op: "name", name: "alpha" });
  assert.match(auth.at(-1), /alpha/);
  assert.match(auth.at(-1), /resum|reopen|remember/i);
  assert.match(await b.command(""), /alpha/);
  dm.finish();
  input("Rename it beta");
  await assert.rejects(dm.tool({ op: "name", name: "beta" }), /denied/);
  assert(auth.at(-1).includes("alpha") && auth.at(-1).includes("beta"));
  assert.match(await b.command(""), /alpha/);
  dm.finish();
  input("ask main status");
  const id = (await ask()).split(" ")[0];
  dm.finish();
  await tick();
  dm.emit("session_shutdown", { reason: "quit" });
  const fresh = await session("fresh", false, () => ({
    signal: new AbortController().signal, async authorize() {},
  }));
  assert.doesNotMatch(await b.command(""), /alpha/);
  await fresh.command("name alpha");
  await assert.rejects(fresh.tool({ op: "ask", thread: id, text: "status" }), /Unknown/);
  b.finish("old answer");
  await tick();
  assert.equal(b.mail(id).state, "answered");
  assert.equal(fresh.turns.length, 0);
  await assert.rejects(b.tool({ op: "tell", thread: id, text: "progress" }), /offline/);
});

test("a queued managed input after local work binds its own one-use return address", async t => {
  const { session, b, tick } = await setup(t);
  const controller = new AbortController(), auth = [], deliveries = [];
  let available = true;
  const remote = await session("managed", false, () => {
    assert.ok(available);
    return { signal: controller.signal, async authorize(preview) { auth.push(preview); },
      defer: () => async text => { deliveries.push(text); } };
  });
  remote.emit("before_agent_start", { messageType: "user" });
  remote.start({ role: "user", content: "local" });
  remote.start({ role: "custom", customType: "memory", content: "context" });
  await remote.tool({ op: "list" });
  assert.equal(auth.length, 0);
  remote.start({ role: "assistant" });
  remote.start({ role: "custom", customType: "managed-input", content: "admin" });
  await remote.tool({ op: "ask", name: "main", text: "status" });
  assert.deepEqual(auth, [undefined]);
  remote.finish("sent");
  available = false;
  await tick();
  await b.tool({ op: "tell", thread: b.rows()[0].thread, text: "progress" });
  await tick();
  remote.finish("local-only");
  assert.deepEqual(deliveries, []);
  b.finish("answer");
  await tick(); await tick();
  assert.deepEqual(deliveries, ["answer"]);
  assert.equal(remote.turns.length, 1);
});

test("steering or a queued prompt cannot leak its answer to a peer", async t => {
  const { a, b, tick } = await setup(t);
  const id = (await a.tool({ op: "ask", name: "main", text: "queued" })).split(" ")[0];
  await tick();
  b.start({ role: "assistant" });
  b.start({ role: "user", content: "private request" });
  b.finish("secret answer");
  await tick();
  assert.equal(a.mail(id).state, "interrupted");
  assert.equal(a.mail(id).answer, null);
  assert.doesNotMatch(a.turns[0].content, /secret/);
});

for (const reason of ["aborted", "length", "error", "toolUse"]) {
  test("never forward incomplete output: " + reason, async t => {
    const { a, b, tick } = await setup(t);
    await a.tool({ op: "ask", name: "main", text: "status" });
    await tick();
    b.finish("internal details", reason);
    await tick(); await tick();
    assert.equal(a.rows()[0].kind, "interrupted");
    assert.equal(b.turns.length, 1);
    assert.doesNotMatch(a.turns[0].content, /internal/);
  });
}

test("locked reply storage retries only the write; restart never repeats work", async t => {
  const { a, b, session, lock, tick } = await setup(t);
  const id = (await a.tool({ op: "tell", name: "main", text: "test" })).split(" ")[0];
  await tick();
  const db = lock();
  try { b.finish("completed"); await tick(); }
  finally { db.close(); }
  await tick(); await tick();
  assert.equal(b.turns.length, 1);
  assert.equal(a.mail(id).answer, "completed");
  b.emit("session_shutdown");
  const resumed = await session("main", false);
  await tick();
  assert.equal(resumed.turns.length, 0);
  assert.equal(a.turns.length, 1);
});

test("accepted delivery survives alias changes, startup contention and duplicate calls", async t => {
  const { a, b, session, tick, lock } = await setup(t);
  const request = { op: "ask", name: "main", text: "old" };
  const first = await a.tool(request, "same");
  assert.equal(await a.tool(request, "same"), first);
  b.emit("session_shutdown");
  await assert.rejects(a.tool(request, "new"), /offline/);
  const db = lock();
  let resumed;
  try { resumed = await session("main", false); }
  finally { db.close(); }
  await tick();
  resumed.draft = "busy";
  await resumed.command("name other");
  const replacement = await session("replacement", false);
  await replacement.command("name main");
  resumed.draft = "";
  await tick();
  assert.equal(replacement.turns.length, 0);
  assert.deepEqual(resumed.rows().map(r => r.text), ["old"]);
  resumed.finish("confirmed");
  await tick();
  assert.equal(a.rows()[0].text, "confirmed");
});

for (const reason of ["resume", "startup", "reload"]) {
  test("leave during busy " + reason + " forgets the alias without losing accepted mail", async t => {
    const { a, b, lock, tick } = await setup(t);
    await a.tool({ op: "ask", name: "main", text: "pending" });
    b.emit("session_shutdown", { reason: reason === "reload" ? "reload" : "quit" });
    if (reason === "startup") b.flag = "Blue";
    const db = lock();
    try {
      b.emit("session_start", { reason });
      await b.command("leave");
      await tick();
    } finally { db.close(); }
    if (reason === "reload") {
      // Leave must release the live reload reservation even before the retry.
      await a.command("name main");
      assert.match(a.status, /main/);
      await a.command("leave");
    }
    await tick();
    await tick();
    assert.equal(b.status, undefined);
    assert.equal(await a.command(""), "No online peers.");
    assert.deepEqual(b.rows().map(r => r.text), ["pending"]);
    b.finish("still here");
    await tick();
    assert.equal(a.rows()[0].text, "still here");
    b.emit("session_shutdown", { reason: "quit" });
    b.emit("session_start", { reason: "resume" });
    assert.equal(b.status, undefined);
    assert.equal(await a.command(""), "No online peers.");
  });
}

test("leave wins the race with a startup retry without first claiming a conflicting name", async t => {
  const { a, b, lock, tick } = await setup(t);
  b.emit("session_shutdown", { reason: "quit" });
  await a.command("name main");
  const db = lock();
  try { b.emit("session_start", { reason: "resume" }); }
  finally { db.close(); }
  const before = b.notices.length;
  await b.command("leave");
  assert.equal(b.notices.slice(before).some(message => message.includes("main")), false);
  await b.command("name replacement");
  await tick();
  assert.match(b.status, /replacement/);
  assert.match(a.status, /main/);
});

test("the first command during a startup retry cannot publish a saved alias instead of the launch name", async t => {
  const { a, b, lock, tick } = await setup(t);
  b.emit("session_shutdown");
  b.flag = "Blue";
  const db = lock();
  try { b.emit("session_start", { reason: "startup" }); }
  finally { db.close(); }
  await b.command("");
  assert.equal(await a.command(""), "Blue");
  await tick();
  assert.equal(await a.command(""), "Blue");
});

test("a launch name is applied once, not after a live rename or reload", async t => {
  const { a, b, lock, tick } = await setup(t);
  b.emit("session_shutdown");
  b.flag = "Blue";
  b.emit("session_start", { reason: "startup" });
  assert.match(b.status, /Blue/);
  await b.command("name Alice");
  b.emit("session_shutdown", { reason: "reload" });
  const db = lock();
  try { b.emit("session_start", { reason: "reload" }); }
  finally { db.close(); }
  await a.command("name Alice");
  assert.equal(a.status, undefined);
  await tick();
  assert.match(b.status, /Alice/);
  b.emit("session_tree", { oldLeafId: "a", newLeafId: "b" });
  await tick();
  assert.match(b.status, /Alice/); // Moving within the live session is not an exit.
});

test("a reload reservation ends on a switch, including while startup is retrying", async t => {
  const { a, b, lock } = await setup(t);
  b.emit("session_shutdown", { reason: "reload" });
  b.id = "different";
  b.emit("session_start", { reason: "resume" });
  assert.equal(b.status, undefined);
  await a.command("name main");
  assert.match(a.status, /main/);

  a.emit("session_shutdown", { reason: "reload" });
  const db = lock();
  try {
    a.emit("session_start", { reason: "reload" });
    a.emit("session_shutdown", { reason: "quit" });
  } finally { db.close(); }
  await b.command("name main");
  assert.match(b.status, /main/);
});

test("a fork or session switch never inherits a name or reapplies the launch flag", async t => {
  const { a, b } = await setup(t);
  b.flag = "old";
  for (const reason of ["fork", "new", "resume"]) {
    await b.command("name Alice");
    b.id = reason; // Pi assigns a distinct session identity, even for a fork.
    b.emit("session_start", { reason });
    assert.equal(b.status, undefined);
    await assert.rejects(a.tool({ op: "ask", name: "Alice", text: "new work" }));
  }
});

test("named peers use their alias alone in confirmations, contacts, messages and replies", async t => {
  const { a, b, tick } = await setup(t);
  const named = await a.command("name 小蓝");
  assert.ok(named.includes("小蓝") && named.trim() !== "小蓝");
  assert.doesNotMatch(named, /#/);

  const conflict = await a.command("name ＭＡＩＮ");
  assert.match(conflict, /main/i);
  assert.doesNotMatch(conflict, /^Error:|#/);
  assert.equal(a.status, "😎 小蓝");
  const contacts = await a.command("");
  assert.equal(contacts, await a.tool({ op: "list" }));
  assert.doesNotMatch(contacts, /#/);
  assert.deepEqual(contacts.split("\n").map(line => line.split(" ")[0]).sort(), ["main", "小蓝"]);

  const ask = { op: "ask", name: "MAIN", text: "Review #12345678" };
  const sent = await a.definition.execute("named", ask);
  assert.equal(sent.details.to, "main");
  assert.doesNotMatch(render(a, ask, sent, true), /(?:main|小蓝)#/);
  await tick();
  const [request] = b.rows();
  assert.equal(request.from, "小蓝");
  assert.equal(request.text, ask.text);
  const answer = await b.definition.execute("answer", { op: "reply", id: request.replyTo, text: "OK" });
  assert.equal(answer.details.to, "小蓝");
  assert.doesNotMatch(answer.content[0].text, /小蓝#/);
  b.finish();
  await tick();
  assert.equal(a.rows()[0].from, "main");
  assert.equal(a.rows()[0].text, "OK");
});

test("names are cancellable, completion never offers control commands or modifies text", async t => {
  const { a, b } = await setup(t);
  for (let i = 0; i < 2; i++)
    await assert.rejects(a.tool({ op: "name", name: "guest" }), /Cancelled/);
  assert.equal(a.status, undefined);
  assert.doesNotMatch(await b.command(""), /guest/);
  a.agree = true;
  const confirmation = await a.tool({ op: "name", name: "guest" });
  assert.ok(confirmation.includes("guest") && confirmation.trim() !== "guest");
  assert.doesNotMatch(confirmation, /#/);
  assert.match(a.choices[0].title, /resum|reopen|remember/i);
  assert.equal(a.choices[0].options.blockedKind, "permission");
  assert.equal(a.status, "😎 guest");
  assert.equal(b.status, "😎 main");
  assert.deepEqual(b.complete("na").map(r => r.value), ["name "]);
  assert.equal(b.complete("ask gu"), null);
  assert.equal(b.complete("tell guest draft"), null);
  const options = a.complete("").map(r => r.value.trim());
  assert.deepEqual(options, ["name", "leave"]);
  const help = await a.command("?");
  assert.deepEqual(help.match(/\/peer[^—]+/g).map(s => s.trim()), ["/peer", "/peer name <alias>", "/peer leave"]);
  for (const op of ["list", "tell main hello", "ask main hello", "inbox", "sent", "read", "reply", "decline", "help", "clean"])
    assert.equal(await a.command(op), help);
  assert.ok((await a.command("")).split("\n").includes("main"));
  for (const op of ["inbox", "sent", "read", "decline", "allow", "permit", "revoke", "auto", "handle", "wait"])
    await assert.rejects(a.tool({ op }), /Unknown peer operation/);
});

// A trigger can be deferred past another run or removed from Pi's queue.
// Neither a timer nor an unrelated settlement proves delivery.
for (const first of ["result", "request"]) {
  for (const separate of [true, false]) {
    test("late result and a new request: " + first + " first, separate answers: " + separate, async t => {
      const { a, b, session, tick } = await setup(t);
      await a.command("name Alice");
      const c = await session("visitor");
      await a.tool({ op: "ask", name: "main", text: "review" });
      await tick();
      a.drop = true;
      b.finish("private result");
      await tick();
      await c.tool({ op: "ask", name: "Alice", text: "public?" });
      a.emit("session_tree");
      a.emit("agent_settled");
      await tick();
      assert.equal(a.turns.length, 1);
      a.emit("agent_start");
      a.finish("unrelated");
      await tick();
      assert.equal(a.turns.length, 2);
      const [result, request] = a.turns;
      const { replyTo } = a.rows()[0];
      const order = first === "result" ? [result, request] : [request, result];
      for (const input of order) {
        const event = delivery(input);
        a.start(event.message);
        if (separate) a.answer(input === request ? "public answer" : "private summary");
      }
      a.finish("private verification");
      assert.equal(c.mail(replyTo).answer, separate ? "public answer" : null);
      assert.equal(c.mail(replyTo).state, separate ? "answered" : "interrupted");
    });
  }
}

test("a stop seals every reply route even through rebinding and later custom input", async t => {
  const { a, b, tick } = await setup(t);
  for (const text of ["one", "two", "three"]) await a.tool({ op: "ask", name: "main", text });
  await tick();
  const [first, second, third] = b.rows();
  b.start({ role: "custom", customType: "context" });
  const answer = (row, text) => b.tool({ op: "reply", id: row.id, text });
  await answer(first, "first");
  await answer(second, "second");
  b.answer("");
  b.emit("session_start", { reason: "startup" });
  await assert.rejects(answer(third, "private"));
  b.start({ role: "custom", customType: "notice" });
  await assert.rejects(answer(third, "private again"));
  assert.equal(a.mail(first.id).answer, "first");
  assert.equal(a.mail(second.id).answer, "second");
  assert.equal(a.mail(third.id).state, "interrupted");
  b.start({ role: "user", content: "finish the third request" });
  await answer(third, "third");
  assert.equal(a.mail(third.id).answer, "third");
});

test("a retry and a tool call do not seal the current response", async t => {
  const { a, b, tick } = await setup(t);
  await a.tool({ op: "ask", name: "main", text: "status" });
  await tick();
  b.answer("incomplete", "error");
  b.answer("", "toolUse");
  await b.tool({ op: "tell", thread: b.rows()[0].thread, text: "checking" });
  b.finish("ready");
  await tick();
  assert.deepEqual(a.rows().map(r => r.text), ["checking", "ready"]);
});

test("a managed follow-up after a peer answer uses its own permission and return path before settlement", async t => {
  const { a, b, session, tick } = await setup(t);
  const checks = [], answers = [];
  let allowed = false;
  const s = await session("remote", true, () => ({
    signal: new AbortController().signal, authorize: async preview => {
      checks.push(preview);
      if (!allowed) throw Error("revoked");
    },
    defer: () => async answer => answers.push(answer),
  }));
  await a.tool({ op: "ask", name: "remote", text: "hello" });
  await tick();
  s.answer("public");
  s.start({ role: "custom", customType: "managed-input" });
  const ask = () => s.tool({ op: "ask", name: "main", text: "private" });
  await assert.rejects(ask, /revoked/);
  await tick();
  assert.equal(b.turns.length, 0);
  assert.equal(a.rows()[0].text, "public");
  allowed = true;
  s.start({ role: "custom", customType: "managed-input" });
  await ask();
  s.finish("sent");
  await tick();
  assert.deepEqual(checks, [undefined, undefined]);
  assert.equal(b.rows()[0].text, "private");
  b.finish("private result");
  await tick();
  assert.deepEqual(answers, ["private result"]);
  assert.equal(a.turns.length, 1);
});

for (const change of ["trust", "mode", "file"]) {
  test("a rebind releases an invalidated local session: " + change, async t => {
    const { a, b } = await setup(t);
    const old = b.definition;
    if (change === "trust") b.untrusted = true;
    if (change === "mode") b.mode = "rpc";
    if (change === "file") b.file += ".new";
    b.emit("session_start", { reason: "startup" });
    if (change !== "file") assert.equal(b.complete(""), null);
    await assert.rejects(old.execute("stale", { op: "list" }));
    await assert.rejects(a.tool({ op: "ask", name: "main", text: "new work" }));
  });
}

for (const interruption of ["abort", "toolUse", "error"]) {
  test("only the initial context belongs to a peer trigger: " + interruption, async t => {
    const { a, b, tick } = await setup(t);
    b.drop = true;
    await a.tool({ op: "ask", name: "main", text: "review" });
    await tick();
    const [offer] = b.turns;
    b.emit("before_agent_start", { messageType: "custom", message: delivery(offer).message });
    if (interruption === "abort") {
      b.emit("agent_settled", { aborted: true });
      b.emit("before_agent_start", { messageType: "custom", message: { role: "custom", customType: "other" } });
    }
    b.receive();
    if (interruption !== "abort") b.answer("partial", interruption);
    b.start({ role: "custom", customType: "another" });
    b.finish("private");
    assert.equal(a.mail(b.rows()[0].id).state, "interrupted");
  });
}
