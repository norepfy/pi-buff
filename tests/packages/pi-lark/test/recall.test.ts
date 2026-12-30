import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { EventDispatcher } from "@larksuiteoapi/node-sdk";
import { BotController } from "../../../../packages/pi-lark/src/controller.ts";
import { LarkTransport, type LarkSdk } from "../../../../packages/pi-lark/src/lark.ts";
import { writePrivateJson } from "../../../../packages/pi-lark/src/storage.ts";
import type { BotConfig, WorkerFactory } from "../../../../packages/pi-lark/src/types.ts";

async function chat(t: TestContext, beforeOpen = async () => {}, workers?: WorkerFactory) {
  const stateDir = await mkdtemp(join(tmpdir(), "lark-recall-"));
  const config: BotConfig = { version: 2, locale: "en", brand: "lark", appId: "cli_test", appSecret: "test",
    adminId: "ou_admin", allowlist: ["ou_reader"], commands: {}, pushTarget: null };
  await writePrivateJson(join(stateDir, "config.json"), config);

  // Use the SDK's WebSocket event dispatcher, without a connection or API calls.
  let dispatcher!: EventDispatcher;
  const sdk = {
    EventDispatcher,
    Client: class { async request() { return { code: 0, bot: { open_id: "ou_bot" } }; } },
    WSClient: class {
      readonly ready: () => void;
      constructor(options: { onReady(): void }) { this.ready = options.onReady; }
      async start({ eventDispatcher }: { eventDispatcher: EventDispatcher }) {
        dispatcher = eventDispatcher;
        this.ready();
      }
      close() {}
    },
  } as unknown as LarkSdk;
  const transport = new LarkTransport(config, undefined, sdk, undefined, stateDir);
  const delivered: string[] = [];
  const worker = { async run(text: string) { delivered.push(text); }, async close() {} };
  const bot = new BotController({ config, stateDir, transport, workers: workers ?? {
    async open() { await beforeOpen(); return worker; }, async close() {},
  } });
  t.after(async () => { await bot.stop(); await rm(stateDir, { recursive: true, force: true }); });
  await bot.start();

  const chat_id = "oc_reader";
  let seq = 0;
  const emit = (event_type: string, event: object) => dispatcher.invoke({
    schema: "2.0", header: { event_type, event_id: String(++seq), app_id: config.appId }, event,
  }, { needCheck: false });
  const send = (message_id: string, text: string) => emit("im.message.receive_v1", {
    sender: { sender_type: "user", sender_id: { open_id: "ou_reader" } },
    message: { message_id, chat_id, chat_type: "p2p", message_type: "text", content: JSON.stringify({ text }) },
  });
  const recall = (message_id: string) => emit("im.message.recalled_v1", {
    message_id, chat_id, recall_type: "message_owner", recall_time: String(Date.now()),
  });
  return { bot, send, recall, delivered, transport };
}

test("an immediate user recall leaves both neighbors in the same burst intact", async t => {
  const { bot, send, recall, delivered } = await chat(t);
  await Promise.all([send("om_a", "first"), send("om_b", "withdrawn"), send("om_c", "last"), recall("om_b")]);
  await bot.drain();
  assert.deepEqual(delivered, ["first", "last"]);
});

test("/new resets busy Pi before queued prompts can cross sessions", { timeout: 5000 }, async t => {
  const sessions: string[][] = [[]];
  let waiting = false;
  const { bot, send, transport } = await chat(t, undefined, {
    async open() {
      const inputs = sessions.at(-1)!;
      return {
        async isIdle() {
          if (inputs.length) waiting = true;
          return !inputs.length;
        },
        async run(text) { inputs.push(text); },
        async close() {},
      };
    },
    async reset() { sessions.push([]); },
    async close() {},
  });
  transport.send = async () => "om_reply";
  await send("om_a", "running");
  await bot.drain();
  await send("om_b", "waiting");
  await t.waitFor(() => assert.ok(waiting));
  await send("om_c", "queued");
  await send("om_new", "/new");
  await t.waitFor(() => assert.equal(sessions.length, 2, "/new must not wait for the turn to finish"));
  await send("om_d", "fresh");
  await bot.drain();
  assert.deepEqual(sessions, [["running"], ["fresh"]]);
});

for (const [timing, id, survivor] of [
  ["while the session is opening", "om_a", "queued"],
  ["while waiting behind a busy handoff", "om_b", "opening"],
]) {
  test(`user recall ${timing} skips only that message`, { timeout: 5000 }, async t => {
    let release!: () => void, opening = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { bot, send, recall, delivered } = await chat(t, async () => { opening = true; await gate; });
    try {
      await send("om_a", "opening");
      await t.waitFor(() => assert.ok(opening));
      const pending = bot.status.queued;
      await send("om_b", "queued");
      await t.waitFor(() => assert.ok(bot.status.queued > pending));
      await recall(id);
    } finally { release(); }
    await send("om_c", "next");
    await bot.drain();
    assert.deepEqual(delivered, [survivor, "next"]);
  });
}
