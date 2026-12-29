// As in pi-lark/test/interop.test.mjs, replace the pane launch, not the
// worker's protocol. The shared lab supplies isolated Pi sessions and faux AI.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { lab } from "../pi-peer/lab.mjs";
import peer from "../../../packages/pi-peer/extensions/index.ts";
import wake from "../../../packages/pi-wake/extensions/index.ts";
import worker from "../../../packages/pi-lark/src/worker-extension.ts";
import { BotController } from "../../../packages/pi-lark/src/controller.ts";
import { HerdrWorkers } from "../../../packages/pi-lark/src/panes.ts";
import { writePrivateJson, updateConfig } from "../../../packages/pi-lark/src/storage.ts";

export const actor = "ou_alice", other = "ou_bob", job = "a".repeat(32);
export const tool = args => ctx => fauxAssistantMessage(
  fauxToolCall("peer", typeof args === "function" ? args(ctx) : args), { stopReason: "toolUse" });
export const ask = (text, options = {}) => tool({ op: "ask", name: "reviewer", text, ...options });
export const review = ask("Check build", { processReply: true });
export const rows = ctx => ctx.messages.filter(m => m.role === "user" && m.content[0]?.text?.startsWith("[peer]"))
  .flatMap(m => m.content[0].text.split("\n").slice(1).map(line => JSON.parse(line)));
export const last = ctx => rows(ctx).at(-1);
export const answer = (index, text) => tool(ctx => ({ op: "reply", id: rows(ctx)[index].replyTo, text }));
export const results = session => session.calls.flatMap(c => c.messages.slice(-1))
  .filter(m => m.role === "toolResult").map(m => m.isError ? m.content[0].text : true);

export async function boundary(t, { script, reviewer, third, group = false, wholeGroup = false, reverse = false, admin = false, tools, extra = [], localWake = false }) {
  const client = await lab(t, tools);
  const root = process.env.PI_CODING_AGENT_DIR;
  const env = { PI_WAKE_ROOT: join(root, "wake"), PI_SESSION_ENTRY: "managed",
    PI_LARK_SOCKET: join(root, "bridge.sock"), PI_LARK_RUN_ID: "run", PI_LARK_TOKEN: "stub", PI_LARK_WORKER: "0" };
  const old = { ...process.env };
  t.after(() => {
    for (const key of [...Object.keys(env), "PI_WAKE_ACTIVE_SESSION"])
      if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key];
  });
  delete process.env.PI_SESSION_ENTRY;
  if (localWake) process.env.PI_WAKE_ROOT = env.PI_WAKE_ROOT;
  const b = await client("reviewer", reviewer, localWake ? [peer, wake.default ?? wake, ...extra] : undefined);
  const c = third && await client("third", third);
  Object.assign(process.env, env);

  const chatId = group ? "oc_group" : "oc_private";
  const key = group ? "group:" + chatId : actor;
  const config = { version: 2, locale: "en", brand: "feishu", appId: "cli_stub", appSecret: "stub",
    adminId: admin ? actor : "ou_admin", allowlist: [actor, other], groups: wholeGroup ? [chatId] : [], pushTarget: null, commands: {} };
  await writePrivateJson(join(root, "config.json"), config);

  // Retain both the final bubbles and every intermediate version. A leaked
  // result overwritten by a successful final is still a leak.
  const visible = new Map(), history = [], cards = [], errors = [];
  let sequence = 0;
  const transport = {
    async start() {}, async stop() {},
    async send(target, text, _reply, check) {
      await check?.();
      history.push({ target, text });
      const id = String(++sequence);
      visible.set(id, text);
      return id;
    },
    async startStream(target, text) {
      const id = await this.send(target, text);
      return {
        async update(text) { history.push({ target, text }); visible.set(id, text); },
        async recall() { visible.delete(id); },
        async close() {},
      };
    },
    async sendCard(target, card) {
      const id = "card-" + cards.length;
      cards.push({ id, target, card });
      return id;
    },
  };

  const pending = new Set();
  const pool = new HerdrWorkers({ cwd: root, appId: config.appId, async onRequest(...args) {
    const request = bot.handleWorkerRequest(...args);
    pending.add(request);
    try { return await request; } finally { pending.delete(request); }
  } });
  // Only this one prewired socket may be opened. In particular a reset or
  // unexpected delivery must never fall back to launching a real worker.
  const ready = pool.open(key);
  const pane = pool.entries.get(key).worker;
  let a;
  const connected = Promise.withResolvers();
  const server = createServer(s => pane.accept(s, "run", "stub", connected.resolve));
  pane.start = async () => {
    server.listen(env.PI_LARK_SOCKET);
    await once(server, "listening");
    const modules = [wake.default ?? wake, peer, worker, ...extra];
    a = await client(undefined, script, reverse ? modules.reverse() : modules);
    await connected.promise;
  };
  const workers = {
    async open(id) { assert.equal(id, key); assert.ok(pane.isConnected()); return pane; },
    reset: id => pool.reset(id), close: () => pool.close(),
  };
  const bot = new BotController({ config, stateDir: root, transport, workers, onError: e => errors.push(e) });
  t.after(async () => {
    await bot.stop();
    server.close();
    assert.deepEqual(errors, []);
    for (const { target } of [...history, ...cards]) assert.equal(target, chatId);
  });
  await ready;
  // An unexpected turn must fail even when the faux script is exhausted
  // (in that case there is no response callback to record in calls).
  for (const client of [a, b, c].filter(Boolean)) client.session.subscribe(event => {
    if (event.type === "message_end" && event.message.stopReason === "error")
      errors.push(event.message.errorMessage);
  });
  await bot.start();

  async function settle() {
    await a.session.waitForIdle();
    // A read-only IPC round trip fences earlier worker writes. drain() by
    // itself waits for handoff, not for the model or deferred chat sends.
    if (pane.isConnected()) {
      await pane.thinking();
      await Promise.all(pending);
      await pane.thinking();
    }
    await bot.drain();
  }
  let n = 0;
  async function input(text, { sender = actor, id = "msg-" + ++n, mentioned = true, mentionedUsers } = {}) {
    await bot.receive({ userId: sender, chatId, text, id, chatType: group ? "group" : "p2p", mentionedBot: mentioned,
      ...(admin && { managementText: text, mentionedUsers }) });
    await bot.drain();
    await settle();
  }
  async function poll() {
    // Poll again for async return checks and again to catch replays.
    for (let i = 0; i < 3; i++) {
      for (const fn of a.polls) await fn();
      await settle();
    }
  }
  async function event(id = job, source = "verifier") {
    const target = localWake ? b : a;
    const dir = join(env.PI_WAKE_ROOT, "inbox", target.session.sessionManager.getSessionId());
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, id + ".json"), JSON.stringify({ source, kind: "exit_0", count: 1, time: 1 }));
    if (localWake) {
      for (const fn of b.polls) await fn();
      await b.session.waitForIdle();
    }
    await poll();
  }
  function click(index, sender, action) {
    const { id, card } = cards[index];
    const value = card.body.elements.flatMap(e => e.behaviors ?? []).find(b => b.value.action === action).value;
    return bot.handleCardAction(id, chatId, sender, value);
  }
  const allow = enabled => updateConfig(root, cfg => { cfg.allowlist = enabled ? [actor, other] : [other]; });
  return { a, b, c, cards, click, history, input, poll, event, allow,
    get chat() { return [...visible.values()]; }, connected: () => pane.isConnected() };
}
