import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import lark from "../../../../packages/pi-lark/src/index.ts";
import { BotController } from "../../../../packages/pi-lark/src/controller.ts";
import { writePrivateJson, loadConfig, saveCredentials, validateConfig } from "../../../../packages/pi-lark/src/storage.ts";

function loadExtension(extension, events) {
  const handlers = {};
  extension({ events, registerCommand() {}, registerTool() {},
    on(name, fn) { (handlers[name] ??= []).push(fn); } });
  return async name => {
    for (const fn of handlers[name] || []) await fn({}, { mode: "rpc" });
  };
}

function offers(events, name) {
  let count = 0;
  events.emit("pi:command:v1", { name, offer() { count++; } });
  return count;
}

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "lark-defaults-"));
  const stateDir = join(root, ".pi", "lark");
  const config = { version: 2, locale: "en", brand: "lark", appId: "cli_fake", appSecret: "fake",
    adminId: "ou_a", allowlist: ["ou_b"], groups: ["oc_group"], pushTarget: null, commands: {} };
  const save = () => writePrivateJson(join(stateDir, "config.json"), config);
  await save();
  const events = createEventBus(), sent = [], cards = [], updated = [], changed = [], resets = [];
  let lifecycle;
  const previous = process.env.PI_LARK_WORKER;
  delete process.env.PI_LARK_WORKER;
  try {
    loadExtension(lark, events); // Discarded during project trust selection.
    lifecycle = loadExtension(lark, events);
    assert.equal(offers(events, "example.pick"), 0);
    assert.equal(offers(events, "example.source"), 0);
    await lifecycle("session_start");
    await lifecycle("session_start");
    assert.equal(offers(events, "example.pick"), 1);
    assert.equal(offers(events, "example.source"), 1);
  } finally { if (previous !== undefined) process.env.PI_LARK_WORKER = previous; }
  const model = { provider: "p", id: "base" };
  const sessions = new Map();
  let turns = 0;
  const workers = {
    async open() { turns++; throw Error("NO MODEL"); },
    async reset(key) { resets.push(key); sessions.delete(key); },
    async getModel(key) { return sessions.get(key)?.model ?? model; },
    async setModel(key, choice) { changed.push([key, choice.id]); sessions.set(key, { model: choice, level: "off", levels: ["off"] }); },
    async thinking(key, change) {
      const state = sessions.get(key) ?? { model, level: "low", levels: ["low", "high"] };
      if (change) {
        if (change.model.id !== state.model.id || !state.levels.includes(change.level)) return { ...state, applied: false };
        changed.push([key, change.level]);
        state.level = change.level;
        sessions.set(key, state);
      }
      return structuredClone(state);
    },
    async close() {},
  };
  let serial = 0, bot;
  const transport = { async start() {}, async stop() {},
    async send(chat, text) { sent.push({ chat, text }); return "msg" + sent.length; },
    async sendCard(chat, card) { const id = "card" + cards.length; cards.push({ id, chat, card }); return id; },
    async updateCard(id, card) { updated.push({ id, card }); },
  };
  const restart = async () => {
    await bot?.stop();
    bot = new BotController({ stateDir, transport, events, config: await loadConfig(stateDir), workers,
      availableModels: [model, { provider: "p", id: "off" }] });
    await bot.start();
  };
  await restart();
  t.after(async () => {
    await bot.stop(); await lifecycle("session_shutdown");
    assert.equal(offers(events, "example.pick"), 0);
    assert.equal(offers(events, "example.source"), 0);
    await rm(root, { recursive: true, force: true });
    assert.equal(turns, 0);
  });
  const send = (text, userId = "ou_a", group = false) => bot.receive({ id: "in" + serial++, text, userId,
    chatId: group ? "oc_group" : "dm" + userId, chatType: group ? "group" : "p2p", mentionedBot: group });
  const drain = () => bot.drain();
  const ask = async (...args) => { await send(...args); await drain(); return sent.at(-1)?.text; };
  const wait = async i => { await t.waitFor(() => assert.ok(cards[i], JSON.stringify(sent))); return cards[i]; };
  const click = async (i, choice, who = "ou_a") => {
    const { id, chat, card } = await wait(i);
    const value = typeof choice === "object" ? choice : card.body.elements.filter(e => e.tag === "button")[choice].behaviors[0].value;
    await bot.handleCardAction(id, chat, who, value);
  };
  return { root, stateDir, events, workers, ask, send, drain, click, wait, config, save, restart, sent, updated, cards, resets, changed, sessions };
}

test("demo is a copyable real extension: inspect, select, cancel, confirm under another command and provider", async t => {
  const a = await setup(t);
  const before = await loadConfig(a.stateDir);
  assert.match(await a.ask("/demo help"), /\/demo example/);
  const example = await a.ask("/demo example");
  const config = JSON.parse(example.split("\u0060\u0060\u0060json\n")[1].split("\n")[0]);
  const code = example.split("\u0060\u0060\u0060ts\n")[1].split("\u0060\u0060\u0060")[0];
  await a.send("/demo");
  assert.match(JSON.stringify(await a.wait(0)), /Tea.*Coffee.*Juice/);
  await a.click(0, 1);
  assert.match(JSON.stringify(await a.wait(1)), /Coffee.*No order/);
  await a.click(1, 1);
  await a.drain();
  assert.match(a.sent.at(-1).text, /Cancelled/);
  assert.deepEqual(await loadConfig(a.stateDir), before);
  const copied = join(a.root, "copy.ts");
  await writeFile(copied, code.replaceAll("example.pick", "sample.pick"));
  const copy = (await import(pathToFileURL(copied).href)).default;
  loadExtension(copy, a.events);
  const lifecycle = loadExtension(copy, a.events);
  assert.equal(offers(a.events, "sample.pick"), 0);
  await lifecycle("session_start");
  await lifecycle("session_start");
  assert.equal(offers(a.events, "sample.pick"), 1);
  await lifecycle("session_shutdown");
  assert.equal(offers(a.events, "sample.pick"), 0);
  await lifecycle("session_start");
  a.config.commands = config.commands;
  a.config.commands.sample.action = "sample.pick";
  a.config.defaults = [];
  await a.save();
  await a.send("/sample");
  await a.click(2, 2);
  await a.click(3, 0);
  await a.drain();
  assert.match(a.sent.at(-1).text, /Juice.*No order or charge/);
  await lifecycle("session_shutdown");
  assert.equal(offers(a.events, "sample.pick"), 0);
  assert.deepEqual(a.changed, []);
});

test("explicit defaults survive relink/restart; only requested endpoints return and custom routes win", async t => {
  const a = await setup(t);
  for (const name of ["new","model","thinking","stop","demo"]) assert.ok((await a.ask("/help")).includes("/" + name));
  a.config.defaults = [];
  a.config.commands = { fresh: { action: "session.new", ownerId: "ou_a" },
    status: { argv: [process.execPath, "-e", "console.log('fixed')"] } };
  await a.save();
  await saveCredentials(a.stateDir, a.config);
  await a.restart();
  for (const command of ["/new","/NEW","/model p/off","/stop","/thinking high","/demo","/demo example"])
    assert.equal(await a.ask(command), await a.ask("/help"));
  assert.deepEqual(a.resets, []);
  assert.deepEqual(a.changed, []);
  assert.deepEqual(a.cards, []);
  assert.doesNotMatch(await a.ask("/help", "ou_b"), /fresh/);
  await a.ask("/fresh", "ou_b");
  await a.ask("/fresh", "ou_a", true);
  assert.match(await a.ask("/fresh anything"), /Usage: \/fresh/);
  await a.ask("/fresh");
  assert.deepEqual(a.resets, ["ou_a"]);
  a.config.defaults.push("new", "thinking");
  await a.save();
  const help = await a.ask("/help");
  assert.match(help, /\/new/);
  assert.match(help, /\/thinking/);
  assert.doesNotMatch(help, /\/model|\/stop|\/demo/);
  assert.equal(await a.ask("/status"), "fixed");
  a.config.commands.NEW = a.config.commands.status;
  await a.save();
  assert.equal(await a.ask("/new"), "fixed");
  assert.deepEqual(a.resets, ["ou_a"]);
  assert.throws(() => validateConfig({ ...a.config, defaults: ["unknown"] }));
  assert.throws(() => validateConfig({ ...a.config, commands: { new: a.config.commands.NEW, NEW: a.config.commands.NEW } }));
});

test("revocation during model lookup suppresses both a new picker and page updates", async t => {
  const a = await setup(t);
  a.config.commands.model = { action: "session.model", access: "admin" };
  await a.save();
  await a.ask("/model", "ou_a", true);
  assert.equal(a.cards.length, 1);
  a.workers.getModel = async () => {
    a.config.adminId = "ou_b"; // Original sender still has group access.
    await a.save();
    return { provider: "p", id: "base" };
  };
  await a.click(0, { action: "models", provider: "p", page: 0 });
  assert.equal(a.config.adminId, "ou_b");
  assert.deepEqual(a.updated, []);
  a.config.adminId = "ou_a";
  await a.save();
  await a.ask("/model", "ou_a", true);
  assert.equal(a.config.adminId, "ou_b");
  assert.equal(a.cards.length, 1);
  assert.deepEqual(a.sent, []);
});

test("renamed session commands check the group operator and invalidate old cards on role changes", async t => {
  const a = await setup(t);
  a.config.defaults = [];
  a.config.commands = {
    pick: { action: "session.model", access: "admin" },
    effort: { action: "session.thinking", access: "admin" },
    fresh: { action: "session.new", access: "admin" },
  };
  await a.save();
  for (const text of ["/help", "/pick p/off", "/effort high", "/fresh", "/model p/off"]) {
    assert.doesNotMatch(await a.ask(text, "ou_b", true), /pick|effort|fresh/);
  }
  assert.deepEqual([a.changed, a.cards, a.resets], [[], [], []]);
  await a.ask("/pick", "ou_a", true);
  const select = { action: "set_model", key: "p/off" };
  await a.click(0, select, "ou_b");
  await a.click(0, select, "ou_member");
  assert.deepEqual(a.changed, []);
  await a.click(0, select);
  assert.deepEqual(a.changed, [["group:oc_group", "off"]]);
  a.sessions.clear();
  await a.ask("/effort", "ou_a", true);
  await a.click(1, 1, "ou_member");
  a.config.adminId = "ou_b";
  await a.save();
  await a.click(1, 1);
  await a.click(1, 1, "ou_b");
  assert.equal(a.changed.length, 1);
  await a.ask("/effort", "ou_b", true);
  await a.click(2, 1, "ou_b");
  assert.deepEqual(a.changed.at(-1), ["group:oc_group", "high"]);
});

test("a restricted interrupt cannot cancel a group task, queued actions recheck the actual role", { timeout: 6000 }, async t => {
  const a = await setup(t);
  a.config.defaults = ["demo"];
  a.config.commands = { halt: { action: "session.stop", access: "admin" },
    fresh: { action: "session.new", access: "admin" } };
  await a.save();
  await a.send("/demo", "ou_b", true);
  await a.wait(0);
  await a.send("/halt", "ou_b", true);
  await a.send("/fresh", "ou_a", true);
  await a.click(0, 1, "ou_b");
  await a.wait(1);
  a.config.adminId = "ou_b";
  await a.save();
  await a.click(1, 1, "ou_b");
  await a.drain();
  assert.ok(a.sent.some(s => s.text.includes("Cancelled")));
  assert.deepEqual(a.resets, []);
});

test("renamed interrupt bypasses a full queue and stops the waiting sample", { timeout: 6000 }, async t => {
  const a = await setup(t);
  a.config.defaults = ["demo"];
  a.config.commands.halt = { action: "session.stop" };
  await a.save();
  await a.send("/demo");
  await a.wait(0);
  for (let i = 0; i < 21; i++) await a.send("/help");
  await a.send("/halt");
  await a.drain();
  assert.ok(a.sent.some(s => s.text.includes("cancellation")));
  await a.click(0, 0);
  assert.equal(a.cards.length, 1);
});

test("stop cancels an uncommitted thinking change while the chat worker starts", { timeout: 5000 }, async t => {
  const a = await setup(t);
  const read = a.workers.thinking;
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  a.workers.thinking = async (...args) => { started.resolve(); await gate.promise; return read(...args); };
  try {
    await a.send("/thinking high");
    await started.promise;
    await a.send("/stop");
    await t.waitFor(() => assert.ok(a.sent.length));
  } finally { gate.resolve(); }
  await a.drain();
  assert.deepEqual(a.changed, []);
  assert.match(a.sent[0].text, /cancellation/);
});

test("renamed thinking controls: effective state, group scope, disabled and stale cards", async t => {
  const a = await setup(t);
  a.config.defaults = ["new"];
  a.config.commands = { effort: { action: "session.thinking" }, pick: { action: "session.model" } };
  await a.save();
  await a.ask("/effort");
  assert.match(JSON.stringify(a.cards[0]), /p\/base.*low.*high/);
  await a.click(0, 1, "ou_b");
  await a.click(0, { action: "set_model", key: "p/off" });
  await a.click(0, { action: "set_thinking", level: "max" });
  assert.deepEqual(a.changed, []);
  await a.click(0, 1);
  await a.click(0, 0);
  assert.match(JSON.stringify(a.updated.at(-1)), /high/);
  assert.deepEqual(a.changed, [["ou_a","high"]]);
  assert.match(await a.ask("/effort high", "ou_b"), /high/);
  await a.ask("/effort", "ou_a", true);
  await a.click(1, 1, "stranger");
  await a.click(1, 1, "ou_b");
  assert.equal(a.changed.length, 3);
  await a.ask("/effort");
  await a.ask("/new");
  await a.click(2, 1);
  assert.equal(a.changed.length, 3);
  await a.ask("/pick");
  delete a.config.commands.pick;
  await a.save();
  await a.click(3, { action: "set_model", key: "p/off" });
  assert.equal(a.changed.length, 3);
  await a.ask("/effort");
  delete a.config.commands.effort;
  await a.save();
  await a.click(4, 1);
  assert.equal(a.changed.length, 3);
  a.config.defaults = ["model", "thinking"];
  await a.save();
  await a.ask("/thinking");
  await a.ask("/model p/off");
  await a.click(5, 1);
  assert.match(await a.ask("/thinking"), /no adjustable/);
  assert.equal(a.changed.length, 4);
  assert.equal(a.cards.length, 6);
  assert.equal(a.sessions.get("ou_b").level, "high");
});
