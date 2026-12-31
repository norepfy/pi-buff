// Real Pi sessions, SQLite mailbox, Wake inbox, worker socket and controller.
// Only the pane launch, model responses, poll clock and external chat are simulated.
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fauxAssistantMessage as reply, fauxToolCall as call } from "@earendil-works/pi-ai";
import { lab } from "../../pi-peer/lab.mjs";
import peer from "../../../../packages/pi-peer/extensions/index.ts";
import wake from "../../../../packages/pi-wake/extensions/index.ts";
import worker from "../../../../packages/pi-lark/src/worker-extension.ts";
import { HerdrWorkers } from "../../../../packages/pi-lark/src/panes.ts";
import { BotController } from "../../../../packages/pi-lark/src/controller.ts";
import { writePrivateJson } from "../../../../packages/pi-lark/src/storage.ts";

const use = args => () => reply(call("peer", args), { stopReason: "toolUse" });
const ask = extra => use({ op: "send", name: "reviewer", text: "Check artifact", ...extra });
const until = async check => {
  for (let i = 0; i < 200; i++) { if (check()) return; await delay(5); }
  assert.fail("Timed out: " + check);
};
async function setup(t, script, responses) {
  const client = await lab(t);
  const root = process.env.PI_CODING_AGENT_DIR;
  const env = { PI_WAKE_ROOT: join(root, "wake"), PI_SESSION_ENTRY: "managed",
    PI_LARK_SOCKET: join(root, "test.sock"), PI_LARK_RUN_ID: "test", PI_LARK_TOKEN: "test", PI_LARK_WORKER: "0" };
  const old = { ...process.env };
  delete process.env.PI_SESSION_ENTRY;
  const b = await client("reviewer", responses);
  Object.assign(process.env, env);
  t.after(() => {
    for (const key of [...Object.keys(env), "PI_WAKE_ACTIVE_SESSION"])
      if (old[key] == null) delete process.env[key]; else process.env[key] = old[key];
  });
  const userId = "ou_test", chatId = "oc_test";
  const config = { version: 2, locale: "en", brand: "feishu", appId: "cli_test", appSecret: "stub",
    adminId: "ou_admin", allowlist: [userId], groups: [], pushTarget: null, commands: {} };
  await writePrivateJson(join(root, "config.json"), config);
  const chat = [], attempts = [];
  const transport = { async start() {}, async stop() {},
    async send(chatTarget, text, _reply, check) {
      assert.equal(chatTarget, chatId);
      await check?.();
      attempts.push(text);
      chat.push(text);
      return String(chat.length);
    },
    async startStream(target, text) {
      const index = chat.length;
      await this.send(target, text);
      return { async update(v) { chat[index] = v; }, async recall() { chat.splice(index, 1); }, async close() {} };
    } };
  const workers = new HerdrWorkers({ cwd: root, appId: config.appId, onRequest: (...args) => bot.handleWorkerRequest(...args) });
  const bot = new BotController({ config, stateDir: root, transport, workers });
  // Keep both ends of the real protocol, replacing only the terminal spawn.
  const ready = workers.open(userId);
  const pane = workers.entries.get(userId).worker;
  let a, server;
  pane.start = async () => {
    const connected = Promise.withResolvers();
    server = createServer(s => pane.accept(s, "test", "test", connected.resolve));
    await new Promise(resolve => server.listen(env.PI_LARK_SOCKET, resolve));
    a = await client(undefined, script, [wake.default ?? wake, peer, worker]);
    await connected.promise;
  };
  t.after(async () => { await bot.stop(); server?.close(); });
  await ready;
  await bot.start();
  let n = 0;
  const message = text => ({ userId, chatId, text, id: "message" + ++n });
  async function input(text) {
    await bot.receive(message(text));
    await bot.drain();
    await a.session.waitForIdle();
    await delay(15);
    await bot.drain();
  }
  await input("Please verify");
  const tick = async () => {
    for (const poll of a.polls) await poll();
    await delay(15);
    await a.session.waitForIdle();
    await delay(15);
  };
  return { a, b, bot, message, tick, chat };
}

test("recall while the model is working keeps both neighboring inputs; /help and /thinking reply before recall", async t => {
  const slow = Promise.withResolvers();
  const { a, bot, message, chat } = await setup(t, ["ready", () => slow.promise, "done", "done"], []);
  try {
    await bot.receive(message("slow task"));
    await bot.drain(); // The worker has acknowledged the handoff.
    await until(() => a.calls.length === 2);
    const middle = message("withdrawn");
    await bot.receive(middle);
    await bot.receive(message("next task"));
    // Give an eager handoff time to reach Pi's follow-up queue before recall.
    await Promise.race([bot.drain(), delay(200)]);
    await bot.receive(message("/help"));
    await bot.receive(message("/thinking"));
    await until(() => chat.some(text => text.includes("/new")));
    await until(() => chat.some(text => text.includes(a.session.model.id)));
    assert.ok(a.session.isStreaming);
    bot.recall(middle.id, middle.chatId);
  } finally { slow.resolve(reply("finished")); }
  await bot.drain();
  await a.session.waitForIdle();
  const inputs = a.calls.at(-1).messages.filter(m => m.role === "user").map(m => m.content[0].text.split("\n").at(-1));
  assert.deepEqual(inputs, ["Please verify", "slow task", "next task"]);
});

test("an authorized send is one-way; local text stays local", async t => {
  const { a, b, tick, chat } = await setup(t, [ask(), "Sent"], ["private"]);
  await b.receive(); await tick();
  assert.match(b.calls[0].messages.at(-1).content[0].text, /Check artifact/);
  assert.deepEqual(chat, ["Sent"]);
  assert.equal(a.calls.length, 2);
});
