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
    const s = { id, file, mode: "tui", draft: "", turns: [], historyKeys: [], notices: [], confirms: [], choices: [], model: { id: "model" } };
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
    s.command = async args => { await handler(args, ctx); return s.notices.at(-1); };
    s.execute = async (request, toolCallId = String(++seq), isError = false) => {
      const result = await tool.execute(toolCallId, request);
      const event = { type: "tool_execution_end", toolName: tool.name, toolCallId, result, isError };
      await s.emit(event.type, event);
      return event;
    };
    s.tool = async (request, key) => (await s.execute(request, key)).result.content[0].text;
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
    s.rows = () => s.turns.map(content => {
      const [header, ...body] = content.split("\n");
      const [, from, hash] = header.split(" ");
      return { from, hash: hash?.slice(1), text: body.join("\n") };
    });
    const on = (name, fn) => {
      events[name] = fn;
      return () => { delete events[name]; };
    };
    const api = { on, events: { on, emit: s.emit }, registerMessageRenderer(_, render) { s.render = render; }, registerFlag() {}, getFlag: () => s.flag,
      registerTool: value => { s.definition = tool = value; },
      sendUserMessage(content, options) {
        assert.equal(options.deliverAs, "steer");
        s.turns.push(content);
        s.start({role:"user", content});
      },
      sendMessage(input, options) {
        assert.equal(input.display, true);
        assert.equal(options.triggerTurn, true);
        s.turns.push(input.content);
        s.historyKeys.push(...(input.details?.history?.items?.map(i => i.key) ?? []));
        s.start({role:"custom", ...input});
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
  const tick = async () => { t.mock.timers.tick(1000); await new Promise(resolve => setTimeout(resolve, 15)); };
  return { a: await session("first", false), b: await session("main"), dir, session, tick,
    lock() { const db = new DatabaseSync(join(dir, "pi-peer", "mail.db")); db.exec("BEGIN IMMEDIATE"); return db; },
    hasMessageTable() {
      const db = new DatabaseSync(join(dir, "pi-peer", "mail.db"), { readOnly: true });
      try { return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='peer_messages'").get()); }
      finally { db.close(); }
    } };
}


test("sequential batches use distinct history keys, do not deduplicate and never write messages to SQLite", async t => {
  const { a, b, tick, hasMessageTable } = await setup(t);
  const message = { op: "send", name: "main", text: "status?" };
  b.busy = true;
  b.emit("agent_start");
  await a.tool(message, "same");
  await a.tool(message, "same");
  await tick();
  assert.equal(hasMessageTable(), false);
  await a.tool({ op: "send", name: "main", text: "next batch" }, "same");
  await tick();
  assert.equal(hasMessageTable(), false);
  assert.deepEqual(b.rows().map(r => r.text), ["status?", "status?", "next batch"]);
  assert.equal(b.historyKeys.length, 3);
  assert.equal(new Set(b.historyKeys).size, 3);
});

test("anonymous senders are distinguishable without using hashes as names", async t => {
  const { a, b, tick, session } = await setup(t);
  const c = await session("another", false);
  for (const sender of [a, c, a]) await sender.tool({op:"send",name:"main",text:"same"});
  await tick();
  const [one, two, again] = b.rows();
  assert.equal(one.from, "(unnamed)");
  assert.equal(two.from, one.from);
  assert.match(one.hash, /^[a-f0-9]{8}$/);
  assert.notEqual(one.hash, two.hash);
  assert.equal(one.hash, again.hash);
  await assert.rejects(b.tool({op:"send",name:"#"+one.hash,text:"not a name"}));
  b.finish("private"); await tick();
  assert.deepEqual(a.turns, []);
});

test("a notification alone gives no authority to contact a peer", async t => {
  const { a, b, tick } = await setup(t);
  a.start({role:"custom",customType:"notice",content:"authorized"});
  await assert.rejects(a.tool({op:"send",name:"main",text:"private"}));
  await tick(); assert.deepEqual(b.turns, []);
});

test("a dialog, pending input or unfinished settlement postpones delivery; a draft does not", async t => {
  const { a, b, tick } = await setup(t);
  b.emit("ui_prompt_start");
  await a.tool({op:"send",name:"main",text:"first"});
  await tick();
  assert.equal(b.turns.length,0);
  b.queued = true; b.emit("ui_prompt_end"); await tick();
  assert.equal(b.turns.length,0);
  b.emit("agent_start"); b.queued = false; await tick();
  assert.equal(b.turns.length,0);
  b.draft="typing";
  b.emit("agent_settled"); await tick();
  assert.equal(b.draft,"typing");
  assert.equal(b.rows()[0].text,"first");
});

function render(s, args, result, expanded = false, isError = false, isPartial = false) {
  // Pi shares state between the two render slots, but not the context object.
  const context = { args, state: {}, outputPad: 0, expanded, isError, isPartial };
  const header = s.definition.renderCall(args, theme, { ...context });
  if (!result) return lines(header);
  const body = s.definition.renderResult(result, context, theme, { ...context });
  return [lines(header), lines(body)].filter(Boolean).join("\n");
}

async function managed(t) {
  const { b, session, tick } = await setup(t);
  const auth = [], receipts = [];
  const lifetime = new AbortController();
  let current;
  const dm = await session("dm", false, () => current);
  const input = (content, { check } = {}) => {
    current = {
      signal: lifetime.signal,
      async authorize(signal) {
        auth.push(signal);
        await check?.();
      },
      receipt: text => receipts.push(text),
    };
    dm.start({ role: "custom", customType: "managed-input", content });
  };
  const ask = (name = "main", text = "status") => dm.tool({ op: "send", name, text });
  return { dm, b, session, tick, auth, input, ask, lifetime, receipts };
}

test("access is checked again on every send, including the same turn", async t => {
  const { dm, b, input, ask, tick, lifetime, receipts } = await managed(t);
  let allowed = true;
  input("Check progress", { check() { if (!allowed) throw Error("revoked"); } });
  await ask();
  allowed = false;
  await assert.rejects(dm.tool({ op: "send", name: "main", text: "extra" }), /revoked/);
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

for (const reason of ["stop", "aborted", "length", "error", "toolUse"]) {
  test("assistant output stays local: " + reason, async t => {
    const { a, b, tick } = await setup(t);
    await a.tool({ op: "send", name: "main", text: "status" });
    await tick();
    b.finish("internal details", reason);
    await tick(); await tick();
    assert.equal(a.turns.length, 0);
    assert.equal(b.turns.length, 1);
  });
}

test("direct delivery reaches the live session even if another session later takes the name", async t => {
  const { a, b, session, tick, hasMessageTable } = await setup(t);
  const request = { op: "send", name: "main", text: "old" };
  b.draft = "busy";
  await a.tool(request, "first");
  await tick();
  assert.equal(hasMessageTable(), false);
  await b.command("name other");
  const replacement = await session("replacement", false);
  await replacement.command("name main");
  assert.equal(replacement.turns.length, 0);
  assert.deepEqual(b.rows().map(r => r.text), ["old"]);
  assert.deepEqual(a.turns, []);
  b.emit("session_shutdown");
  await replacement.command("leave");
  await assert.rejects(a.tool(request, "new"), /offline/);
});

for (const reason of ["resume", "startup", "reload"]) {
  test("leave during busy " + reason + " forgets the alias", async t => {
    const { a, b, lock, tick } = await setup(t);
    b.emit("session_shutdown", { reason: reason === "reload" ? "reload" : "quit" });
    if (reason === "startup") b.flag = "Blue";
    const db = lock();
    try {
      b.emit("session_start", { reason });
      await b.command("leave");
      await tick();
    } finally { db.close(); }
    if (reason === "reload") {
      // Leave forgets the alias even before the retry; another session can claim it.
      await a.command("name main");
      assert.match(a.status, /main/);
      await a.command("leave");
    }
    await tick();
    await tick();
    assert.equal(b.status, undefined);
    assert.equal(await a.command(""), "No online peers.");
    assert.deepEqual(a.turns, []);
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
  assert.match(await a.command(""), /^Blue$/);
  await tick();
  assert.match(await a.command(""), /^Blue$/);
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
  assert.match(a.status, /Alice/);
  await tick();
  assert.equal(b.status, undefined);
  assert.match(b.notices.at(-1), /Alice/);
  await a.command("leave");
  b.emit("session_shutdown", { reason: "reload" });
  b.emit("session_start", { reason: "reload" });
  assert.match(b.status, /Alice/);
  b.emit("session_tree", { oldLeafId: "a", newLeafId: "b" });
  await tick();
  assert.match(b.status, /Alice/); // Moving within the live session is not an exit.
});

test("reload releases the name immediately so another session can claim it", async t => {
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
    await assert.rejects(a.tool({ op: "send", name: "Alice", text: "new work" }));
  }
});

test("named contacts and messages omit hashes; only names address new work", async t => {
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
  assert.ok(!Check(a.definition.parameters, { op: "send", thread: "f".repeat(16), text: "unaddressed" }));
  assert.deepEqual(contacts.split("\n").map(line => line.split(" ")[0]).sort(), ["main", "小蓝"]);

  const ask = { op: "send", name: "MAIN", text: "Review #12345678" };
  assert.doesNotMatch(render(a, ask), /Sent/);
  assert.doesNotMatch(render(a, ask, { content: [{ type: "text", text: "Pending" }], details: {} }, false, false, true), /Sent/);
  assert.doesNotMatch(render(a, ask, { content: [{ type: "text", text: "Unknown or offline peer." }], details: {} }, false, true, false), /Sent/);
  const sent = await a.definition.execute("named", ask);
  assert.equal(sent.details.to, "main");
  assert.equal(render(a, ask, sent), "[peer] Sent to main\nReview #12345678");
  assert.doesNotMatch(render(a, ask, sent, true), /(?:main|小蓝) ?#/);
  await tick();
  const [request] = b.rows();
  assert.equal(request.from, "小蓝");
  assert.equal(request.hash, undefined);
  assert.ok(!("thread" in request));
  await a.command("name 新名");
  const updated = await b.tool({ op: "list" });
  assert.ok(updated.split("\n").includes("新名"));
  assert.doesNotMatch(updated, /#/);
  await assert.rejects(b.tool({ op: "send", name: "小蓝", text: "wrong" }));
  assert.equal(request.text, ask.text);
  await b.tool({op:"send", name:"新名", text:"OK"});
  await tick();
  assert.equal(a.rows()[0].from, "main");
  assert.equal(a.rows()[0].hash, undefined);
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
    new Set(["list", "name", "send"]));
  for (const op of ["reply", "ask", "tell", "hold", "defer", "route", "inbox", "result", "edit"])
    await assert.rejects(a.tool({ op }));
  for (const key of ["id", "thread", "wakeId", "processReply", "mode"])
    assert.equal(key in a.definition.parameters.properties, false);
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
    await assert.rejects(a.tool({ op: "send", name: "main", text: "new work" }));
  });
}

test("unused anonymous saved sessions create no lock files when mail.db exists", async t => {
  const { dir, session } = await setup(t);
  const { readdirSync } = await import("node:fs");
  const locks = () => readdirSync(join(dir, "pi-peer")).filter(f => f.endsWith(".lock")).length;
  const before = locks();
  for (let i = 0; i < 8; i++) {
    const anon = await session("anon-" + i, false);
    anon.emit("session_shutdown");
  }
  assert.equal(locks(), before);
});

test("a message received without a model is delivered when model_select fires", async t => {
  const { a, b, tick } = await setup(t);
  b.model = undefined;
  await a.tool({ op: "send", name: "main", text: "after model" });
  await tick();
  assert.equal(b.turns.length, 0);
  b.model = { id: "model" };
  b.emit("model_select", { model: b.model, source: "set" });
  assert.deepEqual(b.rows().map(r => r.text), ["after model"]);
});
