import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotController } from "../../../../packages/pi-lark/src/controller.ts";
import { ui } from "../../../../packages/pi-lark/src/i18n.ts";
import { LarkTransport, type LarkSdk } from "../../../../packages/pi-lark/src/lark.ts";
import { writePrivateJson } from "../../../../packages/pi-lark/src/storage.ts";
import type { BotConfig, WorkerEvent } from "../../../../packages/pi-lark/src/types.ts";

// Observe the chat at the SDK boundary: closing CardKit streaming does NOT hide a message.
async function chat(t: TestContext, native = true) {
  const dir = await mkdtemp(join(tmpdir(), "lark-silence-"));
  const config: BotConfig = { version: 2, locale: "en", brand: "lark", appId: "cli_test", appSecret: "test",
    adminId: "ou_admin", allowlist: ["ou_reader"], commands: {} };
  await writePrivateJson(join(dir, "config.json"), config);
  const cards = new Map<string, { text: string }>();
  const sent = new Map<string, { text: string }>();
  const recalls: string[] = [], closed: string[] = [], destinations: string[] = [], faults: unknown[] = [];
  const hooks = { async recall() { return 0; }, async edited() {} };
  const markdown = (value: any) => value.body.elements[0].content;
  const message = {
    async create({ data }: any) {
      const value = JSON.parse(data.content);
      destinations.push(data.receive_id);
      const message_id = "om_" + destinations.length;
      sent.set(message_id, data.msg_type === "file" ? { text: value.file_key }
        : value.type === "card" ? cards.get(value.data.card_id)! : { text: markdown(value) });
      return { code: 0, data: { message_id } };
    },
    async patch({ path, data }: any) {
      sent.get(path.message_id)!.text = markdown(JSON.parse(data.content));
      await hooks.edited();
      return { code: 0 };
    },
    async delete({ path }: any) {
      recalls.push(path.message_id);
      const code = await hooks.recall();
      if (!code) sent.delete(path.message_id);
      return { code };
    },
  };
  const card = {
    async create({ data }: any) {
      if (!native) return { code: 99991672 };
      const card_id = "card_" + cards.size;
      cards.set(card_id, { text: markdown(JSON.parse(data.data)) });
      return { code: 0, data: { card_id } };
    },
    async settings({ path, data }: any) {
      if (!JSON.parse(data.settings).config.streaming_mode) closed.push(path.card_id);
      return { code: 0 };
    },
  };
  const cardElement = { async content({ data, path }: any) {
    cards.get(path.card_id)!.text = data.content;
    await hooks.edited();
    return { code: 0 };
  } };
  const sdk = {
    Client: class {
      im = { v1: { message, file: { create: async () => ({ file_key: "file_report" }) } } };
      cardkit = { v1: { card, cardElement } };
      async request() { return { code: 0, bot: { open_id: "ou_bot" } }; }
    },
    EventDispatcher: class { register() {} },
    WSClient: class {
      options: any;
      constructor(options: any) { this.options = options; }
      async start() { this.options.onReady(); }
      close() {}
    },
  } as unknown as LarkSdk;
  const transport = new LarkTransport(config, undefined, sdk, undefined, dir);
  let emit!: (event: WorkerEvent) => void;
  const bot = new BotController({ config, stateDir: dir, transport, streamInterval: 1, onError: e => faults.push(e),
    workers: { async open() { return { async run(_, sink) { emit = sink; }, async close() {} }; }, async close() {} } });
  t.after(async () => { await bot.stop(); await rm(dir, { recursive: true, force: true }); });
  await bot.start();
  const actor = { senderId: "ou_reader", chatId: "oc_reader" };
  await bot.receive({ id: "input", userId: actor.senderId, chatId: actor.chatId, text: "test" });
  await bot.drain();
  return { bot, dir, emit, actor, hooks, recalls, closed, destinations, faults,
    visible: () => [...sent.values()].map(m => m.text) };
}

test("successful silence never opens a card, even with empty streaming snapshots", async t => {
  const h = await chat(t);
  h.emit({ type: "done", text: "" });
  h.emit({ type: "text", text: "" });
  await h.bot.drain();
  h.emit({ type: "done", text: "  " });
  h.emit({ type: "progress", text: "queued" });
  h.emit({ type: "done", text: "" });
  await h.bot.drain();
  assert.deepEqual(h.visible(), []);
  assert.deepEqual(h.destinations, []);
  assert.deepEqual(h.faults, []);
});

for (const native of [true, false]) test(`silence finishes an already live ${native ? "CardKit" : "IM"} progress card in place without recalling; files, commentary, deferred and explicit replies survive`, async t => {
  const h = await chat(t, native);
  h.emit({ type: "done", text: "public note" });
  await h.bot.drain();
  let resolve!: () => void;
  const edited = new Promise<void>(r => { resolve = r; });
  h.hooks.edited = async () => resolve();
  h.emit({ type: "progress", text: "reading" });
  await h.bot.drain();
  h.emit({ type: "text", text: "draft" });
  await edited;
  assert.match(h.visible()[1]!, /draft/);
  await writeFile(join(h.dir, "result.txt"), "data");
  const send = h.bot.handleWorkerRequest.bind(h.bot, h.actor.senderId);
  assert.equal((await send({ action: "send", to: h.actor.chatId, path: "result.txt" })).ok, true);
  h.emit({ type: "done", text: "" });
  await h.bot.drain();
  assert.equal((await send({ action: "send", to: h.actor.chatId, text: "explicit" })).ok, true);
  h.emit({ type: "done", text: "next" });
  await h.bot.drain();
  assert.deepEqual(h.visible(), ["public note", ui("en").ended, "file_report", "explicit", "next"]);
  assert.deepEqual(h.recalls, []);
  assert.deepEqual(h.closed, native ? ["card_0", "card_1", "card_2"] : []);
  assert.ok(h.destinations.every(id => id === h.actor.chatId));
  assert.deepEqual(h.faults, []);
});

test("empty failure replaces draft with a real error instead of promoting it or recalling it", async t => {
  const h = await chat(t);
  h.emit({ type: "text", text: "provisional" });
  h.emit({ type: "done", text: "", error: true });
  await h.bot.drain();
  assert.equal(h.visible().length, 1);
  assert.match(h.visible()[0]!, /failed/i);
  assert.deepEqual(h.recalls, []);
});

test("in-place completion waits for in-flight updates without recalling or posting a duplicate", async t => {
  const h = await chat(t);
  let begin!: () => void, resume!: () => void;
  const began = new Promise<void>(r => { begin = r; });
  const pending = new Promise<void>(r => { resume = r; });
  h.hooks.edited = async () => { begin(); await pending; };
  h.emit({ type: "text", text: "temporary" });
  await h.bot.drain();
  h.emit({ type: "text", text: "more" });
  await began;
  h.emit({ type: "done", text: "" });
  h.emit({ type: "done", text: "" });
  h.emit({ type: "done", text: "next" });
  await new Promise(r => setImmediate(r));
  assert.deepEqual(h.recalls, []);
  assert.deepEqual(h.closed, []);
  resume();
  await h.bot.drain();
  assert.deepEqual(h.recalls, []);
  assert.deepEqual(h.visible(), [ui("en").ended, "next"]);
  assert.deepEqual(h.closed, ["card_0", "card_1"]);
  assert.deepEqual(h.faults, []);
});

test("open progress preview before delayed empty done and an explicit report never flashes or recalls", async t => {
  const h = await chat(t);
  h.emit({ type: "progress", text: "Checking repository status" });
  await h.bot.drain();
  assert.deepEqual(h.visible(), ["Checking repository status"]);
  // Simulate a separate lark_send arriving before the delayed empty done.
  const send = h.bot.handleWorkerRequest.bind(h.bot, h.actor.senderId);
  assert.equal((await send({ action: "send", to: h.actor.chatId, text: "Separate report" })).ok, true);
  assert.deepEqual(h.visible(), ["Checking repository status", "Separate report"]);
  // Delayed empty done completes the open progress card in place.
  h.emit({ type: "done", text: "" });
  await h.bot.drain();
  assert.deepEqual(h.recalls, []);
  assert.deepEqual(h.visible(), [ui("en").ended, "Separate report"]);
  assert.deepEqual(h.closed, ["card_0"]);
  assert.deepEqual(h.faults, []);
});
