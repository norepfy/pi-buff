import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Mailbox } from "../../../packages/pi-peer/extensions/mailbox.ts";
import peer from "../../../packages/pi-peer/extensions/index.ts";

const holder = (box, name) => box.contacts().find(c => c.name === name)?.owner;

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "peer-check-"));
  const boxes = [];
  t.after(() => {
    for (const box of boxes) box.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function open(owner, name, reload) {
    const box = new Mailbox(dir, owner, name, reload);
    boxes.push(box);
    return box;
  }
  const a = open("a"), b = open("b");
  a.name("Alice");
  b.name("Bob");
  let n = 0;
  const ask = (text = "status?") => a.send({ name: "Bob" }, "ask", text, "msg" + n++).id;
  return { a, b, dir, ask, open };
}

test("an optional report channel never replaces an ordinary answer or leaks to its neighbour", t => {
  const { a, b, ask, dir } = setup(t);
  const ids = [ask("first"), ask("second")];
  b.take();
  b.respond(ids[0], "ready");
  b.respond(ids[1], "waiting", true);
  const db = new DatabaseSync(join(dir, "mail.db"), { readOnly: true });
  try {
    assert.deepEqual(db.prepare("SELECT id FROM chat_events WHERE event='answered' ORDER BY seq").all().map(r => r.id), ids);
  } finally { db.close(); }
  const isolate = id => id === ids[1];
  assert.deepEqual(a.take(isolate).map(r => [r.mail.answer, r.channel]), [["ready", undefined]]);
  assert.deepEqual(a.take(isolate).map(r => [r.mail.answer, r.channel]), [["waiting", "open"]]);
});

test("online only: accepted mail and answers stay pinned through restart, conflict and reuse", t => {
  const { a, b, open } = setup(t);
  const bob = { name: "bOb" };
  assert.throws(() => a.name("ＢＯＢ"), /taken/);
  assert.throws(() => open("b"), /already open/);
  const id = a.send(bob, "ask", "test", "first").id;
  b.close();
  assert.deepEqual(a.contacts().map(c => c.name), ["Alice"]);
  assert.throws(() => a.send(bob, "ask", "new", "another"), /offline/);
  assert.throws(() => a.send({ thread: id }, "ask", "follow up", "follow"), /offline/);
  assert.equal(a.send(bob, "ask", "test", "first").id, id);
  assert.throws(() => a.send(bob, "ask", "different", "first"), /Conflicting/);
  a.close();
  const c = open("fork");
  assert.equal(c.self(), undefined);
  c.name("Bob");
  const resumed = open("b");
  assert.match(resumed.notice, /Bob/);
  assert.equal(resumed.self(), undefined);
  assert.deepEqual(c.take(), []);
  assert.throws(() => c.get(id), /Unknown/);
  assert.throws(() => c.respond(id, "spoof"), /open request/);
  assert.deepEqual(resumed.take().map(r => r.mail.id), [id]);
  resumed.respond(id, "real");
  assert.throws(() => resumed.respond(id, "duplicate"), /open request/);
  c.name("Alice");
  const sender = open("a");
  assert.match(sender.notice, /Alice/);
  assert.equal(sender.self(), undefined);
  assert.deepEqual(c.take(), []);
  assert.deepEqual(sender.take().map(r => r.mail.answer), ["real"]);
  assert.equal(sender.get(id).toName, "Bob");
  assert.deepEqual(sender.take(), []);
  assert.equal(resumed.self(), undefined); // Bob was freed, not handed over.
  resumed.close();
  assert.equal(open("b").self().name, "Bob");
  sender.leave();
  sender.close();
  c.close();
  assert.equal(open("a").self(), undefined);
});

test("explicit launch names never steal a live name or fall back to a former one", t => {
  const { a, b, open } = setup(t);
  b.close();
  for (const name of ["Alice", "invalid name"]) {
    const resumed = open("b", name);
    assert.ok(resumed.notice);
    assert.equal(resumed.self(), undefined);
    assert.equal(holder(resumed, "Alice"), "a");
    resumed.close();
  }
  const prior = open("b");
  assert.equal(prior.self().name, "Bob");
  prior.close();
  const renamed = open("b", "New");
  assert.equal(renamed.notice, undefined);
  assert.equal(holder(a, "New"), "b");
  renamed.close();
  assert.equal(open("b").self().name, "New");
});

test("busy shutdown after reload releases Alice without reviving a stale contact", t => {
  const { a, b, open, dir } = setup(t);
  const manager = {};
  a.close(manager);
  const live = open("a", undefined, manager);
  const db = new DatabaseSync(join(dir, "mail.db"));
  db.exec("BEGIN IMMEDIATE");
  try { live.close(); } finally { db.close(); }
  assert.throws(() => b.send({ name: "Alice" }, "ask", "test", "offline"), /offline/);
  const former = open("a");
  assert.equal(former.self().name, "Alice");
  assert.equal(former.notice, undefined);
  assert.equal(holder(b, "Alice"), "a");
  former.leave();
  b.name("Alice");
  assert.equal(holder(former, "Alice"), "b");
});

test("reload reserves the name until the handoff completes or expires", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { a, b, open, dir } = setup(t);
  const db = new DatabaseSync(join(dir, "mail.db"));
  db.exec("BEGIN IMMEDIATE");
  const manager = {};
  try { b.close(manager); } finally { db.close(); }
  assert.throws(() => a.send({ name: "Bob" }, "ask", "test", "offline"), /offline/);
  assert.throws(() => a.name("bob"), /taken/);
  assert.throws(() => open("b"), /already open/);
  assert.throws(() => open("b", undefined, {}), /already open/);
  const resumed = open("b", undefined, manager);
  assert.equal(resumed.self().name, "Bob");
  const sent = a.send({ name: "Bob" }, "ask", "after reload", "new");
  assert.equal(resumed.take()[0].mail.id, sent.id);
  resumed.close(manager);
  t.mock.timers.tick(31_000);
  a.name("Bob"); // Extension disabled rather than reloaded.
  assert.equal(open("b", undefined, manager).self(), undefined);
});

test("crash during reload frees the name but keeps the preference without stealing it back", async t => {
  const { a, b, dir, open } = setup(t);
  b.close();
  const url = new URL("../../../packages/pi-peer/extensions/mailbox.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import {Mailbox} from ${JSON.stringify(url)};
    const box = new Mailbox(process.argv[1], "b");
    box.name("Bob");
    box.close({});
    process.kill(process.pid, "SIGKILL");
  `, dir], { stdio: "inherit" });
  assert.equal((await once(child, "exit"))[1], "SIGKILL");
  a.name("Bob");
  assert.equal(a.self().name, "Bob");
  const former = open("b");
  assert.equal(former.self(), undefined);
  assert.match(former.notice, /Bob/);
  a.leave();
  assert.equal(former.self(), undefined);
  former.close();
  assert.equal(open("b").self().name, "Bob");
});

test("a resume racing a new registration in another process has exactly one winner", { timeout: 8000 }, async t => {
  const { a, b, dir } = setup(t);
  b.close();
  const url = new URL("../../../packages/pi-peer/extensions/mailbox.ts", import.meta.url).href;
  const owners = ["b", "y"];
  const children = owners.map(owner => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
      import {databaseBusy, Mailbox} from ${JSON.stringify(url)};
      const owner = process.argv[2];
      let box;
      const run = () => {
        try {
          if (!box) box = new Mailbox(process.argv[1], owner);
          if (owner !== "b") box.name("Bob");
          process.send(box.self()?.name === "Bob" ? "won" : box.notice);
        } catch (e) {
          // Startup retries a busy open, as the extension's initialize does.
          if (databaseBusy(e)) return setTimeout(run, 50);
          process.send(e.message);
        }
      };
      process.on("message", run);
      process.send("ready");
    `, dir, owner], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
    t.after(() => child.kill());
    return child;
  });
  await Promise.all(children.map(c => once(c, "message")));
  const results = await Promise.all(children.map(c => {
    const result = once(c, "message");
    c.send("go");
    return result.then(([r]) => r);
  }));
  assert.equal(results.filter(r => r === "won").length, 1);
  assert.match(results.find(r => r !== "won"), /Bob/);
  assert.equal(holder(a, "Bob"), owners[results.indexOf("won")]);
});

test("pending events survive restart and arrive once in commit order", t => {
  const { a, b, open, ask } = setup(t);
  const root = ask();
  a.close();
  b.close();
  const bob = open("b"), alice = open("a");
  assert.deepEqual(bob.take().map(e => e.mail.id), [root]);
  const progress = bob.send({ thread: root }, "tell", "looking", "progress").id;
  const follow = bob.send({ thread: root }, "ask", "which version?", "follow").id;
  const events = alice.take();
  assert.deepEqual(events.map(e => e.mail.id), [progress, follow]);
  alice.respond(follow, "v2");
  bob.respond(root, "cents");
  assert.deepEqual(alice.take().map(e => [e.mail.id, e.event]), [[root, "answered"]]);
  alice.close();
  assert.deepEqual(open("a").take(), []);
});

test("answers and interruptions stop at the first incoming request, even across reopen", t => {
  const { a, b, ask, open } = setup(t);
  const first = ask(), second = ask();
  b.take();
  b.respond(first, "done");
  b.interrupt();
  const incoming = b.send({ name: "Alice" }, "ask", "unrelated?", "incoming").id;
  const last = ask();
  b.take();
  b.respond(last, "later");

  assert.deepEqual(a.take().map(e => [e.mail.id, e.event]), [
    [first, "answered"], [second, "interrupted"],
  ]);
  assert.equal(b.get(incoming).state, "delivered");
  a.close();
  const resumed = open("a");
  assert.deepEqual(resumed.take().map(e => e.target.id), [incoming]);
  assert.deepEqual(resumed.take().map(e => e.mail.id), [last]);
  assert.deepEqual(resumed.take(), []);
});

test("progress, private answers and new requests keep their own reply routes", t => {
  const { a, b, ask, open } = setup(t);
  const other = ask(), id = ask();
  b.take();
  const progress = b.send({ thread: id }, "tell", "checking", "progress").id;
  b.respond(other, "unrelated");
  b.respond(id, "done");
  const next = b.send({ name: "Alice" }, "ask", "next?", "next").id;

  assert.deepEqual(a.take().map(e => e.mail.id), [progress, other, id]);
  a.close();
  const resumed = open("a");
  assert.deepEqual(resumed.take().map(e => e.mail.id), [next]);
  assert.deepEqual(resumed.take(), []);
});

test("a failed onward send cannot strand a task; a deliberate hold is not replayed or broadcast", t => {
  const { a, b, open, ask } = setup(t);
  const id = ask();
  b.take();
  assert.throws(() => b.send({ name: "absent" }, "ask", "test", "missing", undefined, false, id));
  assert.throws(() => a.hold(id));
  assert.equal(a.get(id).state, "started");
  b.hold(id);
  b.close();
  const resumed = open("b");
  assert.deepEqual(resumed.take(), []);
  assert.deepEqual(a.take(), []);
  assert.equal(a.result(id).state, "held");
  resumed.respond(id, "late");
  assert.throws(() => resumed.respond(id, "second"));
  assert.throws(() => resumed.hold(id));
  assert.deepEqual(a.take().map(e => [e.mail.id, e.mail.answer]), [[id, "late"]]);
  assert.deepEqual(a.take(), []);
});

test("a superseded interruption cannot consume a late answer beyond the prefix", t => {
  const { a, b, ask } = setup(t);
  const id = ask();
  b.take();
  b.interrupt();
  const incoming = b.send({ name: "Alice" }, "ask", "unrelated?", "incoming").id;
  b.respond(id, "late");

  assert.deepEqual(a.take(), []);
  assert.deepEqual(a.take().map(e => e.mail.id), [incoming]);
  assert.deepEqual(a.take().map(e => [e.mail.id, e.event, e.mail.answer]), [[id, "answered", "late"]]);
  assert.deepEqual(a.take(), []);
});

test("a request between two private answers stays separate in arrival order", t => {
  const { a, b, ask } = setup(t);
  const answered = ask(), interrupted = ask();
  b.take();
  b.respond(answered, "done");
  const incoming = b.send({ name: "Alice" }, "ask", "next?", "next").id;
  b.interrupt();
  for (const id of [answered, incoming, interrupted]) assert.deepEqual(a.take().map(e => e.mail.id), [id]);
  assert.deepEqual(a.take(), []);
});

test("reopening preserves outstanding clarifications without reviving offline contacts", t => {
  const { open, a, b, ask } = setup(t);
  const id = ask();
  b.take();
  const q = b.send({ thread: id }, "ask", "units?", "q", id).id;
  a.close();
  b.close();
  const sender = open("a");
  assert.deepEqual(sender.contacts().map(c => c.name), ["Alice"]);
  assert.equal(sender.take()[0].clarification, true);
  sender.respond(q, "cents");
  const receiver = open("b");
  assert.deepEqual(receiver.take().map(r => r.target.id), [id]);
  receiver.respond(id, "42");
  assert.deepEqual(sender.take().map(r => r.mail.answer), ["42"]);
  sender.close();
  assert.deepEqual(open("a").take(), []);
});

test("upgrade a pending clarification, then ignore stale results and survive interruption", t => {
  const { a, b, ask, open, dir } = setup(t);
  const thread = ask();
  b.take();
  const first = b.send({ thread }, "ask", "version?", "one", thread).id;
  b.close();
  a.close();
  const db = new DatabaseSync(join(dir, "mail.db"));
  t.after(() => db.close());
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS clarification ON mail(parent) WHERE parent IS NOT NULL");

  const alice = open("a"), bob = open("b");
  assert.deepEqual(alice.take().map(r => r.target.id), [first]);
  alice.respond(first, "v2");
  const clarify = () => bob.send({ thread }, "ask", "region?", "two", thread);
  assert.throws(clarify); // The answer has not been consumed yet.
  assert.deepEqual(bob.take().map(r => r.target.id), [thread]);
  const second = clarify().id;
  assert.deepEqual(clarify(), { id: second, created: false });
  assert.throws(() => bob.send({ thread }, "ask", "region?", "two"), /Conflicting/);
  assert.deepEqual(alice.take().map(r => r.target.id), [second]);
  alice.close();
  const resumed = open("a");
  assert.deepEqual(resumed.take(), []);
  assert.deepEqual(bob.take().map(r => [r.event, r.target]), [["interrupted", undefined]]);
  assert.equal(bob.get(thread).state, "waiting");
  assert.throws(() => bob.send({ thread }, "ask", "skip?", "skip", thread));

  // An old notification arriving before the current answer cannot win the wake-up.
  db.prepare("INSERT INTO chat_events(owner,id,event) VALUES('b',?,'answered')").run(first);
  resumed.respond(second, "US");
  assert.deepEqual(bob.take().map(r => [r.mail.id, r.target.id]), [[second, thread]]);
  bob.respond(thread, "done");
  assert.throws(() => bob.send({ thread }, "ask", "expired?", "late", thread));
  assert.deepEqual(resumed.take().map(r => r.mail.answer), ["done"]);
  assert.deepEqual(bob.take(), []);
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
});

test("threads keep both participants and their original names through leave, reuse and later naming", t => {
  const { a, b, open, ask } = setup(t);
  a.leave();
  const id = ask();
  a.name("AliceAgain");
  b.leave();
  const third = open("c");
  third.name("Bob");
  assert.throws(() => third.send({ thread: id }, "tell", "wrong", "spoof"), /Unknown/);
  const clarification = b.send({ thread: id }, "ask", "units?", "clarify").id;
  assert.equal(a.get(clarification).toName, "(unnamed)");
  assert.equal(a.get(clarification).thread, id);
  assert.throws(() => a.send({ thread: clarification }, "tell", "wrong", "nested"), /original/);
  const note = a.send({ thread: id }, "tell", "checking", "note").id;
  assert.equal(b.get(note).fromName, "(unnamed)");
  assert.equal(third.take().length, 0);
  assert.throws(() => a.send({ name: "Bob" }, "tell", "checking", "note"), /Conflicting/);
  assert.equal(a.send({ thread: id }, "tell", "checking", "note").id, note);
});

test("inert data, private store, no unannounced alias takeover", t => {
  const { a, b, ask, dir } = setup(t);
  for (const bad of ["Bad Name", "a/../b", "ali\x1bce", "a".repeat(33)]) assert.throws(() => a.name(bad));
  for (const bad of ["", "a\x1b]52;...\x07", "ab\u202eXYZ", "x".repeat(4001)]) assert.throws(() => ask(bad));
  const id = ask("two\nlines");
  assert.equal(b.take()[0].mail.body, "two\nlines");
  b.leave();
  assert.throws(() => ask(), /offline/);
  assert.equal(b.get(id).body, "two\nlines");
  if (process.platform !== "win32") {
    symlinkSync(dir, join(dir, "link"));
    assert.throws(() => new Mailbox(join(dir, "link"), "third"), /private/);
  }
});

test("SIGKILL after durable start releases owner lock, not permission to replay", async t => {
  const { a, b, ask, open, dir } = setup(t);
  const id = ask();
  b.close();
  const url = new URL("../../../packages/pi-peer/extensions/mailbox.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import {Mailbox} from ${JSON.stringify(url)};
    const box = new Mailbox(process.argv[1], "b");
    box.name("Bob");
    box.take();
    process.kill(process.pid,"SIGKILL");
  `, dir], { stdio: "inherit" });
  const [code, signal] = await once(child, "exit");
  assert.equal(signal, "SIGKILL", String(code));
  assert.equal(a.get(id).state, "started");
  assert.deepEqual(a.contacts().map(c => c.name), ["Alice"]);
  assert.throws(() => ask(), /offline/);
  const resumed = open("b");
  assert.equal(resumed.self().name, "Bob");
  assert.equal(resumed.notice, undefined);
  assert.equal(holder(a, "Bob"), "b");
  assert.equal(a.get(id).state, "interrupted");
  assert.deepEqual(resumed.take(), []);
});

test("RPC/print/untrusted sessions get no peer tool", () => {
  for (const mode of ["print", "rpc", "json", "tui"]) {
    const api = { events: { on() {} }, registerFlag() {}, registerCommand() {}, registerMessageRenderer() {}, on(key, fn) {
      if (key === "session_start") fn({}, { mode, isProjectTrusted: () => false });
    } };
    peer(api);
  }
});
