import { assertNoCopy } from "./storage.mjs";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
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
  function open(owner, name) {
    const inbox = [];
    const box = new Mailbox(dir, owner, name, m => inbox.push(m));
    box.take = () => inbox.splice(0);
    boxes.push(box);
    return box;
  }
  const a = open("a"), b = open("b");
  a.name("Alice");
  b.name("Bob");
  const ask = (text = "status?") => a.send("Bob", text);
  return { a, b, dir, ask, open };
}

test("renames during socket delivery do not change either copy of the heading", async t => {
  const { a, b } = setup(t);
  const pending = a.send("bOb", "hello");
  a.name("Carol");
  b.name("Dave");
  const sent = await pending;
  assert.deepEqual([sent.fromName, sent.toName], ["Alice", "Bob"]);
  assert.deepEqual(b.take(), [sent]);
});

test("send delivers directly to the online owner without persisting messages", async t => {
  const { a, b, open, dir } = setup(t);
  assert.throws(() => a.name("ＢＯＢ"), /taken/);
  assert.throws(() => open("b"), /already open/);
  const body = "live-only-report-71b4";
  assert.equal((await a.send("bOb", body)).toName, "Bob");
  assert.deepEqual(b.take().map(r => r.body), [body]);
  assertNoCopy(dir, body);
  b.close();
  assert.deepEqual(a.contacts().map(c => c.name), ["Alice"]);
  await assert.rejects(() => a.send("Bob", "new"), /offline/);
  const c = open("fork");
  assert.equal(c.self(), undefined);
  c.name("Bob");
  const resumed = open("b");
  assert.match(resumed.notice, /Bob/);
  assert.equal(resumed.self(), undefined);
  assert.equal((await a.send("Bob", "new")).toName, "Bob");
  assert.deepEqual(c.take().map(r => r.body), ["new"]);
  assert.deepEqual(resumed.take(), []);
  c.close();
  assert.equal(resumed.self(), undefined);
  resumed.close();
  assert.equal(open("b").self().name, "Bob");
  a.leave(); a.close();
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

test("busy shutdown releases Alice without reviving a stale contact", async t => {
  const { a, b, open, dir } = setup(t);
  const db = new DatabaseSync(join(dir, "mail.db"));
  db.exec("BEGIN IMMEDIATE");
  try { a.close(); } finally { db.close(); }
  await assert.rejects(() => b.send("Alice", "test"), /offline/);
  const former = open("a");
  assert.equal(former.self().name, "Alice");
  assert.equal(former.notice, undefined);
  assert.equal(holder(b, "Alice"), "a");
  former.leave();
  b.name("Alice");
  assert.equal(holder(former, "Alice"), "b");
});

test("reload releases the name; reopening reclaims it if free or warns if taken", async t => {
  const { a, b, open, dir } = setup(t);
  const db = new DatabaseSync(join(dir, "mail.db"));
  db.exec("BEGIN IMMEDIATE");
  try { b.close(); } finally { db.close(); }
  await assert.rejects(() => a.send("Bob", "test"), /offline/);
  a.name("bob");
  const conflicted = open("b");
  assert.equal(conflicted.self(), undefined);
  assert.match(conflicted.notice, /bob/i);
  assert.equal(holder(a, "bob"), "a");
  conflicted.close();
  a.leave();
  const reclaimed = open("b");
  assert.equal(reclaimed.self().name, "Bob");
  assert.equal(reclaimed.notice, undefined);
  await a.send("Bob", "after reload");
  assert.equal(reclaimed.take()[0].body, "after reload");
});

test("crash during reload frees the name but keeps the preference without stealing it back", async t => {
  const { a, b, dir, open } = setup(t);
  b.close();
  const url = new URL("../../../packages/pi-peer/extensions/mailbox.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import {Mailbox} from ${JSON.stringify(url)};
    const box = new Mailbox(process.argv[1], "b");
    box.name("Bob");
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

test("cross-process delivery stays ordered without storing message bodies", async t => {
  const { b, dir } = setup(t);
  const messages = ["first-06a5", "second-42e8", "third-30f2"];
  const url = new URL("../../../packages/pi-peer/extensions/mailbox.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { Mailbox } from ${JSON.stringify(url)};
    const box = new Mailbox(process.argv[1], "sender-proc");
    try {
      for (const message of ${JSON.stringify(messages)}) await box.send("Bob", message);
    } finally { box.close(); }
  `, dir], { stdio: "inherit" });
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
  assert.deepEqual(b.take().map(m => m.body), messages);
  assertNoCopy(dir, ...messages);
});

test("inert data, private store, no unannounced alias takeover", async t => {
  const { a, b, ask, dir } = setup(t);
  for (const bad of ["Bad Name", "a/../b", "ali\x1bce", "a".repeat(33)]) assert.throws(() => a.name(bad));
  for (const bad of ["", "a\x1b]52;...\x07", "ab\u202eXYZ", "x".repeat(4001)]) await assert.rejects(() => ask(bad));
  await ask("two\nlines");
  assert.equal(b.take()[0].body, "two\nlines");
  b.leave();
  await assert.rejects(() => ask(), /offline/);
  if (process.platform !== "win32") {
    symlinkSync(dir, join(dir, "link"));
    assert.throws(() => new Mailbox(join(dir, "link"), "third"), /private/);
  }
});

test("SIGKILL releases owner lock and leaves no offline mailbox", async t => {
  const { a, b, ask, open, dir } = setup(t);
  b.close();
  const url = new URL("../../../packages/pi-peer/extensions/mailbox.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import {Mailbox} from ${JSON.stringify(url)};
    const box = new Mailbox(process.argv[1], "b");
    box.name("Bob");
    process.kill(process.pid,"SIGKILL");
  `, dir], { stdio: "inherit" });
  const [code, signal] = await once(child, "exit");
  assert.equal(signal, "SIGKILL", String(code));
  assert.deepEqual(a.contacts().map(c => c.name), ["Alice"]);
  const body = "do-not-queue-offline-7aec";
  await assert.rejects(() => ask(body), /offline/);
  const resumed = open("b");
  assert.equal(resumed.self().name, "Bob");
  assert.equal(resumed.notice, undefined);
  assert.equal(holder(a, "Bob"), "b");
  assert.deepEqual(resumed.take(), []);
  assertNoCopy(dir, body);
});

test("anonymous sessions open no receiving socket and leave removes it", async t => {
  const { a, open, dir } = setup(t);
  const sockets = () => readdirSync(dir).filter(f => f.endsWith(".sock")).length;
  const before = sockets();
  const anon = open("anon");
  assert.equal(sockets(), before);
  anon.name("Temp");
  assert.equal(sockets(), before + 1);
  await a.send("Temp", "first");
  assert.deepEqual(anon.take().map(m => m.body), ["first"]);
  anon.leave();
  assert.equal(sockets(), before);
  await assert.rejects(() => a.send("Temp", "gone"), /offline/);
  anon.name("Temp");
  assert.equal(sockets(), before + 1);
  await a.send("Temp", "again");
  assert.deepEqual(anon.take().map(m => m.body), ["again"]);
});

test("two sessions retain independent names and can receive after a full restart", async t => {
  const { a, b, open } = setup(t);
  a.name("Renamed");
  a.close();
  b.close();
  const first = open("a"), second = open("b");
  assert.deepEqual(first.contacts().map(c => c.name).sort(), ["Bob", "Renamed"]);
  await second.send("Renamed", "after restart");
  assert.deepEqual(first.take().map(m => m.body), ["after restart"]);
  await first.send("Bob", "reply");
  assert.deepEqual(second.take().map(m => m.body), ["reply"]);
  await assert.rejects(() => second.send("Alice", "stale"), /offline/);
});

test("RPC/print/untrusted sessions get no peer tool", () => {
  for (const mode of ["print", "rpc", "json", "tui"]) {
    const api = { events: { on() {} }, registerFlag() {}, registerCommand() {}, registerMessageRenderer() {}, on(key, fn) {
      if (key === "session_start") fn({}, { mode, isProjectTrusted: () => false });
    } };
    peer(api);
  }
});
