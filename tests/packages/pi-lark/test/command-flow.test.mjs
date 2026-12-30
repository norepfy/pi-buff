// No model/provider keys, real accounts, sockets, browser, or Lark API.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { createServer } from "node:net";
import { createFauxCore, fauxAssistantMessage as answer, fauxToolCall as call } from "@earendil-works/pi-ai";
import { createAgentSession, createEventBus, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { HerdrWorkers } from "../../../../packages/pi-lark/src/panes.ts";
import worker from "../../../../packages/pi-lark/src/worker-extension.ts";
import { BotController } from "../../../../packages/pi-lark/src/controller.ts";
import { validateConfig, writePrivateJson } from "../../../../packages/pi-lark/src/storage.ts";
import codex from "../../../../packages/pi-codex/src/index.ts";
import { accountKey } from "../../../../packages/pi-codex/src/shared.ts";
import { saveCredits } from "../../../../packages/pi-codex/src/credits.ts";

const account = "demo-secret-id";
const owner = "ou_owner", admin = "ou_admin", other = "ou_user";
const binding = accountKey(account);
const commands = { codex: {
  ownerId: owner, account: binding, action: "codex.quota", description: "Plan overview",
  subcommands: { credits: { action: "codex.credits", description: "API balance" },
    reset: { action: "codex.reset", description: "Choose a card" } },
} };
async function setup(t, mode = "both") {
  const dir = await mkdtemp(join(tmpdir(), "offline-commands-"));
  const stateDir = join(dir, ".pi/lark");
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  const events = createEventBus(), handlers = {}, tools = [], cards = [], sent = [], updates = [], posts = [], requests = [];
  const config = validateConfig({ version: 2, adminId: admin, appId: "cli_offline", appSecret: "fake_secret",
    brand: "feishu", allowlist: [owner, other], groups: ["oc_team"], pushTarget: null, locale: "en", commands });
  const save = () => writePrivateJson(join(stateDir, "config.json"), config);
  const login = id => writeFile(join(dir, "auth.json"), JSON.stringify(id ? { "openai-codex": { accountId: id, access: "fake-token" } } : {}));
  await login(account);
  const now = Date.now(), date = hours => new Date(now + hours * 3600000).toISOString();
  const backend = { status: 200, used: 100, account,
    list: [ { id: "late", status: "available", expires_at: date(48) }, { id: "first", status: "available", expires_at: date(1) },
      { id: "dead", status: "available", expires_at: date(-1) }, { id: "used", status: "used" } ] };
  const benefit = { org: "org-demo", expiresAt: now + 36000000 };
  await saveCredits(account, benefit, { checkedAt: now, grants: [{ issuedCents: 3000, cents: 2150, expiresAt: benefit.expiresAt }] });
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    requests.push(url);
    if (url.includes("aihot.news")) return Response.json({ events: ["reset_credit", "reset"].map((type, i) =>
      ({ status: "announced", type, estimate: { from: date(3 + i) } })) });
    if (url.includes("/benefits/")) return Response.json({ benefit: { currency: "USD", expires_at: date(10) } });
    if (url.includes("/product-account-links/")) return Response.json({ links: [{ source_account_id: account,
      destination_type: "api_org", state: "active", destination_account_id: benefit.org }] });
    if (url.endsWith("/consume")) {
      const { credit_id } = JSON.parse(init.body);
      posts.push(credit_id);
      await backend.onConsume?.();
      if (backend.lost) throw Error("lost");
      if (!backend.stale) backend.list = backend.list.filter(c => c.id !== credit_id);
      backend.used = 0;
      return Response.json({ code: "reset" });
    }
    if (url.endsWith("/wham/usage")) {
      await backend.onUsage?.();
      return Response.json({ account_id: backend.account, rate_limit: {
        primary_window: { used_percent: backend.used, limit_window_seconds: 18000, reset_after_seconds: 7200 },
        secondary_window: { used_percent: 35, limit_window_seconds: 604800, reset_at: Math.floor(now/1000) + 86400 },
      } }, { status: backend.status });
    }
    if (url.endsWith("/rate-limit-reset-credits")) {
      await backend.onList?.();
      return Response.json({ credits: backend.list });
    }
    throw Error("unrecognized mock request");
  });
  let bot, turns = 0, command;
  const model = { provider: "openai", id: "gpt-6.2-astra", api: "openai-responses" };
  backend.model = model;
  const ctx = { hasUI: false, model, modelRegistry: { find(provider, id) { return { ...model, provider, id }; } }, ui: { setWidget() {} } };
  const load = async () => {
    codex({ events, on: (k, fn) => { handlers[k] = fn; }, registerCommand(name, spec) { if (name === "codex") command = spec.handler; }, registerTool: tool => tools.push(tool) });
    await handlers.session_start({}, ctx);
  };
  const unload = () => handlers.session_shutdown?.({}, ctx);
  t.after(async () => {
    await bot?.stop();
    await unload();
    if (old === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = old;
    await rm(dir, { force: true, recursive: true });
    assert.equal(turns, 0);
  });
  if (mode !== "lark" && mode !== "reverse") await load();
  if (mode !== "codex") {
    await save();
    const workers = mode === "managed" ? new HerdrWorkers({ cwd: dir, appId: config.appId,
      onRequest: (...args) => bot.handleWorkerRequest(...args) }) :
      { async getModel() { return backend.model; }, async open() { turns++; throw Error("NO MODEL"); }, async close() {} };
    bot = new BotController({ config: structuredClone(config), stateDir, events, workers,
      transport: { async start() {}, async stop() {},
        async send(chat, text) { sent.push(text); return "msg" + sent.length; },
        async startStream(chat, text) {
          const index = sent.push(text) - 1;
          return { async update(next) { sent[index] = next; }, async close() {} };
        },
        async sendCard(chat, card) {
          if (backend.failCard === cards.length) throw Error("test offline");
          const id = "card" + cards.length; cards.push({ id, card }); return id; },
        async updateCard(id, card) { updates.push({ id, card }); },
      },
    });
    await bot.start();
    if (mode === "reverse") await load();
  }
  let serial = 0;
  const send = (text, userId = owner, group = false) => bot.receive({ text, userId, chatId: group ? "oc_team" : "dm",
    id: "in" + serial++, chatType: group ? "group" : "p2p", mentionedBot: group });
  const ask = async (...args) => { await send(...args); await bot.drain(); return sent.at(-1); };
  const waitCard = async i => {
    await t.waitFor(() => assert.ok(cards[i], JSON.stringify(sent)));
    return cards[i];
  };
  const click = (i, button, who = owner, chat = "dm", id = cards[i].id) => {
    const value = cards[i].card.body.elements.filter(e => e.tag === "button")[button].behaviors[0].value;
    return bot.handleCardAction(id, chat, who, value);
  };
  const pick = async (i = 0) => { await send("/codex reset"); await waitCard(i); await click(i, 1); return waitCard(i + 1); };
  const invoke = async (name, args = {}) => (await tools.findLast(t => t.name === name).execute("test", args, undefined, undefined, ctx)).content[0].text;
  const query = () => invoke("codex_status", { topic: "quota" });
  return { bot, query, invoke, slash: args => command(args, ctx), ctx, dir, handlers, tools, config, save, login, backend, sent, send, ask, waitCard, click, pick, cards, date,
    updates, posts, requests, events, load, unload };
}

test("standalone Codex: separate read-only tool, shared reads, two windows, all expiries, forecasts and authorized balance", async t => {
  const a = await setup(t, "codex");
  assert.deepEqual(a.tools.map(t => t.name).sort(), ["codex_fast", "codex_reset", "codex_status"]);
  const [report, same] = await Promise.all([a.query(), a.query()]);
  assert.equal(report, same);
  for (const part of ["100% used, 0% left", "exhausted", "Week: 35% used, 65% left", "Exact token count unavailable",
    "third-party", "card grant", "quota reset", "Available reset cards: 2", a.date(1), a.date(48), "$21.50", a.date(10), "manually imported"])
    assert.ok(report.includes(part), report + " missing " + part);
  assert.doesNotMatch(report, /fake-token|demo-secret-id|org-demo|late|dead/);
  assert.equal(a.requests.filter(url => url.endsWith("/usage")).length, 1);
  assert.deepEqual(a.posts, []);
  await a.login();
  assert.match(await a.query(), /not logged in/i);
});
for (const status of [401, 500, "mismatch", "switch"]) test("standalone Codex: " + status, async t => {
  const a = await setup(t, "codex");
  if (typeof status === "number") a.backend.status = status;
  if (status === "switch") a.backend.onUsage = () => a.login("other-account");
  if (status === "mismatch") a.backend.account = "other-account";
  const result = await a.query();
  if (typeof status === "number") {
    assert.ok(result.includes("HTTP " + status));
    if (status === 401) assert.match(result, /expired/);
  } else assert.match(result, /changed|verified/);
  assert.doesNotMatch(result, /exhausted|21\.50/);
  assert.deepEqual(a.posts, []);
});

test("standalone Lark: live scoped help, independent actions, fixed argv and arbitrary extension selection", async t => {
  const a = await setup(t, "lark");
  assert.match(await a.ask("/codex"), /provider unavailable/);
  a.config.commands = { job: { argv: [process.execPath, "-e", "console.log('fixed')"], description: "Inspect",
    subcommands: { choose: { action: "local.pick" } } } };
  await a.save();
  a.events.on("pi:command:v1", ({name, offer}) => {
    if (name === "local.pick") offer(async flow => "picked " + await flow.select("Next", ["alpha", "beta"]));
  });
  assert.doesNotMatch(await a.ask("/help"), /codex/);
  assert.match(await a.ask("/job help"), /Inspect.*\n\/job choose/);
  assert.equal(await a.ask("/job"), "fixed");
  await a.send("/job choose");
  await a.waitCard(0);
  await a.click(0, 0);
  await a.bot.drain();
  assert.equal(a.sent.at(-1), "picked 0");
});

for (const mode of ["both", "reverse"]) test(mode + ": exhausted account, no model; DM owner chooses non-first card and confirms once", async t => {
  const a = await setup(t, mode);
  const help = await a.ask("/help");
  for (const name of ["help", "new", "stop", "model", "codex"]) assert.ok(help.includes("/" + name));
  assert.doesNotMatch(await a.ask("/help", other), /codex/);
  for (const args of [[admin], [owner, true], [other]]) assert.doesNotMatch(await a.ask("/codex reset", ...args), /codex/);
  for (const arg of ["help", "typo", "reset confirm", "constructor"]) {
    const text = await a.ask("/codex " + arg);
    for (const part of ["/codex — Plan overview", "/codex credits", "/codex reset"]) assert.ok(text.includes(part), text);
  }
  assert.equal(a.requests.length, 0);
  assert.match(await a.ask("/codex"), /exhausted/);
  assert.match(await a.ask("/codex credits"), /21\.50/);
  const confirmation = await a.pick();
  const first = JSON.stringify(a.cards[0]);
  assert.ok(first.indexOf(a.date(1)) < first.indexOf(a.date(48)));
  assert.equal(a.cards.length, 2);
  const details = JSON.stringify(confirmation);
  for (const part of [binding.slice(0,8), a.date(48), "100% used", "consume one card"]) assert.ok(details.includes(part));
  assert.doesNotMatch(details, /demo-secret-id|fake-token|org-demo|credit_id/);
  await a.click(1, 0, other);
  await a.click(1, 0, admin);
  await a.click(1, 0, owner, "forward");
  await a.click(1, 0, owner, "dm", "forged");
  await a.click(1, 0, "ai");
  assert.deepEqual(a.posts, []);
  await Promise.all([a.click(1, 0), a.click(1, 0)]);
  await a.bot.drain();
  assert.deepEqual(a.posts, ["late"]);
  assert.match(a.sent.at(-1), /Reset applied[\s\S]*100% left[\s\S]*Available reset cards: 1/);
  await a.click(1, 0);
  assert.equal(a.posts.length, 1);
  await a.unload();
  assert.match(await a.ask("/codex"), /provider unavailable/);
  await a.load();
  assert.match(await a.ask("/codex"), /100% left/);
});

test("model speed targets are explicit, verifiable, idempotent and read-only queries never mutate", async t => {
  const a = await setup(t, "codex");
  const read = topic => a.invoke("codex_status", { topic });
  const set = speed => a.invoke("codex_fast", { speed });
  const tier = () => a.handlers.before_provider_request({ payload: {} }, a.ctx)?.service_tier;
  assert.match(await read("speed"), /current: Standard; saved: Standard.*all sessions/);
  assert.match(await set("Fast"), /current: Fast; saved: Fast/);
  assert.match(await set("Fast"), /current: Fast; saved: Fast/);
  assert.equal(tier(), "priority");
  assert.match(await read("speed"), /current: Fast/);
  assert.equal(a.requests.length, 0);
  assert.match(await read("credits"), /21\.50/);
  assert.equal(tier(), "priority");
  assert.match(await set("Ultrafast"), /requires explicit confirmation/);
  assert.equal(tier(), "priority");
  a.ctx.hasUI = true;
  a.ctx.ui.select = async (_, options) => { assert.equal(options[0], "Cancel"); return "Confirm"; };
  assert.match(await set("Ultrafast"), /current: Ultrafast/);
  a.ctx.hasUI = false;
  assert.equal(tier(), "ultrafast");
  a.ctx.model = { ...a.ctx.model, id: "unknown" };
  assert.match(await read("speed"), /current: Standard; saved: Ultrafast/);
  assert.match(await set("Fast"), /unavailable.*saved: Ultrafast/);
  assert.equal(tier(), undefined);
  for (let i = 0; i < 2; i++) assert.match(await set("Standard"), /saved: Standard/);
  assert.match(await a.invoke("codex_reset"), /2 reset\(s\) available/);
  assert.deepEqual(a.posts, []);
  await writeFile(join(a.dir, "codex/settings.json"), "invalid");
  assert.match(await set("Fast"), /Cannot verify/);
  assert.match(await set("Standard"), /saved: Standard/);
});

function references(text) {
  const refs = [...text.matchAll(/Reset #([a-f0-9]{16})/g)].map(m => m[1]);
  assert.equal(refs.length, 2, text);
  return refs;
}

for (const ui of [true, false]) test("model reset spends one exact reference without UI, hasUI=" + ui, async t => {
  const a = await setup(t, "codex");
  a.ctx.hasUI = ui;
  a.ctx.ui.select = a.ctx.ui.confirm = () => assert.fail("unexpected prompt");
  const list = await a.invoke("codex_reset");
  assert.ok(list.indexOf(a.date(1)) < list.indexOf(a.date(48)));
  assert.doesNotMatch(list, /demo-secret-id|late|first$|fake-token/);
  const [, card] = references(list);
  assert.deepEqual(a.posts, []);
  assert.match(await a.invoke("codex_reset", { card }), /Reset applied/);
  assert.match(await a.invoke("codex_reset", { card }), /Cannot verify/);
  assert.deepEqual(a.posts, ["late"]);
});

test("concurrent direct attempts reserve the same reset just once", async t => {
  const a = await setup(t, "codex");
  const [, card] = references(await a.invoke("codex_reset"));
  const results = await Promise.all([1, 2, 3].map(() => a.invoke("codex_reset", { card })));
  assert.equal(results.filter(r => r.includes("Reset applied")).length, 1);
  assert.deepEqual(a.posts, ["late"]);
});

for (const change of ["account", "usage", "replaced", "missing", "duplicate", "expired", "unknown"]) {
  test("direct model reset rechecks " + change, async t => {
    const a = await setup(t, "codex");
    const [, card] = references(await a.invoke("codex_reset"));
    if (change === "account") await a.login("other");
    if (change === "usage") a.backend.account = "other";
    if (change === "replaced") a.backend.list[0].expires_at = a.date(3);
    if (change === "missing") a.backend.list.shift();
    if (change === "duplicate") a.backend.list.push(a.backend.list[0]);
    if (change === "expired") a.backend.list[0].expires_at = a.date(-1);
    if (change === "unknown") a.backend.lost = true;
    const receipt = await a.invoke("codex_reset", { card });
    assert.doesNotMatch(receipt, /Reset applied/);
    if (change === "unknown") {
      assert.match(receipt, /outcome unknown/);
      assert.match(await a.invoke("codex_reset", { card }), /Not retried/);
    }
    assert.deepEqual(a.posts, change === "unknown" ? ["late"] : []);
  });
}

test("local /codex reset keeps native selection, defaults to Cancel and requires explicit Confirm", async t => {
  const a = await setup(t, "codex");
  a.ctx.hasUI = true;
  const notices = [];
  a.ctx.ui.notify = text => notices.push(text);
  a.backend.list[0].title = "Selected pass";
  let confirm = false, prompts = 0;
  a.ctx.ui.select = async (title, options) => {
    prompts++;
    if (options.includes("Confirm")) {
      assert.deepEqual(options, ["Cancel", "Confirm"]);
      assert.ok(title.includes(binding.slice(0, 8)));
      assert.match(title, /consume one card.*2\. Selected pass/);
      return confirm ? "Confirm" : options[0];
    }
    assert.equal(options.length, 2);
    return options[1];
  };
  await a.slash("reset");
  assert.match(notices.at(-1), /Cancelled/);
  assert.deepEqual(a.posts, []);
  confirm = true;
  await a.slash("reset");
  assert.match(notices.at(-1), /Reset applied/);
  assert.deepEqual(a.posts, ["late"]);
  assert.equal(prompts, 4);
});

test("offline /codex fast uses this chat's model, actual permissions and one selection without extra confirmation", async t => {
  const a = await setup(t);
  a.config.commands.codex = { action: "codex.quota", subcommands: { fast: { action: "codex.fast", access: "admin" } } };
  await a.save();
  const tier = () => a.handlers.before_provider_request({ payload: {} }, a.ctx)?.service_tier;
  assert.doesNotMatch(await a.ask("/codex fast", owner), /fast/);
  assert.deepEqual(a.cards, []);
  const pick = async (index, button) => {
    await a.send("/codex fast", admin);
    await a.waitCard(index);
    await a.click(index, button, other);
    await a.click(index, button, admin);
    await a.bot.drain();
    return a.sent.at(-1);
  };
  assert.match(await pick(0, 1), /current: Fast; saved: Fast/);
  assert.match(JSON.stringify(a.cards[0]), /current: Standard.*all sessions.*cost more/);
  assert.equal(tier(), "priority");
  assert.match(await pick(1, 3), /Cancelled/);
  assert.equal(tier(), "priority");
  a.backend.model = { ...a.ctx.model, id: "unknown" };
  assert.match(await pick(2, 2), /unavailable.*current: Standard; saved: Fast/);
  assert.equal(tier(), "priority");
  assert.match(await pick(3, 1), /current: Standard; saved: Standard/);
  assert.equal(tier(), undefined);
  await a.send("/codex fast", admin);
  await a.waitCard(4);
  a.config.adminId = other;
  a.config.allowlist.push(admin);
  await a.save();
  await a.click(4, 1, admin);
  await a.bot.drain();
  assert.equal(tier(), undefined);
  assert.equal(a.requests.length, 0);
});

// Real Pi tool dispatch, worker socket, controller, extension event and approval cards.
// The model's tool calls, platform events and all upstream responses are fixtures.
async function managed(t, a, { group = false, respond = () => "one answer" } = {}) {
  const env = { PI_SESSION_ENTRY: "managed", PI_LARK_SOCKET: join(a.dir, "worker.sock"),
    PI_LARK_RUN_ID: "test", PI_LARK_TOKEN: "test", PI_LARK_WORKER: "0" };
  const workers = a.bot.options.workers;
  const key = group ? "group:oc_team" : owner;
  const ready = workers.open(key);
  const pane = workers.entries.get(key).worker;
  let session, server, fake;
  const old = { ...process.env };
  Object.assign(process.env, env);
  t.after(async () => {
    await a.bot.stop();
    if (session) {
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      session.dispose();
    }
    server?.close();
    for (const k of Object.keys(env)) if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k];
  });
  pane.start = async () => {
    const connected = Promise.withResolvers();
    server = createServer(s => pane.accept(s, "test", "test", connected.resolve));
    await new Promise(resolve => server.listen(env.PI_LARK_SOCKET, resolve));
    const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
    const resourceLoader = new DefaultResourceLoader({ cwd: a.dir, agentDir: a.dir, settingsManager,
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [worker, codex] });
    await resourceLoader.reload();
    const modelRuntime = await ModelRuntime.create({ authPath: join(a.dir, "mock-auth.json"), modelsPath: null, refreshOnCreate: false });
    await modelRuntime.setRuntimeApiKey("openai", "fake");
    fake = createFauxCore({});
    modelRuntime.streamSimple = fake.streamSimple;
    ({ session } = await createAgentSession({ cwd: a.dir, resourceLoader, settingsManager, modelRuntime,
      sessionManager: SessionManager.inMemory(a.dir), model: modelRuntime.getModel("openai", "gpt-4o") }));
    await session.bindExtensions({ mode: "print" });
    await connected.promise;
  };
  await ready;
  return async (name, args = {}, interrupted = false, steps = []) => {
    let result;
    fake.setResponses([() => answer(call(name, args), { stopReason: "toolUse" }), ...steps.map(step => ctx => {
      const text = ctx.messages.at(-1).content.map(c => c.text).join("");
      const [next, input] = step(text);
      return answer(call(next, input), { stopReason: "toolUse" });
    }), ctx => {
      result = ctx.messages.at(-1).content.map(c => c.text).join("");
      return answer(respond(result));
    }]);
    await a.send(args.topic === "quota" ? "现在还剩多少的 quota？" : "request", owner, group);
    await a.bot.drain();
    await session.waitForIdle();
    if (!interrupted) await t.waitFor(() => assert.notEqual(result, undefined));
    return result;
  };
}

for (const chat of ["user", "admin", "group"]) test("managed quota: full report without /codex in " + chat, async t => {
  const a = await setup(t, "managed");
  if (chat === "admin") a.config.adminId = owner;
  if (chat === "group") {
    a.config.allowlist = [];
    a.config.accountBindings = { "codex.reset": { ownerId: owner, account: binding } };
  }
  a.config.commands = chat === "admin" ? { us: { argv: ["us"] }, cn: { argv: ["cn"] } } : {};
  await a.save();
  const invoke = await managed(t, a, { group: chat === "group",
    respond: text => text.includes("Week: 35% used, 65% left") ? "本周还剩 65%" : "no quota" });
  const report = await invoke("codex_status", { topic: "quota" });
  assert.match(report, /5h: 100% used, 0% left/);
  assert.match(report, /Week: 35% used, 65% left/);
  assert.match(report, /Available reset cards: 2/);
  assert.match(report, /21\.50/);
  assert.doesNotMatch(report, /fake-token|demo-secret-id|org-demo/);
  await t.waitFor(() => assert.deepEqual(a.sent, ["本周还剩 65%"]));
  assert.doesNotMatch(await a.ask("/help", owner, chat === "group"), /\/codex/);
  if (chat === "group") {
    assert.match(await invoke("codex_reset"), /binding/);
    assert.deepEqual(a.cards, []);
  }
  assert.deepEqual(a.posts, []);
  assert.equal(a.requests.filter(url => url.endsWith("/usage")).length, 1);
  await a.login();
  assert.match(await invoke("codex_status", { topic: "quota" }), /not logged in/i);
});

test("managed quota: command permissions, names, duplicates and deletion only affect slash commands", async t => {
  const a = await setup(t, "managed");
  const invoke = await managed(t, a);
  const quota = () => invoke("codex_status", { topic: "quota" });
  const action = { action: "codex.quota" };
  a.config.commands = { codex: { ...action, access: "admin" } };
  await a.save();
  assert.doesNotMatch(await a.ask("/codex"), /65% left/);
  assert.deepEqual(a.requests, []);
  assert.match(await quota(), /65% left/);
  a.config.commands = { renamed: a.config.commands.codex };
  await a.save();
  assert.doesNotMatch(await a.ask("/renamed"), /65% left/);
  assert.match(await quota(), /65% left/);
  a.config.commands = { custom: { ...action, ownerId: owner, account: "wrong-account" } };
  await a.save();
  assert.match(await a.ask("/custom"), /does not match/);
  assert.match(await quota(), /65% left/);
  a.config.commands = { left: action, right: action };
  await a.save();
  assert.match(await quota(), /65% left/);
  a.config.commands = {};
  await a.save();
  assert.match(await quota(), /65% left/);
  a.events.on("pi:command:v1", ({ offer }) => offer(async () => "wrong", { model: true }));
  assert.match(await quota(), /provider/i);
});

for (const change of ["command", "login", "revocation", "group revocation"]) test("managed quota: in-flight " + change, async t => {
  const a = await setup(t, "managed");
  const group = change === "group revocation";
  if (group) {
    a.config.allowlist = [];
    await a.save();
  }
  const invoke = await managed(t, a, { group, respond: text => text });
  let changed = false;
  a.backend.onUsage = async () => {
    changed = true;
    if (change === "login") return a.login("different-account");
    if (group) a.config.groups = [];
    else if (change === "revocation") a.config.allowlist = [];
    else a.config.commands = {};
    await a.save();
  };
  const result = await invoke("codex_status", { topic: "quota" }, group || change === "revocation");
  assert.ok(changed);
  if (change === "command") assert.match(result, /65% left/);
  else {
    assert.doesNotMatch(result ?? "", /65% left|exhausted|Codex #/);
    if (change === "login") assert.match(result, /account changed/i);
    else {
      const count = a.requests.length;
      await a.send("现在还剩多少的 quota？", owner, group);
      await a.bot.drain();
      assert.equal(a.requests.length, count);
      assert.doesNotMatch(a.sent.join(" "), /65% left|exhausted|Codex #/);
    }
  }
});

test("a missing or unrelated managed entry cannot fall back to local tools", async t => {
  const previous = process.env.PI_SESSION_ENTRY;
  process.env.PI_SESSION_ENTRY = "managed";
  let a;
  try { a = await setup(t, "codex"); }
  finally {
    if (previous === undefined) delete process.env.PI_SESSION_ENTRY;
    else process.env.PI_SESSION_ENTRY = previous;
  }
  a.ctx.sessionManager = {};
  let calls = 0;
  a.events.emit("pi:session-entry", { ctx: { sessionManager: {} }, current() { calls++; } });
  for (const [name, args] of [["codex_status", { topic: "credits" }], ["codex_fast", { speed: "Fast" }], ["codex_reset", {}]]) {
    await assert.rejects(a.invoke(name, args), /No active command provider/);
  }
  assert.equal(calls, 0);
  assert.deepEqual(a.requests, []);
  assert.equal(a.handlers.before_provider_request({ payload: {} }, a.ctx), undefined);
});

test("Ultrafast still requires a separate personal decision; invalidated speed cards do not change settings", async t => {
  const a = await setup(t);
  a.config.commands.codex.subcommands.fast = { action: "codex.fast" };
  await a.save();
  const tier = () => a.handlers.before_provider_request({ payload: {} }, a.ctx)?.service_tier;
  for (const i of [0, 2]) {
    await a.send("/codex fast");
    await a.waitCard(i);
    await a.click(i, 2);
    assert.match(JSON.stringify(await a.waitCard(i + 1)), /Enable Ultrafast/);
    await a.click(i + 1, 0, admin);
    assert.equal(tier(), undefined);
    await a.click(i + 1, i === 0 ? 1 : 0);
    await a.bot.drain();
    assert.equal(tier(), i === 0 ? undefined : "ultrafast");
  }
  await a.send("/codex fast");
  await a.waitCard(4);
  await a.login("switched");
  await a.click(4, 1);
  await a.bot.drain();
  assert.equal(tier(), "ultrafast");
  assert.match(a.sent.at(-1), /Could not save/);
});

test("model can ask a free-form question and spend the chosen reference without a linked approval", async t => {
  const a = await setup(t, "managed");
  a.config.accountBindings = { "codex.reset": { ownerId: owner, account: binding } };
  await a.save();
  const invoke = await managed(t, a);
  let refs;
  const result = invoke("codex_reset", {}, false, [
    text => {
      refs = references(text);
      return ["lark_card", { title: "Which one?", choices: ["Sooner", "Later"] }];
    },
    text => {
      assert.match(text, /Selected 2: Later/);
      return ["codex_reset", { card: refs[1] }];
    },
  ]);
  await a.waitCard(0);
  await a.click(0, 0, other);
  assert.deepEqual(a.posts, []);
  await a.click(0, 1);
  assert.match(await result, /Reset applied/);
  assert.deepEqual(a.posts, ["late"]);
  assert.equal(a.cards.length, 1);
});

for (const cancel of [false, true]) test("optional confirmation returns feedback only, cancel=" + cancel, async t => {
  const a = await setup(t, "managed");
  const invoke = await managed(t, a);
  const result = invoke("lark_card", { title: "Use a reset?" });
  await a.waitCard(0);
  await a.click(0, 0, other);
  await a.click(0, 0, owner, "elsewhere");
  await a.click(0, cancel ? 1 : 0);
  assert.match(await result, cancel ? /cancel/i : /confirmed/i);
  assert.deepEqual(a.requests, []);
  assert.deepEqual(a.posts, []);
});

test("generic selection in a group only accepts the sender and carries no authority", async t => {
  const a = await setup(t, "managed");
  const invoke = await managed(t, a, { group: true });
  const result = invoke("lark_card", { title: "Where?", details: "Next meeting", choices: ["A", "B"] });
  const card = JSON.stringify(await a.waitCard(0));
  assert.match(card, /Next meeting.*1\. A.*2\. B/);
  await a.click(0, 0, other, "oc_team");
  await a.click(0, 1, owner, "oc_team");
  assert.match(await result, /Selected 2: B/);
  assert.deepEqual(a.posts, []);
});

test("managed tools use the session, not the slash command's access or owner", { timeout: 15000 }, async t => {
  const a = await setup(t, "managed");
  const invoke = await managed(t, a);
  const status = topic => invoke("codex_status", { topic });
  const set = speed => invoke("codex_fast", { speed });
  a.config.commands.codex.subcommands.turbo = { action: "codex.fast", access: "admin" };
  await a.save();
  assert.match(await invoke("codex_reset"), /binding/);
  assert.equal(a.cards.length, 0);
  assert.deepEqual(a.requests, []);
  assert.match(await status("credits"), /21\.50/);
  assert.match(await status("speed"), /gpt-4o.*current: Standard/);
  assert.match(await set("Fast"), /current: Fast; saved: Fast/);
  assert.match(await set("Fast"), /current: Fast; saved: Fast/);
  a.config.commands = {};
  await a.save();
  assert.match(await status("speed"), /current: Fast/);
  assert.match(await set("Standard"), /current: Standard/);
  assert.equal(a.cards.length, 0);
  a.config.accountBindings = { "codex.reset": { ownerId: other, account: binding } };
  await a.save();
  assert.match(await invoke("codex_reset"), /binding/);
  a.config.accountBindings["codex.reset"].ownerId = owner;
  await a.save();
  const [, card] = references(await invoke("codex_reset"));
  a.config.accountBindings["codex.reset"].ownerId = other;
  await a.save();
  assert.match(await invoke("codex_reset", { card }), /binding/);
  assert.deepEqual(a.posts, []);
  a.config.accountBindings["codex.reset"].ownerId = owner;
  await a.save();
  assert.match(await invoke("codex_reset", { card }), /Reset applied/);
  assert.deepEqual(a.cards, []);
  assert.deepEqual(a.posts, ["late"]);
  assert.ok(!a.sent.some(s => s.includes("Reset applied")), "the controller must not send a second answer");
});

function mixedCodex(a) {
  a.config.commands = { codex: { action: "codex.quota", access: "authorized", description: "Quota",
    subcommands: { reset: { action: "codex.reset", access: "admin", ownerId: owner, account: binding,
      description: "Spend one" } } } };
}

test("authorized queries and admin-only owner-bound reset share a route, not a grant", async t => {
  const a = await setup(t);
  mixedCodex(a);
  await a.save();
  const member = "ou_member";
  await a.send("/codex", member);
  await a.bot.receive({ id: "no-mention", userId: admin, chatId: "oc_team", chatType: "group", text: "/codex" });
  await a.bot.receive({ id: "wrong-group", userId: member, chatId: "oc_other", chatType: "group",
    text: "/codex", mentionedBot: true });
  await a.bot.drain();
  assert.deepEqual([a.sent, a.requests], [[], []]);
  for (const who of [[admin], [owner], [other], [member, true]]) {
    for (const command of ["/help", "/codex help", "/codex reset", "/codex reset extra"]) {
      const reply = await a.ask(command, ...who);
      assert.match(reply, /\/codex — Quota/);
      assert.doesNotMatch(reply, /reset|Spend|\/codex help/i);
    }
  }
  assert.deepEqual([a.cards, a.requests], [[], []]);
  for (const who of [[other], [member, true]]) assert.match(await a.ask("/codex", ...who), /exhausted/);
  a.config.adminId = owner;
  await a.save();
  assert.doesNotMatch(await a.ask("/codex reset", owner, true), /Spend|reset/);
  assert.match(await a.ask("/codex help"), /\/codex reset — Spend one/);
  assert.deepEqual(a.cards, []);
  await a.pick();
  await a.click(1, 0, other);
  await a.click(1, 0, owner, "oc_team");
  assert.deepEqual(a.posts, []);
  await a.click(1, 0);
  await a.bot.drain();
  assert.deepEqual(a.posts, ["late"]);
  assert.match(a.sent.at(-1), /Reset applied/);
});

for (const change of ["admin", "binding", "rename", "policy"]) {
  test("stale subcommand confirmation: " + change, async t => {
    const a = await setup(t);
    mixedCodex(a);
    a.config.adminId = owner;
    const subs = a.config.commands.codex.subcommands;
    if (change === "policy") {
      a.config.adminId = admin;
      subs.reset.access = "authorized";
    }
    await a.save();
    await a.pick();
    if (change === "admin") a.config.adminId = admin; // Owner still has ordinary bot access.
    if (change === "policy") subs.reset.access = "admin";
    if (change === "binding") subs.reset.account = "new-account";
    if (change === "rename") { subs.spend = subs.reset; delete subs.reset; }
    await a.save();
    await a.click(1, 0);
    await a.bot.drain();
    assert.deepEqual(a.posts, []);
    if (change === "rename") {
      assert.doesNotMatch(await a.ask("/codex spend", other), /Spend|spend/);
      assert.equal(a.cards.length, 2);
    }
  });
}

test("access is inherited, overridable, validated, and independent from the owner restriction", async t => {
  const a = await setup(t, "lark");
  const calls = [];
  a.events.on("pi:command:v1", ({name, offer}) => offer(async flow => {
    calls.push([name, flow.account]);
    return "Ran " + name;
  }));
  const job = { action: "write", description: "Admin default", access: "admin",
    subcommands: { remove: { action: "remove", description: "Restricted" },
      read: { action: "read", access: "authorized", description: "Shared" } } };
  a.config.commands = { job };
  await a.save();
  for (const who of [[other], ["ou_member", true]]) {
    for (const text of ["/help", "/job help", "/job", "/job remove", "/job unknown"]) {
      const out = await a.ask(text, ...who);
      assert.match(out, /\/job help/);
      assert.doesNotMatch(out, /Admin default|remove|Restricted/);
    }
    assert.match(await a.ask("/job help", ...who), /\/job read — Shared/);
    assert.equal(await a.ask("/job read", ...who), "Ran read");
  }
  assert.deepEqual(calls, [["read", undefined], ["read", undefined]]);
  assert.equal(await a.ask("/job", admin, true), "Ran write");
  assert.equal(await a.ask("/job remove", admin), "Ran remove");
  job.ownerId = owner;
  job.account = binding;
  await a.save();
  assert.doesNotMatch(await a.ask("/job read", admin), /job/);
  assert.doesNotMatch(await a.ask("/job read", owner, true), /job/);
  assert.equal(await a.ask("/job read", owner), "Ran read");
  assert.deepEqual(calls.at(-1), ["read", binding]);
  for (const invalid of [{ access: "everyone" }, { access: null }, { account: "only" }]) {
    assert.throws(() => validateConfig({ ...a.config, commands: { job: { action: "run", ...invalid } } }));
    assert.throws(() => validateConfig({ ...a.config, commands: { job: { action: "run",
      subcommands: { read: { action: "read", ...invalid } } } } }));
  }
  for (const invalid of [{ ownerId: other }, { ownerId: owner, account: "other" }]) {
    assert.throws(() => validateConfig({ ...a.config, commands: { job: { ...job,
      subcommands: { read: { action: "read", ...invalid } } } } }));
  }
});

test("binding is explicit and help/selection never grant permission to consume", async t => {
  const a = await setup(t);
  for (const account of [undefined, "wrong"]) {
    a.config.commands.codex.account = account;
    await a.save();
    assert.match(await a.ask("/codex reset"), /binding/);
  }
  a.config.commands.codex.account = binding;
  await a.save();
  await a.send("/codex reset");
  const { id, card } = await a.waitCard(0);
  const value = card.body.elements.find(e => e.tag === "button").behaviors[0].value;
  for (const action of ["confirm", -1, 2, "1"]) await a.bot.handleCardAction(id, "dm", owner, { ...value, action });
  await a.click(0, 1, other);
  await a.click(0, 2);
  await a.bot.drain();
  assert.equal(a.cards.length, 1);
  assert.match(a.sent.at(-1), /Cancelled/);
  assert.deepEqual(a.posts, []);
});

test("an expired card cannot be redeemed, even inside the confirmation lifetime", async t => {
  const a = await setup(t);
  a.backend.list[0].expires_at = new Date(Date.now() + 80_000).toISOString();
  await a.send("/codex reset");
  await a.waitCard(0);
  await a.click(0, 0);
  await a.waitCard(1);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 85_000);
  await a.click(1, 0);
  await a.bot.drain();
  assert.match(a.sent.at(-1), /expired/);
  assert.deepEqual(a.posts, []);
});

test("duplicate providers are not invoked", async t => {
  const a = await setup(t);
  a.events.on("pi:command:v1", ({ offer }) => offer(async () => "wrong"));
  assert.match(await a.ask("/codex reset"), /ambiguous/);
  assert.equal(a.requests.length, 0);
});

for (const kind of ["cancel", "timeout", "switched", "missing", "replaced", "revoked", "config", "stop", "unloaded", "lost", "stale"]) {
  test("pending confirmation: " + kind, async t => {
    const a = await setup(t);
    await a.pick();
    if (kind === "timeout") { const now = Date.now(); t.mock.method(Date, "now", () => now + 121000); }
    if (kind === "switched") await a.login("different");
    if (kind === "missing") a.backend.list.shift();
    if (kind === "replaced") a.backend.list[0].expires_at = a.date(4);
    if (kind === "revoked") { a.config.allowlist = []; await a.save(); }
    if (kind === "config") { a.config.commands.codex.account = "different"; await a.save(); }
    if (kind === "stop") await a.send("/stop");
    if (kind === "unloaded") await a.unload();
    a.backend[kind] = true;
    await a.click(1, kind === "cancel" ? 1 : 0);
    await a.bot.drain();
    await a.click(1, 0);
    if (kind === "timeout") assert.match(a.sent.at(-1), /timed out/);
    if (kind === "cancel") assert.match(a.sent.at(-1), /Cancelled/);
    if (kind === "lost" || kind === "stale") {
      assert.match(a.sent.at(-1), /unknown/);
      assert.doesNotMatch(a.sent.at(-1), /Reset applied/);
      await a.unload(); await a.load();
      await a.pick(2);
      await a.click(3, 0);
      await a.bot.drain();
      assert.match(a.sent.at(-1), /Not retried/);
      assert.deepEqual(a.posts, ["late"]);
    } else assert.deepEqual(a.posts, []);
  });
}

for (const change of ["stop", "revoked", "rebound"]) {
  test("managed reset: " + change + " during the final card recheck prevents dispatch", async t => {
    const a = await setup(t, "managed");
    a.config.accountBindings = { "codex.reset": { ownerId: owner, account: binding } };
    await a.save();
    const invoke = await managed(t, a);
    const [, card] = references(await invoke("codex_reset"));
    const gate = Promise.withResolvers();
    const dispatch = t.mock.method(a.bot, "handleWorkerRequest");
    let reads = 0;
    // Hold the last response after listing and the quota refresh. The mock
    // deliberately returns a valid card even if cancellation races the read.
    a.backend.onList = () => ++reads === 3 ? gate.promise : undefined;
    const result = invoke("codex_reset", { card }, true);
    try {
      await t.waitFor(() => assert.equal(reads, 3));
      if (change === "stop") {
        await a.send("/stop");
        // receive() queues admission. Wait for the acknowledged interruption.
        await t.waitFor(() => assert.ok(a.sent.some(text => /interrupt|stop/i.test(text))));
      } else {
        if (change === "revoked") a.config.allowlist = [];
        else a.config.accountBindings["codex.reset"].ownerId = other;
        await a.save();
      }
    } finally { gate.resolve(); }
    assert.doesNotMatch(await result ?? "", /Reset applied/);
    // A stopped worker can exit before its listener-side request finishes.
    await Promise.all(dispatch.mock.calls.map(call => call.result));
    await a.bot.drain();
    assert.deepEqual(a.posts, []);
    assert.deepEqual(a.cards, []);
  });
}

for (const change of ["stop", "description", "lost", "revoked", "rebound"]) {
  test("managed reset after dispatch: " + change, { timeout: 12000 }, async t => {
    const a = await setup(t, "managed");
    const invoke = await managed(t, a);
    a.config.accountBindings = { "codex.reset": { ownerId: owner, account: binding } };
    await a.save();
    const gate = Promise.withResolvers();
    a.backend.onConsume = () => gate.promise;
    a.backend.lost = change === "lost";
    const [, card] = references(await invoke("codex_reset"));
    const result = invoke("codex_reset", { card }, change === "stop");
    try {
      await t.waitFor(() => assert.deepEqual(a.posts, ["late"]));
      if (change === "description") a.config.commands.codex.subcommands.reset.description = "Changed";
      if (change === "revoked") a.config.allowlist = [];
      if (change === "rebound") a.config.accountBindings["codex.reset"].ownerId = other;
      await a.save();
      if (change === "stop") {
        await a.send("/stop");
        await a.bot.drain();
        await t.waitFor(() => assert.ok(a.sent.some(s => /interrupt|stop/i.test(s))));
      }
    } finally { gate.resolve(); }
    const text = await result;
    if (change === "stop") {
      await t.waitFor(() => assert.equal(a.sent.filter(s => /Reset applied/.test(s)).length, 1));
    } else {
      assert.doesNotMatch(a.sent.join(" "), /Reset applied|Available reset cards/);
      assert.doesNotMatch(text, /start the task again/i);
      if (change === "description") assert.match(text, /Reset applied/);
      else if (change === "lost") assert.match(text, /outcome unknown/);
      else assert.doesNotMatch(text, /Reset applied|Available reset cards/);
    }
    assert.deepEqual(a.posts, ["late"]);
  });
}

test("managed Fast reports a committed change even if its description changes during readback", async t => {
  const a = await setup(t, "managed");
  a.config.commands.codex.subcommands.fast = { action: "codex.fast" };
  await a.save();
  const invoke = await managed(t, a);
  const workers = a.bot.options.workers, model = workers.getModel.bind(workers);
  let checks = 0;
  workers.getModel = async key => {
    if (++checks === 3) {
      a.config.commands.codex.subcommands.fast.description = "Edited";
      await a.save();
    }
    return model(key);
  };
  assert.match(await invoke("codex_fast", { speed: "Fast" }), /current: Fast; saved: Fast/);
  assert.equal(checks, 3);
});

test("keeping a speed does not overwrite or report stale settings from an open menu", async t => {
  const a = await setup(t);
  a.config.commands.codex.subcommands.fast = { action: "codex.fast" };
  await a.save();
  await a.send("/codex fast");
  await a.waitCard(0);
  await writeFile(join(a.dir, "codex/settings.json"), JSON.stringify({ speed: "Fast" }));
  await a.click(0, 0);
  await a.bot.drain();
  assert.match(a.sent.at(-1), /No changes made.*current: Fast; saved: Fast/);
});

for (const change of ["stop", "description", "lost", "revoked", "rebound"]) {
  test("after dispatch: " + change + " does not imply cancellation or bypass revocation", async t => {
    const a = await setup(t);
    const gate = Promise.withResolvers();
    a.backend.onConsume = () => gate.promise;
    a.backend.lost = change === "lost";
    await a.pick();
    await a.click(1, 0);
    try {
      await t.waitFor(() => assert.deepEqual(a.posts, ["late"]));
      if (change === "stop" || change === "lost") await a.send("/stop");
      if (change === "description") a.config.commands.codex.description = "Revised";
      if (change === "revoked") a.config.allowlist = [];
      if (change === "rebound") a.config.commands.codex.ownerId = other;
      await a.save();
    } finally { gate.resolve(); }
    await a.bot.drain();
    assert.deepEqual(a.posts, ["late"]);
    const received = a.sent.join("\n");
    if (change === "revoked" || change === "rebound") assert.equal(received, "");
    else if (change === "lost") assert.match(received, /outcome unknown/);
    else assert.match(received, /Reset applied[\s\S]*Available reset cards: 1/);
  });
}

for (const index of [0, 1]) test("failed delivery of prompt " + index + " is not a lost redemption result", async t => {
  const a = await setup(t);
  a.backend.failCard = index;
  await a.send("/codex reset");
  if (index) { await a.waitCard(0); await a.click(0, 0); }
  await a.bot.drain();
  assert.match(a.sent.at(-1), /card.*No action taken/);
  assert.deepEqual(a.posts, []);
});
