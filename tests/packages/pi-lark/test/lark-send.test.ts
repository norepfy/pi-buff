import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import larkBot from "../../../../packages/pi-lark/src/index.ts";
import { BotController } from "../../../../packages/pi-lark/src/controller.ts";
import { LarkTransport, type LarkSdk } from "../../../../packages/pi-lark/src/lark.ts";
import { deliverSend, parseSendTarget } from "../../../../packages/pi-lark/src/send.ts";
import { loadConfig, prepareState, writePrivateJson } from "../../../../packages/pi-lark/src/storage.ts";
import { registerSendTool } from "../../../../packages/pi-lark/src/push-tools.ts";
import type { BotConfig, BotTransport, WorkerEvent } from "../../../../packages/pi-lark/src/types.ts";

function fakeSdk() {
  const created: any[] = [];
  const fileUploads: any[] = [];
  const imageUploads: any[] = [];
  let seq = 0;
  const api = {
    create: async (payload: any): Promise<any> => {
      created.push(payload);
      return { code: 0, data: { message_id: `om_${++seq}` } };
    },
    reply: async (payload: any): Promise<any> => {
      created.push(payload);
      return { code: 0, data: { message_id: `om_${++seq}` } };
    },
    patch: async () => ({ code: 0 }),
    delete: async () => ({ code: 0 }),
  };
  const sdk = {
    Client: class {
      im = {
        v1: {
          message: api,
          file: {
            create: async (payload: any) => {
              fileUploads.push(payload);
              return { code: 0, data: { file_key: `file_${fileUploads.length}` } };
            },
          },
          image: {
            create: async (payload: any) => {
              imageUploads.push(payload);
              return { code: 0, data: { image_key: `img_${imageUploads.length}` } };
            },
          },
        },
      };
      cardkit = { v1: { card: { create: async () => ({ code: 99991672 }) }, cardElement: {} } };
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
  return { sdk, api, created, fileUploads, imageUploads };
}

test("only lark_send is registered (no lark_push or lark_reply aliases) and /lark push is removed", () => {
  const tools: string[] = [];
  const commands: string[] = [];
  larkBot({
    registerTool(tool: any) { tools.push(tool.name); },
    registerCommand(name: string, spec: any) {
      commands.push(name);
      if (name === "lark") {
        const completions = spec.getArgumentCompletions("").map((c: any) => c.value);
        assert.equal(completions.includes("push"), false);
        assert.ok(completions.includes("link"));
        assert.ok(completions.includes("help"));
      }
    },
    on() {},
    events: { on: () => () => {}, emit() {} },
  } as any);
  assert.deepEqual(tools, ["lark_send"]);
  assert.ok(commands.includes("lark"));
});

test("parseSendTarget rejects ambiguous names, mentions, partial IDs and path traversal", () => {
  assert.deepEqual(parseSendTarget("oc_team_1"), { id: "oc_team_1", type: "chat_id", label: "group" });
  assert.deepEqual(parseSendTarget("ou_alice_1"), { id: "ou_alice_1", type: "open_id", label: "DM" });
  for (const bad of ["", "   ", "Design Team", "@Alice", "oc_", "ou_", "oc_../evil", "alice@example.com", "12345", null, undefined]) {
    assert.equal(parseSendTarget(bad), undefined, `expected reject for ${String(bad)}`);
  }
});

test("independent local session A sends directly to two groups and a DM with text, image and file (no listener or relay)", async t => {
  const root = await mkdtemp(join(tmpdir(), "lark-send-multi-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config: BotConfig = {
    version: 2, locale: "en", brand: "lark", appId: "cli_multi", appSecret: "secret",
    adminId: "ou_admin", allowlist: [], commands: {},
  };
  await writeFile(join(root, "photo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]));
  await writeFile(join(root, "report.pdf"), Buffer.from("%PDF-1.4\nhello"));
  const fake = fakeSdk();
  const transport = new LarkTransport(config, undefined, fake.sdk, undefined, root);
  const tools = new Map<string, any>();
  registerSendTool({ registerTool(tool: any) { tools.set(tool.name, tool); } } as any, (msg) => deliverSend(transport, msg));
  const send = (args: any) => tools.get("lark_send").execute("call", args);

  // Two distinct groups + one DM, no preconfigured target, no listener.
  const r1 = await send({ to: "oc_group_a", text: "Hello group A" });
  const r2 = await send({ to: "oc_group_b", path: "photo.png", text: "Build chart" });
  const r3 = await send({ to: "ou_alice", path: "report.pdf", name: "summary.pdf", text: "Your PDF" });
  assert.match(r1.content[0].text, /Sent to group oc_group_a/);
  assert.match(r2.content[0].text, /Image and text sent to group oc_group_b/);
  assert.match(r3.content[0].text, /File and text sent to DM ou_alice/);

  // Force image to be sent as file attachment.
  const r4 = await send({ to: "oc_group_a", path: "photo.png", as: "file" });
  assert.match(r4.content[0].text, /File sent to group oc_group_a/);

  // Reject ambiguous name without touching SDK.
  const beforeCount = fake.created.length;
  await assert.rejects(() => send({ to: "General", text: "hi" }), /explicit chat_id.*open_id.*Nothing sent/i);
  assert.equal(fake.created.length, beforeCount);

  assert.equal(fake.imageUploads.length, 1);
  assert.equal(fake.fileUploads.length, 2);
  assert.equal(fake.created[0].params.receive_id_type, "chat_id");
  assert.equal(fake.created[0].data.receive_id, "oc_group_a");
  assert.equal(fake.created[1].data.msg_type, "image");
  assert.equal(fake.created[1].data.receive_id, "oc_group_b");
  assert.equal(fake.created[3].data.msg_type, "file");
  assert.equal(fake.created[3].params.receive_id_type, "open_id");
  assert.equal(fake.created[3].data.receive_id, "ou_alice");
  assert.equal(fake.created[5].data.msg_type, "file");
});

test("legacy pushTarget in config.json and stale push-target.json are ignored and never select a destination", async t => {
  const root = await mkdtemp(join(tmpdir(), "lark-legacy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stateDir = await prepareState(root, ".pi");
  const legacy = {
    version: 2, locale: "en", brand: "feishu", appId: "cli_legacy", appSecret: "secret",
    adminId: "ou_admin", allowlist: [], commands: {},
    pushTarget: { version: 1, appId: "cli_legacy", chatId: "oc_old_target", chatType: "group", setBy: "ou_admin", setAt: "2026-01-01T00:00:00Z" },
  };
  await writePrivateJson(join(stateDir, "config.json"), legacy);
  await writePrivateJson(join(stateDir, "push-target.json"), legacy.pushTarget);
  const loaded = await loadConfig(stateDir);
  assert.ok(loaded);
  assert.equal("pushTarget" in loaded, false);
  const fake = fakeSdk();
  const transport = new LarkTransport(loaded, undefined, fake.sdk, undefined, root);
  const missingTarget = await deliverSend(transport, { to: "", text: "oops" });
  assert.equal(missingTarget.ok, false);
  assert.equal(fake.created.length, 0);
});

test("outbound send grants zero inbound remote-control authority", async t => {
  const dir = await mkdtemp(join(tmpdir(), "lark-inbound-iso-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config: BotConfig = {
    version: 2, locale: "en", brand: "lark", appId: "cli_iso", appSecret: "secret",
    adminId: "ou_admin", allowlist: [], groups: [], commands: {},
  };
  await writePrivateJson(join(dir, "config.json"), config);
  const sent: Array<{ chat: string; text: string }> = [];
  const handoffs: string[] = [];
  const transport: BotTransport = {
    async start() {},
    async stop() {},
    async send(chat, text) { sent.push({ chat, text }); return `om_${sent.length}`; },
    async startStream(chat, text) { sent.push({ chat, text }); return { async update() {}, async close() {} }; },
  };
  const bot = new BotController({
    config, stateDir: dir, transport,
    workers: {
      async open() { return { async run(text) { handoffs.push(text); }, async close() {} }; },
      async close() {},
    },
  });
  await bot.start();
  try {
    // Outbound send to an unauthorized group & user succeeds via controller.
    const out = await bot.handleWorkerRequest("ou_admin", { action: "send", to: "oc_stranger", text: "Public notice" });
    assert.equal(out.ok, true);
    // Bound send with a revoked/unknown senderId MUST be rejected and never fall through.
    const revoked = await bot.handleWorkerRequest("ou_admin", { action: "send", senderId: "ou_revoked", to: "oc_stranger", text: "stale" });
    assert.equal(revoked.ok, false);
    assert.match(revoked.text, /stopped|permissions/i);
    // Neither the stranger group nor stranger user gains inbound remote-control access.
    await bot.receive({ id: "m1", userId: "ou_stranger", chatId: "ou_stranger", chatType: "p2p", text: "run rm -rf" });
    await bot.receive({ id: "m2", userId: "ou_stranger", chatId: "oc_stranger", chatType: "group", mentionedBot: true, text: "hello" });
    await bot.drain();
    assert.deepEqual(handoffs, []);
  } finally {
    await bot.stop();
  }
});

test("media/text partial, ambiguous and validation failures report accurately without leaking secrets", async t => {
  const root = await mkdtemp(join(tmpdir(), "lark-send-err-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config: BotConfig = {
    version: 2, locale: "en", brand: "lark", appId: "cli_err", appSecret: "secret",
    adminId: "ou_admin", allowlist: [], commands: {},
  };
  await writeFile(join(root, "img.png"), Buffer.from([1, 2, 3, 4]));
  await writeFile(join(root, "empty.png"), Buffer.alloc(0));
  await writeFile(join(root, "big.png"), Buffer.alloc(0));
  await truncate(join(root, "big.png"), 10 * 1024 * 1024 + 1);
  const fake = fakeSdk();
  const transport = new LarkTransport(config, undefined, fake.sdk, undefined, root);

  // Empty & oversized images rejected before upload.
  const emptyRes = await deliverSend(transport, { to: "oc_team", path: "empty.png" });
  assert.match(emptyRes.text, /Not sent.*empty/i);
  const bigRes = await deliverSend(transport, { to: "oc_team", path: "big.png" });
  assert.match(bigRes.text, /Not sent.*10 MB/i);
  assert.equal(fake.imageUploads.length, 0);

  // Image sent, then text rejected with API code (no secret leak).
  fake.api.create = async (payload: any) => payload.data.msg_type === "image"
    ? { code: 0, data: { message_id: "om_img" } }
    : { code: 230001, msg: "secret-detail", data: { token: "secret-token" } };
  const partial = await deliverSend(transport, { to: "oc_team", path: "img.png", text: "caption" });
  assert.equal(partial.ok, false);
  assert.match(partial.text, /Image sent\. Text: Not sent.*230001/i);
  assert.doesNotMatch(partial.text, /secret/);

  // Multi-part text: part 1 sent, part 2 fails.
  let part = 0;
  fake.api.create = async () => ++part === 1 ? { code: 0, data: { message_id: "om_1" } } : { code: 230001 };
  const chunkFail = await deliverSend(transport, { to: "oc_team", text: "x".repeat(12_001) });
  assert.equal(chunkFail.ok, false);
  assert.match(chunkFail.text, /1\/2 sent\. Part 2: Not sent.*230001/);

  // Ambiguous: no message_id returned.
  fake.api.create = async () => ({ code: 0, data: { token: "secret" } });
  const unknown = await deliverSend(transport, { to: "oc_team", text: "hello" });
  assert.equal(unknown.ok, false);
  assert.match(unknown.text, /Delivery unknown.*no message ID.*Check chat/i);
  assert.doesNotMatch(unknown.text, /secret/);
});
