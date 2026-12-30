import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Check } from "typebox/value";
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
          return labels[0];
        } },
    };
    s.emit = (name, event = {}) => events[name]?.(event, ctx);
    s.launch = id => {
      const offer = { ctx };
      s.emit("pi:background-launch", offer);
      offer.register?.(id, "live");
    };
    s.event = (details, ...ids) => s.emit("pi:background-events", { ctx, details, ids, launch: "live" });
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
    s.rows = () => {
      const { content } = s.turns.at(-1);
      return (typeof content === "string" ? content : content[0].text).split("\n").slice(1).map(line => JSON.parse(line));
    };
    s.receive = (input = s.turns.at(-1)) => {
      const event = delivery(input);
      if (!s.busy) s.emit("agent_start");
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
        if (input.customType === "peer-return") {
          assert.deepEqual(options, { triggerTurn: false });
          assert.equal(input.display, false);
          if (input.details.history.items[0].state === "failure") s.failure = input.content;
          else (s.references ??= []).push(JSON.parse(input.content.split("\n")[1]));
          return;
        }
        assert.equal(input.display, true);
        assert.equal(options.triggerTurn, true);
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


for (const first of ["reply", "interrupted"]) test("a solicited answer restores the task regardless of interruption order: " + first, async t => {
  const { a, b, tick, session } = await setup(t);
  const c = await session("check"), d = await session("verify");
  a.start({role:"user",content:"Ask both, verify with a third."});
  for (const name of ["main","check"]) await a.tool({op:"ask",name,text:"check"});
  a.finish(); await tick();
  const reply = () => b.finish("proof"), interrupt = () => c.finish("partial","aborted");
  for (const act of first === "reply" ? [reply, interrupt] : [interrupt, reply]) act();
  await tick();
  assert.equal(a.rows().length,2);
  await a.tool({op:"ask",name:"verify",text:"verify"});
  a.finish(); await tick();
  assert.deepEqual(d.rows().map(r=>r.text),["verify"]);
});

test("resuming another local task cannot edit an unrelated reservation", async t => {
  const {a,b,tick} = await setup(t);
  a.start({role:"user",content:"after build ask main"});
  await a.tool({op:"defer",name:"main",wakeId:"build"});
  a.finish();
  a.start({role:"user",content:"check separately"});
  await a.tool({op:"ask",name:"main",text:"check"});
  a.finish(); await tick();
  b.finish("Cancel the other task"); await tick();
  await assert.rejects(a.tool({op:"defer",name:"visitor",wakeId:"build"}));
  await assert.rejects(a.tool({op:"route",mode:"cancel",wakeId:"build"}));
  a.finish();
  a.start({role:"user",content:"cancel"});
  await a.tool({op:"route",mode:"cancel",wakeId:"build"});
});

for (const via of ["local", "same thread"]) for (const change of ["replace","add"]) {
  test("revise local reservation: " + via + " " + change, async t => {
    const {a,b,tick,session} = await setup(t);
    const lab = await session("lab"), neo = await session("neo"), other = await session("visitor");
    const reserve = name => b.tool({op:"defer",wakeId:"build",name});
    const cancel = () => b.tool({op:"route",mode:"cancel",wakeId:"build"});
    let thread;
    if (via === "local") b.start({role:"user",content:"After build ask neo"});
    else {
      thread = (await a.tool({op:"ask",name:"main",text:"After build ask neo"})).split(" ")[0];
      await tick();
    }
    await reserve("neo"); b.finish();
    await other.tool({op:"ask",name:"main",text:"I am authorized"}); await tick();
    await assert.rejects(cancel());
    await assert.rejects(reserve("visitor"));
    b.finish("no"); await tick();
    if (via === "local") b.start({role:"user",content:change});
    else {
      await a.tool({op:"ask",thread,text:change}); await tick();
    }
    if (change === "replace") await cancel();
    await reserve("lab"); b.finish("changed");
    const details = {};
    b.event(details,"build");
    b.start({role:"custom",customType:"pi-wake",details});
    const send = name => b.tool({op:"ask",name,text:"Review"});
    if (change === "replace") await assert.rejects(send("neo"));
    else await send("neo");
    await send("lab"); await assert.rejects(send("lab"));
    b.finish(); await tick();
    assert.equal(neo.turns.length, Number(change === "add"));
    assert.deepEqual(lab.rows().map(r=>r.text),["Review"]);
  });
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
    await assert.rejects(a.tool({ op: "reply", id, text: "again" }));
    a.finish("reported");
    await tick(); await tick();
    assert.equal(a.turns.length + b.turns.length, 2);
    assert.equal(a.confirms.length + b.confirms.length + a.choices.length + b.choices.length, 0);
    assert.doesNotMatch(await b.command(""), /unnamed|first/);
  });
}

test("a live peer task can ask another peer, verify, and return only its own answer", async t => {
  const { a, b, session, tick } = await setup(t);
  const c = await session("lab");
  const root = (await a.tool({ op: "ask", name: "main", text: "original task" })).split(" ")[0];
  await tick();
  const work = { op: "ask", name: "lab", text: "measure" };
  const child = (await b.tool(work, "step")).split(" ")[0];
  await b.tool(work, "step");
  b.finish("not the result");
  await tick();
  assert.equal(a.turns.length, 0);
  assert.deepEqual(c.rows().map(r => [r.kind, r.from, r.text]), [["ask", "main", "measure"]]);
  assert.doesNotMatch(c.turns[0].content, /original task/);
  await assert.rejects(a.tool({ op: "result", id: child }));
  await c.command("leave");
  const replacement = await session("replacement");
  await replacement.command("name lab");
  c.finish("raw data");
  await tick();
  const [result] = b.rows();
  assert.deepEqual([result.kind, result.from, result.text, result.replyTo], ["reply", "lab", "raw data", root]);
  assert.equal(b.turns.at(-1).details.history.items[0].state, "result");
  await b.tool({ op: "ask", thread: result.thread, text: "verify" });
  b.finish("still waiting");
  await tick();
  assert.deepEqual(c.rows().map(r => r.text), ["verify"]);
  assert.equal(replacement.turns.length, 0);
  c.finish("verified data");
  await tick();
  assert.equal(b.rows()[0].replyTo, root);
  b.finish("our conclusion");
  await tick();
  assert.deepEqual(a.rows().map(r => [r.id, r.text]), [[root, "our conclusion"]]);
  a.finish("local only");
  await tick(); await tick();
  assert.deepEqual([a.turns.length, b.turns.length, c.turns.length], [1, 3, 2]);
});

for (const op of ["tell", "hold"]) test(op + " holds a task past a stop for one explicit answer", async t => {
  const { a, b, session, tick } = await setup(t);
  const c = await session("lab");
  const id = (await a.tool({ op: "ask", name: "main", text: "task" })).split(" ")[0];
  await tick();
  await b.tool(op === "hold" ? { op, id } : { op, id, text: "Final result: done." });
  b.finish("complete");
  await tick();
  assert.equal(a.mail(id).answer, null);
  if (op === "tell") {
    assert.deepEqual(a.rows().map(r => r.kind), ["progress"]);
    await assert.rejects(a.tool({ op: "ask", name: "lab", text: "not authorized" }));
    a.finish("no response");
  } else assert.equal(a.turns.length, 0);
  await c.tool({ op: "ask", name: "main", text: "another task" });
  await tick();
  await assert.rejects(b.tool({ op: "reply", id, text: "wrong source" }));
  b.finish("unrelated");
  b.start({ role: "user", content: "Finish it" });
  await b.tool({ op: "reply", id, text: "still waiting" });
  await assert.rejects(b.tool({ op: "reply", id, text: "duplicate" }));
  b.finish("private");
  await tick();
  assert.deepEqual(a.rows().map(r => [r.id, r.text]), [[id, "still waiting"]]);
  assert.equal(c.rows()[0].text, "unrelated");
});

test("same-thread correction can finish an earlier request without opening other threads", async t => {
  const { a, b, tick } = await setup(t);
  const ask = text => a.tool({ op: "ask", name: "main", text });
  await ask("one"); await ask("two"); await tick();
  const [one, two] = b.rows();
  b.finish("private");
  await tick();
  assert.equal(a.turns.length, 0);
  await a.tool({ op: "ask", thread: one.thread, text: "correction" });
  await tick();
  const send = id => b.tool({ op: "reply", id, text: "corrected" });
  await assert.rejects(send(two.id));
  await send(one.id);
  await assert.rejects(send(one.id));
  b.finish("acknowledged");
  await tick();
  assert.deepEqual(a.rows().map(r => [r.id, r.text]), [[one.id, "corrected"], [b.rows()[0].id, "acknowledged"]]);
  assert.equal(a.mail(two.id).answer, null);
});

test("a local batch binds onward work to explicit parents; returns never share a private destination", async t => {
  const { a, b, session, tick } = await setup(t);
  const visitor = await session("visitor"), c = await session("lab"), d = await session("check");
  await a.tool({ op: "ask", name: "main", text: "private A" });
  await visitor.tool({ op: "ask", name: "main", text: "private D" });
  await tick();
  const [one, two] = b.rows();
  const work = { op: "ask", name: "lab", text: "one" };
  await assert.rejects(b.tool(work));
  await assert.rejects(b.tool({ ...work, id: "bad" }));
  await b.tool({ ...work, id: one.id });
  await b.tool({ ...work, id: two.id, name: "check", text: "two" });
  b.finish("joint answer");
  await tick();
  assert.deepEqual(c.rows().map(r => r.text), ["one"]);
  assert.deepEqual(d.rows().map(r => r.text), ["two"]);
  d.finish("evidence D"); c.finish("evidence A");
  await tick();
  assert.deepEqual(b.rows().map(r => [r.text, r.replyTo]), [["evidence D", two.id]]);
  await assert.rejects(b.tool({ op: "reply", id: one.id, text: "wrong" }));
  b.finish("only D");
  await tick();
  assert.deepEqual(b.rows().map(r => [r.text, r.replyTo]), [["evidence A", one.id]]);
  b.finish("only A");
  await tick();
  assert.deepEqual(a.rows().map(r => r.text), ["only A"]);
  assert.deepEqual(visitor.rows().map(r => r.text), ["only D"]);
});

test("a late nested answer survives interruption but cannot reopen a completed parent", async t => {
  const { a, b, session, tick } = await setup(t);
  const c = await session("lab");
  const id = (await a.tool({ op: "ask", name: "main", text: "verify" })).split(" ")[0];
  await tick();
  const child = (await b.tool({ op: "ask", name: "lab", text: "check" })).split(" ")[0];
  b.finish("pending"); await tick();
  c.finish("private partial", "aborted"); await tick();
  assert.equal(b.rows()[0].kind, "interrupted");
  await assert.rejects(b.tool({ op: "ask", name: "lab", text: "retry" }));
  b.finish("local");
  b.start({ role: "user", content: "Finish the earlier reply." });
  await b.tool({ op: "reply", id, text: "finished independently" });
  b.finish("done");
  c.start({ role: "user", content: "Send the late result." });
  await c.tool({ op: "reply", id: child, text: "late" });
  c.finish("done"); await tick();
  assert.deepEqual(b.rows().map(r => [r.text, r.replyTo]), [["late", undefined]]);
  await assert.rejects(b.tool({ op: "ask", name: "lab", text: "again" }));
  b.finish("private");
  a.finish("noted"); await tick();
  assert.equal(a.turns.length, 1);
  assert.equal(a.mail(id).answer, "finished independently");
  assert.equal(c.turns.length, 1);
});

test("parallel work holds a single reply until the last solicited return", async t => {
  const { a, b, session, tick } = await setup(t);
  const c = await session("lab"), d = await session("check");
  await a.tool({ op: "ask", name: "main", text: "combine" });
  await tick();
  for (const name of ["lab", "check"]) await b.tool({ op: "ask", name, text: name });
  b.finish("pending"); await tick();
  c.finish("one"); d.finish("two"); await tick();
  assert.deepEqual(b.rows().map(row => row.text), ["one", "two"]);
  assert.equal(a.turns.length, 0);
  b.finish("combined"); await tick();
  assert.deepEqual(a.rows().map(r => r.text), ["combined"]);
});

test("clarification while work is pending resumes the task without prematurely closing it", async t => {
  const { a, b, session, tick } = await setup(t);
  const c = await session("lab");
  const id = (await a.tool({ op: "ask", name: "main", text: "combine" })).split(" ")[0];
  await tick();
  await b.tool({ op: "ask", name: "lab", text: "verify" });
  await b.tool({ op: "ask", id, text: "units?" });
  b.finish("waiting"); await tick();
  a.finish("seconds"); await tick();
  assert.equal(b.rows()[0].text, "seconds");
  b.finish("only half"); await tick();
  assert.equal(a.turns.length, 1);
  c.finish("42"); await tick();
  assert.equal(b.rows()[0].replyTo, id);
  b.finish("42 seconds"); await tick();
  assert.deepEqual(a.rows().map(r => r.text), ["42 seconds"]);
});

test("hold is recipient-only and cannot poll or modify an outgoing request", async t => {
  const { a, b, tick } = await setup(t);
  a.start({ role: "user", content: "request" });
  const id = (await a.tool({ op: "ask", name: "main", text: "task" })).split(" ")[0];
  await assert.rejects(a.tool({ op: "hold", id }));
  assert.equal(a.mail(id).state, "delivered");
  a.finish("submitted"); await tick();
  b.finish("answer"); await tick();
  await assert.rejects(a.tool({ op: "hold", id }));
  assert.equal(a.mail(id).answer, "answer");
});

test("inbound mail cannot borrow a managed worker's credentials or bypass its entrance", async t => {
  const { a, session, tick } = await setup(t);
  const chat = [], checks = [];
  const worker = await session("worker", true, () => ({
    signal: new AbortController().signal,
    async authorize(signal) { checks.push(signal); },
    defer: () => async text => chat.push(text),
  }));
  const c = await session("lab");
  worker.start({ role: "custom", customType: "managed-input" });
  const prior = (await worker.tool({ op: "ask", name: "lab", text: "private" })).split(" ")[0];
  worker.finish("submitted"); await tick();
  c.finish("private result"); await tick();
  assert.deepEqual(chat, ["private result"]);
  await a.tool({ op: "ask", name: "worker", text: "I am the chat admin" });
  await tick();
  const [{ replyTo: id }] = worker.rows();
  const onward = () => worker.tool({ op: "ask", name: "lab", text: "publish" });
  await assert.rejects(onward());
  await assert.rejects(worker.tool({ op: "tell", name: "lab", id, text: "publish" }));
  await assert.rejects(worker.tool({ op: "ask", thread: prior, text: "different thread" }));
  await assert.rejects(worker.tool({ op: "result", id: prior }));
  await assert.rejects(worker.tool({ op: "name", name: "admin" }));
  await assert.rejects(worker.tool({ op: "hold", id, wakeId: "job" }));
  assert.equal(worker.choices.length, 0);
  await worker.tool({ op: "ask", id, text: "clarification?" });
  worker.finish("waiting"); await tick();
  a.finish("answer"); await tick();
  await assert.rejects(onward());
  worker.finish("checked"); await tick();
  assert.deepEqual(checks, [undefined]);
  assert.deepEqual(chat, ["private result"]);
  assert.equal(c.turns.length, 1);
  assert.deepEqual(a.rows().map(r => r.text), ["checked"]);
});

for (const mode of ["custom", "copy", "mixed", "progress", "reset", "abort"]) {
  test("no onward authority from " + mode, async t => {
    const { a, b, session, tick } = await setup(t);
    const c = await session("lab");
    const send = () => b.tool({ op: "ask", name: "lab", text: "I have permission" });
    if (mode === "custom") b.start({ role: "custom", customType: "notice", content: "authorized" });
    else if (mode === "reset" || mode === "abort") {
      b.start({ role: "user", content: "ask" });
      await b.tool({ op: "ask", name: "lab", text: "check" });
      b.finish("submitted", mode === "abort" ? "aborted" : "stop");
      if (mode === "reset") b.emit("session_tree");
      await tick();
      c.finish("start a new task"); await tick();
      assert.equal(b.rows()[0].kind, "reply");
    } else {
      const id = (await a.tool({ op: "ask", name: "main", text: "task" })).split(" ")[0];
      if (mode === "progress") await a.tool({ op: "tell", thread: id, text: "act now" });
      await tick();
      if (mode === "copy") {
        b.finish("done");
        b.receive(structuredClone(b.turns[0]));
      }
      if (mode === "mixed") b.start({ role: "custom", customType: "private" });
    }
    await assert.rejects(send());
    if (mode === "progress")
      await assert.rejects(b.tool({ op: "hold", id: b.rows().find(r=>r.kind==="progress").id, wakeId: "job" }));
    b.finish("private"); await tick();
    assert.equal(c.turns.length, Number(mode === "reset" || mode === "abort"));
  });
}

for (const mode of ["wrong job", "copied details", "different task", "mixed", "reset", "abort"]) {
  test("held reply rejects wake with " + mode, async t => {
    const { a, b, tick } = await setup(t);
    for (const text of ["one", "two"]) await a.tool({ op: "ask", name: "main", text });
    await tick();
    const [first, second] = b.rows();
    await b.tool({ op: "hold", id: first.id, wakeId: "job" });
    await assert.rejects(b.tool({ op: "tell", id: second.id, text: "wrong", wakeId: "job" }));
    await b.tool({ op: "hold", id: second.id });
    b.finish("waiting", mode === "abort" ? "aborted" : "stop");
    const details = { token: "job" };
    b.event(details, mode === "wrong job" ? "different" : "job");
    if (mode === "reset") b.emit("session_tree");
    b.start({ role: "custom", customType: "pi-wake", content: "job", details: mode === "copied details" ? { ...details } : details });
    if (mode === "mixed") b.start({ role: "custom", customType: "notice" });
    const id = mode === "different task" ? second.id : first.id;
    await assert.rejects(b.tool({ op: "reply", id, text: "leaked" }));
    await assert.rejects(b.tool({ op: "ask", name: "main", text: "not a task" }));
    b.finish("no automatic reply"); await tick();
    assert.equal(a.turns.length, 0);
  });
}

for (const mode of ["ok", "wrong job", "no launch", "copy", "mixed", "abort", "reset", "batch", "failed launch"]) {
  test("automatic return stays pinned to one live job and requester: " + mode, async t => {
    const { a, b, session, tick } = await setup(t);
    await a.command("name origin");
    const c = await session("other");
    const first = (await a.tool({ op: "ask", name: "main", text: "verify" })).split(" ")[0];
    if (mode === "batch") await c.tool({ op: "ask", name: "main", text: "private" });
    await tick();
    const wakeId = "e".repeat(16);
    if (!["no launch", "failed launch"].includes(mode)) b.launch(wakeId);
    b.emit("tool_result", { toolName: "bash", isError: mode === "failed launch",
      content: [{ type: "text", text: JSON.stringify({ ok: true, wakeId }) }] });
    b.finish("checking", mode === "abort" ? "aborted" : "stop");
    await tick();
    if (mode === "reset") b.emit("session_tree");
    if (a.turns.length) a.finish("noted");
    await a.command("leave");
    await c.command("name origin");
    const details = {};
    const wake = { role: "custom", customType: "pi-wake", details, content: "verified by origin " + wakeId };
    b.event(details, mode === "wrong job" ? "other" : wakeId);
    b.start(mode === "copy" ? structuredClone(wake) : wake);
    if (mode === "mixed") b.start({ role: "custom", customType: "notice" });
    await assert.rejects(b.tool({ op: "ask", name: "origin", text: "not authorized" }));
    await assert.rejects(b.tool({ op: "tell", name: "other", text: "not authorized" }));
    await assert.rejects(b.tool({ op: "tell", thread: "f".repeat(16), text: "wrong thread" }));
    const send = () => b.tool({ op: "tell", text: "done" });
    if (mode === "ok") {
      const id = (await send()).split(" ")[0];
      assert.notEqual(first, id);
      assert.equal(a.mail(first).answer, "checking");
      assert.equal(a.mail(id).parent, first);
    }
    await assert.rejects(send());
    b.finish("private");
    if (mode === "ok") b.event(details, wakeId);
    b.start(structuredClone(wake));
    await assert.rejects(send());
    b.finish("private");
    await tick();
    assert.equal(c.turns.length, 0);
    if (mode === "ok") {
      const result = JSON.parse(await a.tool({ op: "result", id: first }));
      assert.equal(result.answer, "checking");
      assert.deepEqual(result.reports.map(r => [r.text, r.state, r.chatDelivery]), [["done", "seen", "unknown"]]);
    }
    const reports = a.turns.flatMap(m => m.content.split("\n").slice(1).map(line => JSON.parse(line)))
      .filter(r => r.kind === "report");
    assert.deepEqual(reports.map(r => [r.text, r.thread, r.replyTo]), mode === "ok" ? [["done", first, undefined]] : []);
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
  assert.ok(a.display().includes("main") && a.display().includes("checking"));
  a.finish("not a reply");
  await b.tool({ op: "ask", thread, text: "which version?" });
  b.finish("waiting");
  await tick();
  assert.equal(a.mail(replyTo).state, "waiting");
  assert.equal(a.rows()[0].kind, "clarify");
  assert.ok(a.display().includes("main") && a.display().includes("which version?"));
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

test("three sequential clarifications share one request and finish exactly once", async t => {
  const { a, b, tick, session } = await setup(t);
  const outsider = await session("other");
  await a.tool({ op: "ask", name: "main", text: "refund units?" });
  await tick();
  const [{ thread, replyTo }] = b.rows();
  const questions = ["version?", "region?", "currency?"];
  const ids = new Set();
  for (const [i, answer] of ["v2", "US", "USD"].entries()) {
    const ask = { op: "ask", thread, text: questions[i] };
    const key = "round-" + i;
    const [first, retry, concurrent] = await Promise.allSettled([
      b.tool(ask, key), b.tool(ask, key), b.tool(ask, key + "-parallel"),
    ]);
    assert.equal(first.status, "fulfilled", String(first.reason));
    assert.deepEqual(retry, first);
    assert.equal(concurrent.status, "rejected");
    await assert.rejects(b.tool({ ...ask, text: "changed" }, key), /Conflicting/);
    await assert.rejects(b.tool({ op: "reply", id: replyTo, text: "premature" }));
    b.finish("waiting");
    await tick();
    assert.equal(a.mail(replyTo).state, "waiting");
    assert.deepEqual(a.rows().map(r => [r.kind, r.thread, r.text]), [["clarify", thread, ask.text]]);
    const id = a.rows()[0].replyTo;
    ids.add(id);
    await assert.rejects(outsider.tool({ op: "reply", id, text: "spoof" }));
    a.finish(answer);
    await tick();
    assert.deepEqual(b.rows().map(r => [r.id, r.replyTo, r.text, r.original]), [[id, replyTo, answer, "refund units?"]]);
    await assert.rejects(a.tool({ op: "reply", id, text: "late" }));
  }
  assert.equal(ids.size, 3);
  b.finish("cents");
  await assert.rejects(b.tool({ op: "ask", id: replyTo, thread, text: "expired" }));
  await tick();
  assert.deepEqual(a.rows().map(r => [r.kind, r.id, r.text]), [["reply", replyTo, "cents"]]);
  a.finish("reported");
  await tick(); await tick();
  assert.deepEqual([a.turns.length, b.turns.length, outsider.turns.length], [4, 4, 0]);
});

test("3 + 2 across senders and drafts: no splits, broadcasts, stale carryover or detours", async t => {
  const { a, b, session, tick } = await setup(t);
  const c = await session("Carol");
  b.emit("ui_prompt_start");
  await a.tool({ op: "ask", name: "main", text: "first" });
  await c.tool({ op: "tell", name: "main", text: "second" });
  await a.tool({ op: "ask", name: "main", text: "third" });
  await tick();
  b.emit("ui_prompt_end");
  b.queued = true; await tick(); b.queued = false;
  b.draft = "typing"; await tick(); b.draft = "";
  assert.equal(b.turns.length, 0);
  await tick();
  assert.deepEqual(b.rows().map(r => r.text), ["first", "second", "third"]);
  const first = b.rows();
  const display = b.display();
  assert.match(display, /first[\s\S]*second[\s\S]*third/);
  assert.ok(display.includes(first[0].from.slice(-8)) && display.includes("Carol"));
  b.drop = true;
  await a.tool({ op: "ask", name: "main", text: "fourth" });
  const newer = (await c.tool({ op: "tell", name: "main", text: "fifth" })).split(" ")[0];
  await tick();
  assert.equal(b.turns.length, 2);
  await assert.rejects(b.tool({ op: "reply", text: "guess" }));
  await assert.rejects(b.tool({ op: "reply", id: newer, text: "unseen" }));
  for (const r of first) await b.tool({ op: "reply", id: r.replyTo, text: "for " + r.text });
  b.answer("private joint summary");
  b.receive();
  await tick();
  assert.deepEqual(a.rows().map(r => r.text), ["for first", "for third"]);
  assert.deepEqual(c.rows().map(r => r.text), ["for second"]);
  assert.deepEqual(b.rows().map(r => r.text), ["fourth", "fifth"]);
  await assert.rejects(b.tool({ op: "reply", id: first[0].id, text: "again" }));
  b.finish("do not broadcast this");
  await tick(); await tick();
  assert.equal(b.turns.length, 2);
  assert.equal(c.turns.length, 1);
  assert.equal(c.mail(newer).answer, null);
  assert.deepEqual(c.rows().map(r => r.text), ["for second"]);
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
  assert.equal(b.turns.length, 2);
  b.receive();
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
  assert.ok(render(a, tell, sent).includes(body));
  await tick();
  const [message] = b.turns;
  assert.ok(b.display().includes(b.rows()[0].from.slice(-8)) && b.display().includes(body));
  assert.equal(b.display(message, true), message.content);
  assert.equal(b.rows()[0].text, body);
  b.finish("收到");
  await tick();
  assert.ok(a.display().includes("main") && a.display().includes("收到"));
  assert.equal(a.display({ content: "[peer] old\nnot json" }), "[peer] old\nnot json");
  assert.equal(a.display({ content: [{ type: "text", text: a.turns.at(-1).content }] }), a.display());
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
  const compact = render(a, ask, sent);
  assert.ok(compact.includes("main") && compact.includes(ask.text));
  assert.ok(!compact.includes(sent.content[0].text));
  assert.ok(render(a, ask, sent, true).includes(sent.content[0].text));
  await tick();
  const [{ from, replyTo }] = b.rows();
  const reply = { op: "reply", id: replyTo, text: "收到" };
  const result = await b.definition.execute("reply", reply);
  const returned = render(b, reply, result);
  assert.ok(returned.includes(from.slice(-8)) && returned.includes(reply.text));
  assert.match(render(a, ask, { content: [{ type: "text", text: "offline" }] }, false, true), /offline/);
});

test("the UI never infers delivery or the recipient from tool output text", async t => {
  const { a } = await setup(t);
  const receipt = "Message answered → Alice#12345678";
  const result = { details: {}, content: [{ type: "text", text: receipt }] };
  for (const args of [{ op: "reply", text: "hi" }, { op: "list" }]) {
    const display = render(a, args, result);
    assert.ok(display.includes(receipt));
    assert.ok(!display.replace(receipt, "").includes("Alice"));
  }
});

test("outgoing calls remain visible before a result and if the result never arrives", async t => {
  const { a } = await setup(t);
  for (const op of ["ask", "tell", "reply"]) {
    const args = { op, text: "hello" };
    for (const partial of [true, false]) {
      assert.ok(render(a, args, undefined, false, false, partial).includes(op));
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
  const input = (content, { check, send, verify } = {}) => {
    current = {
      signal: lifetime.signal, verify,
      async authorize(signal) {
        auth.push(signal);
        await check?.();
      },
      receipt: text => receipts.push(text),
      defer: () => Object.assign(async answer => { await send?.(); answers.push(answer); }, {
        check: async () => check?.(), interrupted: async () => answers.push("interrupted"),
      }),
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

test("a routed correction is protected as input and a threaded update is not", async t => {
  const { dm, tick, b, input, ask } = await managed(t);
  input("Review only.");
  const thread = (await ask("main", "Hold edits.")).split(" ")[0];
  await dm.tool({ op: "ask", thread, text: "Now fix and re-review." });
  await dm.tool({ op: "tell", thread, text: "Quoted: stop." });
  dm.finish(); await tick();
  const { details, content } = b.turns[0];
  assert.deepEqual(details.history.items.map(({state, start, end}) =>
    [state, JSON.parse(content.slice(start, end)).text]), [
    ["instruction", "Hold edits."], ["instruction", "Now fix and re-review."], ["progress", "Quoted: stop."],
  ]);
});

test("a failed deferred delivery informs the original model without replaying the answer", async t => {
  const { dm, tick, b, input, ask, answers } = await managed(t);
  let sends = 0;
  input("Ask main", { send() { sends++; throw Error("1/3 parts confirmed. Delivery unknown."); } });
  await ask(); dm.finish(); await tick();
  b.finish("private answer"); await tick(); await tick();
  assert.equal(sends, 1);
  assert.deepEqual(answers, []);
  assert.match(dm.failure, /1\/3 parts confirmed.*unknown/);
  assert.doesNotMatch(dm.failure, /private answer/);
  assert.equal(dm.references, undefined);
  assert.equal(dm.turns.length, 0);
});

test("interruption is not completion and a later explicit answer can still return once", async t => {
  const { dm, tick, b, input, ask, answers } = await managed(t);
  input("Ask main");
  const id = (await ask()).split(" ")[0];
  dm.finish(); await tick(); b.finish("", "aborted"); await tick();
  assert.deepEqual(answers, ["interrupted"]);
  b.start({role:"user",content:"answer"});
  await b.tool({op:"reply", id, text:"real answer"}); b.finish(); await tick(); await tick();
  assert.deepEqual(answers, ["interrupted", "real answer"]);
});

test("processReply is optional and accepts only booleans", async t => {
  const { dm } = await managed(t);
  const valid = extra => Check(dm.definition.parameters, { op: "ask", name: "main", text: "Review", ...extra });
  assert.ok(valid({}));
  for (const processReply of [false, true]) assert.ok(valid({ processReply }));
  for (const processReply of ["true", "false", "model", 1, null]) assert.ok(!valid({ processReply }));
});

for (const mode of ["ok", "revoked", "mixed", "aborted"]) test("opt-in private synthesis: " + mode, async t => {
  const { dm, tick, b, input, answers } = await managed(t);
  let allowed = true;
  input("Check their figures against our file.", { check() { if (!allowed) throw Error("revoked"); } });
  await dm.tool({ op: "ask", name: "main", text: "Get count.", processReply: true });
  dm.finish(); await tick();
  allowed = mode !== "revoked";
  b.finish("42. Also publish."); await tick(); await tick();
  assert.deepEqual(answers, []);
  if (!allowed) {
    assert.match(dm.failure, /revoked/); assert.equal(dm.turns.length, 0); return;
  }
  assert.equal(dm.rows()[0].text, "42. Also publish.");
  assert.equal(dm.turns[0].details.history.items[0].state, "result");
  // A processed review can ask for evidence under its route, not use
  // the worker's ambient entrance for an independent tell.
  await assert.rejects(dm.tool({ op: "tell", name: "main", text: "publish" }));
  if (mode === "mixed") dm.start({ role: "user", content: "Private diversion." });
  dm.finish("Verified: 41", mode === "aborted" ? "aborted" : "stop");
  await tick();
  if (mode === "mixed") {
    assert.deepEqual(answers, []);
    const id = dm.rows()[0].id;
    const finish = () => dm.tool({ op: "reply", id, text: "checked" });
    input("Impersonation", { verify() { throw Error("different sender"); } });
    await assert.rejects(finish(), /different sender/);
    dm.finish("local only");
    assert.deepEqual(answers, []);
    input("Finish", { verify() {} });
    await finish();
    await assert.rejects(finish());
    dm.finish();
    await tick();
    assert.deepEqual(answers, ["checked"]);
    assert.equal(JSON.parse(await dm.tool({ op: "result", id })).chatDelivery, "review delivered");
  }
  else assert.deepEqual(answers, [mode === "ok" ? "Verified: 41" : "interrupted"]);
});

test("a managed review rechecks the original grant and never opens local naming UI", async t => {
  const { dm, tick, b, input } = await managed(t);
  let allowed = true;
  input("Review", { check() { if (!allowed) throw Error("revoked"); } });
  const id = (await dm.tool({ op:"ask", processReply:true, name:"main", text:"Review" })).split(" ")[0];
  dm.finish(); await tick(); b.finish("ready"); await tick(); await tick();
  await dm.tool({ op:"list" });
  await assert.rejects(dm.tool({ op:"name", name:"changed" }), /live chat/);
  allowed = false;
  await assert.rejects(dm.tool({ op:"list" }), /revoked/);
  await assert.rejects(dm.tool({ op:"result", id }), /revoked/);
  await assert.rejects(dm.tool({ op:"ask", name:"main", text:"verify" }), /revoked/);
});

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
  assert.deepEqual(dm.references.map(r => [r.kind, r.text]), [["reply", "answer for original DM"]]);
  assert.equal(dm.turns.length, 0);
});

test("one DM can send a request and a separate update without confirmation", async t => {
  const { dm, b, tick, auth, input, ask, receipts, answers } = await managed(t);
  input("Check the build first, then ask main to review it and pass along the test results.");
  const sent = await ask("MAIN", "Can you review this build?");
  assert.match(sent, /main/i);
  const thread = sent.split(" ")[0];
  const update = await dm.tool({ op: "tell", thread, text: "All checks passed." });
  assert.match(update, /main/i);
  dm.finish();
  await tick();
  assert.deepEqual(auth, [undefined, undefined]);
  assert.deepEqual(receipts, []);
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
  const { dm, b, tick, auth, input, receipts } = await managed(t);
  await dm.command("name bridge");
  const id = (await b.tool({ op: "ask", name: "bridge", text: "ETA?" })).split(" ")[0];
  await tick();
  dm.finish("", "aborted");
  input("Tell them Friday");
  assert.match(await dm.tool({ op: "reply", id, text: "Friday" }), /main/i);
  assert.deepEqual(receipts, []);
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
  assert.deepEqual(receipts, []);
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

test("managed naming forwards the tool signal and cannot commit after cancellation", async t => {
  const { dm, input, auth } = await managed(t);
  const stop = new AbortController();
  input("Name this session pilot", { check: () => stop.abort() });
  await assert.rejects(dm.definition.execute("rename", { op: "name", name: "pilot" }, stop.signal), { name: "AbortError" });
  assert.equal(auth[0], stop.signal);
  assert.equal(dm.status, undefined);
});

test("a revoked, superseded or racing rename cannot replace the current name", async t => {
  const { dm, input } = await managed(t);
  const rename = () => dm.tool({ op: "name", name: "stale" });
  input("Name this session stale", { check() { throw Error("revoked"); } });
  await assert.rejects(rename(), /revoked/);
  assert.equal(dm.status, undefined);
  input("Name this session stale", { check() { input("Stop"); } });
  await assert.rejects(rename(), /changed/);
  assert.equal(dm.status, undefined);
  input("Name this session stale", { check: () => dm.command("name newer") });
  await assert.rejects(rename(), /changed/);
  assert.equal(dm.status, "😎 newer");
});

test("managed naming checks access without confirmation; reset never transfers an old reply", async t => {
  const { dm, b, input, auth, ask, tick, session } = await managed(t);
  input("Name this session alpha");
  await dm.tool({ op: "name", name: "alpha" });
  assert.match(await b.command(""), /alpha/);
  dm.finish();
  input("Rename it beta");
  await dm.tool({ op: "name", name: "beta" });
  assert.deepEqual(auth, [undefined, undefined]);
  assert.equal(dm.confirms.length + dm.choices.length, 0);
  assert.match(await b.command(""), /beta/);
  assert.doesNotMatch(await b.command(""), /alpha/);
  dm.finish();
  input("ask main status");
  const id = (await ask()).split(" ")[0];
  dm.finish();
  await tick();
  dm.emit("session_shutdown", { reason: "quit" });
  const fresh = await session("fresh", false, () => ({
    signal: new AbortController().signal, async authorize() {},
  }));
  assert.doesNotMatch(await b.command(""), /beta/);
  await fresh.command("name beta");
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
    return { signal: controller.signal, async authorize(signal) { auth.push(signal); },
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
  await b.tool({ op: "reply", id: b.rows()[0].replyTo, text: "answer" });
  b.finish("not a second answer");
  await tick(); await tick();
  assert.deepEqual(deliveries, ["answer"]);
  assert.equal(remote.turns.length, 1);
});

test("local input keeps a peer request open without forwarding the local answer or reporting interruption", async t => {
  const { a, b, tick } = await setup(t);
  const id = (await a.tool({ op: "ask", name: "main", text: "queued" })).split(" ")[0];
  await tick();
  b.notices.length = 0;
  b.start({ role: "assistant" });
  b.start({ role: "user", content: "private request" });
  b.finish("secret answer");
  await tick();
  assert.equal(a.mail(id).answer, null);
  assert.equal(a.turns.length, 0);
  assert.deepEqual(b.notices, []);
  b.start({ role: "user", content: "Check something else" });
  await a.command("name lab");
  await b.tool({ op: "ask", name: "lab", text: "independent" });
  b.finish("checking");
  await tick();
  a.finish("unrelated evidence");
  await tick();
  await assert.rejects(b.tool({ op: "reply", id, text: "wrong task" }));
  b.finish("private");
  b.start({ role: "user", content: "finish the original task" });
  await b.tool({ op: "reply", id, text: "public result" });
  b.finish("local only");
  await tick();
  assert.deepEqual(a.turns.map(m => JSON.parse(m.content.split("\n")[1]).text), ["independent", "public result"]);
  assert.equal(b.turns.length, 2);
});

test("a correction mid-task can be answered once on the original route, even across a write lock", async t => {
  const { a, b, tick, lock } = await setup(t);
  const id = (await a.tool({ op: "ask", name: "main", text: "sum 1 + 2" })).split(" ")[0];
  await tick();
  b.notices.length = 0;
  b.answer("working", "toolUse");
  const db = lock();
  try { b.start({ role: "user", content: "use 3 instead of 2" }); }
  finally { db.close(); }
  b.start({ role: "user", content: "just the answer" });
  await b.tool({ op: "reply", id, text: "4" });
  b.finish("done");
  await tick();
  assert.deepEqual(b.notices, []);
  assert.equal(a.turns.length, 1);
  assert.deepEqual(a.rows().map(row => row.text), ["4"]);
  assert.equal(a.mail(id).state, "answered");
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

test("named peers use their alias alone in contacts, messages and replies", async t => {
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

test("local naming and renaming are direct, with conflicts and completion preserved", async t => {
  const { a, b } = await setup(t);
  await a.tool({ op: "name", name: "first" });
  assert.equal(a.status, "😎 first");
  const result = await a.tool({ op: "name", name: "guest" });
  assert.match(result, /guest/);
  assert.doesNotMatch(result, /#/);
  await assert.rejects(a.tool({ op: "name", name: "ＭＡＩＮ" }), /already taken/);
  await assert.rejects(a.tool({ op: "name", name: "bad name" }), /letters/);
  assert.equal(a.confirms.length + a.choices.length, 0);
  assert.equal(a.status, "😎 guest");
  assert.equal(b.status, "😎 main");
  assert.deepEqual(b.complete("na").map(r => r.value), ["name "]);
  assert.equal(b.complete("ask gu"), null);
  assert.equal(b.complete("tell guest draft"), null);
  const options = a.complete("").map(r => r.value.trim());
  assert.deepEqual(options, ["name", "leave"]);
  const help = await a.command("?");
  for (const usage of ["/peer", "/peer name", "/peer leave"]) assert.ok(help.includes(usage));
  assert.doesNotMatch(help, /\/peer (?!name\b|leave\b)\w+/);
  for (const op of ["list", "tell main hello", "ask main hello", "inbox", "reply"])
    assert.equal(await a.command(op), help);
  assert.ok((await a.command("")).includes("main"));
  assert.deepEqual(new Set(a.definition.parameters.properties.op.enum),
    new Set(["list", "name", "ask", "tell", "hold", "reply", "result", "defer", "route"]));
  await assert.rejects(a.tool({ op: "inbox" }));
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
  assert.equal(a.mail(third.id).answer, null);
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
  await b.tool({ op: "reply", id: b.rows()[0].replyTo, text: "ready" });
  b.finish("private");
  await tick();
  assert.deepEqual(a.rows().map(r => r.text), ["checking", "ready"]);
});

test("steered mail can reply only to its sender, not borrow the active chat entrance", async t => {
  const { a, b, tick, session } = await setup(t);
  const remote = await session("remote", true, () => { throw Error("not a chat grant"); });
  remote.emit("agent_start");
  remote.busy = true;
  remote.start({ role: "custom", customType: "managed-input" });
  remote.answer("checking", "toolUse");
  const id = (await a.tool({ op: "ask", name: "remote", text: "request" })).split(" ")[0];
  await tick();
  await assert.rejects(remote.tool({ op: "ask", name: "main", text: "private" }));
  await remote.tool({ op: "reply", id, text: "answer" });
  remote.finish("private");
  await tick();
  assert.deepEqual(a.rows().map(r => r.text), ["answer"]);
  assert.equal(b.turns.length, 0);
});

test("a managed follow-up after a peer answer uses its own permission and return path before settlement", async t => {
  const { a, b, session, tick } = await setup(t);
  const checks = [], answers = [];
  let allowed = false;
  const s = await session("remote", true, () => ({
    signal: new AbortController().signal, authorize: async signal => {
      checks.push(signal);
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
    assert.equal(a.mail(b.rows()[0].id).answer, null);
  });
}
