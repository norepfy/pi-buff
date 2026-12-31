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
  const hasMessageTable = () => {
    const db = new DatabaseSync(join(dir, "mail.db"), { readOnly: true });
    try { return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='peer_messages'").get()); }
    finally { db.close(); }
  };
  return { a, b, dir, ask, open, hasMessageTable };
}

test("send delivers directly to the online owner without persisting messages", async t => {
  const { a, b, open, hasMessageTable } = setup(t);
  assert.throws(() => a.name("ＢＯＢ"), /taken/);
  assert.throws(() => open("b"), /already open/);
  assert.equal(await a.send("bOb", "test"), "Bob");
  assert.deepEqual(b.take().map(r => r.body), ["test"]);
  assert.equal(hasMessageTable(), false);
  b.close();
  assert.deepEqual(a.contacts().map(c => c.name), ["Alice"]);
  await assert.rejects(() => a.send("Bob", "new"), /offline/);
  const c = open("fork");
  assert.equal(c.self(), undefined);
  c.name("Bob");
  const resumed = open("b");
  assert.match(resumed.notice, /Bob/);
  assert.equal(resumed.self(), undefined);
  assert.equal(await a.send("Bob", "new"), "Bob");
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

test("cross-process direct delivery works in order without a message table", async t => {
  const { b, dir, hasMessageTable } = setup(t);
  const url = new URL("../../../packages/pi-peer/extensions/mailbox.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { Mailbox } from ${JSON.stringify(url)};
    const box = new Mailbox(process.argv[1], "sender-proc");
    try {
      await box.send("Bob", "first");
      await box.send("Bob", "second");
      await box.send("Bob", "third");
    } finally { box.close(); }
  `, dir], { stdio: "inherit" });
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
  assert.deepEqual(b.take().map(m => m.body), ["first", "second", "third"]);
  assert.equal(hasMessageTable(), false);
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
  const { a, b, ask, open, dir, hasMessageTable } = setup(t);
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
  await assert.rejects(() => ask(), /offline/);
  const resumed = open("b");
  assert.equal(resumed.self().name, "Bob");
  assert.equal(resumed.notice, undefined);
  assert.equal(holder(a, "Bob"), "b");
  assert.deepEqual(resumed.take(), []);
  assert.equal(hasMessageTable(), false);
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
  const db = new DatabaseSync(join(dir, "mail.db"), { readOnly: true });
  try {
    const cols = db.prepare("PRAGMA table_info(contacts)").all().map(c => c.name);
    assert.deepEqual(cols, ["owner", "name", "key"]);
  } finally { db.close(); }
});

test("upgrades a 0.12.0 contacts table with revision while preserving preferences", async t => {
  const dir = mkdtempSync(join(tmpdir(), "peer-upgrade-"));
  const boxes = [];
  t.after(() => {
    for (const box of boxes) box.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const legacy = new DatabaseSync(join(dir, "mail.db"));
  legacy.exec(`
    CREATE TABLE preferences(owner TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE contacts(owner TEXT PRIMARY KEY, name TEXT NOT NULL, key TEXT NOT NULL UNIQUE, revision TEXT NOT NULL);
    INSERT INTO preferences(owner, name) VALUES ('a', 'Alice'), ('b', 'Bob');
    INSERT INTO contacts(owner, name, key, revision) VALUES ('a', 'Alice', 'alice', 'old-rev');
  `);
  legacy.close();
  const inbox = [];
  const a = new Mailbox(dir, "a", undefined, m => inbox.push(m));
  boxes.push(a);
  assert.equal(a.self().name, "Alice");
  assert.equal(a.notice, undefined);
  a.name("Renamed");
  assert.equal(a.self().name, "Renamed");
  const b = new Mailbox(dir, "b");
  boxes.push(b);
  assert.equal(b.self().name, "Bob");
  assert.deepEqual(b.contacts().map(c => c.name).sort(), ["Bob", "Renamed"]);
  await b.send("Renamed", "upgraded");
  assert.deepEqual(inbox.map(m => m.body), ["upgraded"]);
  const db = new DatabaseSync(join(dir, "mail.db"), { readOnly: true });
  try {
    assert.deepEqual(db.prepare("PRAGMA table_info(contacts)").all().map(c => c.name), ["owner", "name", "key"]);
  } finally { db.close(); }
});

test("RPC/print/untrusted sessions get no peer tool", () => {
  for (const mode of ["print", "rpc", "json", "tui"]) {
    const api = { events: { on() {} }, registerFlag() {}, registerCommand() {}, registerMessageRenderer() {}, on(key, fn) {
      if (key === "session_start") fn({}, { mode, isProjectTrusted: () => false });
    } };
    peer(api);
  }
});
