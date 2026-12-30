import test from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtemp, rm } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ui } from "../../../../packages/pi-lark/src/i18n.ts";
import { BotController, ProgressMessage, splitText } from "../../../../packages/pi-lark/src/controller.ts";
import { readConfigSnapshot, updateConfig, writePrivateJson } from "../../../../packages/pi-lark/src/storage.ts";
import type { BotConfig, BotTransport, IncomingMessage, PushTarget, Sender, WorkerFactory } from "../../../../packages/pi-lark/src/types.ts";

const teamTarget: PushTarget = {
  version: 1, appId: "cli_test", chatId: "oc_team", chatType: "group", setBy: "ou_admin", setAt: "2026-01-01T00:00:00Z",
};

async function fixture(prefix: string, overrides: Partial<BotConfig> = {}) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  const config: BotConfig = {
    version: 2, locale: "en", brand: "feishu", appId: "cli_test", appSecret: "secret",
    adminId: "ou_admin", allowlist: ["ou_a", "ou_b", "ou_x", "ou_other", "ou_allowed"],
    groups: [], pushTarget: null, commands: {}, ...overrides,
  };
  await writePrivateJson(join(dir, "config.json"), config);
  return { dir, config };
}

function management(id: string, text: string, userId = "ou_admin"): IncomingMessage {
  return { ...msg(id, userId), text, managementText: text };
}
const msg = (id: string, userId = "ou_a"): IncomingMessage => ({ id, userId, chatId: `chat_${userId}`, text: id });
function deferred<T = void>() { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { resolve, promise }; }
class FakeTransport implements BotTransport {
  sends: { chat: string; text: string; reply?: string }[] = [];
  updates: string[] = [];
  receiver?: (message: IncomingMessage) => Promise<void>;
  sendFile?: (chat: string, path: string, name?: string) => Promise<string>;
  stopped = false;
  async start(receiver: (message: IncomingMessage) => Promise<void>) { this.receiver = receiver; }
  async stop() { this.stopped = true; }
  async send(chat: string, text: string, reply?: string) { this.sends.push({ chat, text, reply }); return `id_${this.sends.length}`; }
  async startStream(chat: string, text: string) {
    const id = await this.send(chat, text);
    return { update: (value: string) => this.update(id, value), close: async () => {} };
  }
  async update(_id: string, text: string) { this.updates.push(text); }
}

function settingsHarness() {
  const transport = new FakeTransport(), calls: string[] = [];
  const turns: { key: string; sender: Sender }[] = [];
  const workers: WorkerFactory = {
    async open(key) { return { async run(text, _emit, _signal, sender) {
      calls.push(`${key}|${text}`);
      turns.push({ key, sender: sender! });
    }, async close() {} }; }, async close() {},
  };
  async function change(bot: BotController, message: IncomingMessage, operation: string, authorized = true) {
    const before = turns.length;
    await bot.receive(message); await bot.drain();
    assert.equal(turns.length, before + 1);
    const { key, sender } = turns[before]!;
    assert.equal(calls.pop(), `${key}|${message.text}`);
    assert.deepEqual(sender.management, authorized ? message : undefined);
    (transport as BotTransport).sendCard = async () => assert.fail("Unexpected management card");
    const result = await bot.handleWorkerRequest(key, { action: "manage", operation, senderId: sender.userId,
      chatId: sender.chatId, management: sender.management, targets: message.mentionedUsers && Object.keys(message.mentionedUsers) });
    assert.equal(result.ok, authorized, result.text);
  }
  return { transport, workers, calls, change };
}

test("deferred answers preserve exact text, stop on uncertain delivery and check access between parts", async () => {
  const { dir, config } = await fixture("deferred-");
  const { transport, workers } = settingsHarness();
  const bot = new BotController({ config, transport, workers, stateDir: dir });
  const origin = { action: "entry" as const, senderId: "ou_a", chatId: "chat_ou_a" };
  const answer = (replyText: string) => bot.handleWorkerRequest("ou_a", { ...origin, replyText });
  try {
    await bot.start(); await bot.receive(msg("question")); await bot.drain();
    transport.sends.length = 0;
    for (const value of ["测".repeat(4001), "🐣".repeat(32000)]) {
      assert.equal((await answer(value)).ok, true);
      assert.equal(transport.sends.map(m => m.text).join(""), value);
      assert(transport.sends.every(m => m.chat === origin.chatId && Buffer.byteLength(m.text) <= 12000));
      transport.sends.length = 0;
    }
    const pair = ["a".repeat(25000), "b".repeat(25000)];
    const sent = await Promise.all(pair.map(answer));
    assert(sent.every(result => result.ok));
    const combined = transport.sends.map(m => m.text).join("");
    assert(combined === pair.join("") || combined === pair.reverse().join(""));
    transport.sends.length = 0;
    assert.equal((await answer("x".repeat(256001))).ok, false);
    const send = transport.send.bind(transport);
    let tries = 0;
    transport.send = async (...args) => {
      if (++tries === 2) throw Error("private diagnostic");
      return send(...args);
    };
    const failed = await answer("测".repeat(9000));
    assert.equal(failed.ok, false);
    assert.match(failed.text, /1\/3 parts confirmed.*unknown.*notified/i);
    assert.doesNotMatch(failed.text, /private diagnostic/);
    assert.equal(tries, 3);
    assert.equal(transport.sends.length, 2);
    assert.match(transport.sends[1].text, /incomplete/);
    transport.sends.length = 0;
    transport.send = async (...args) => {
      const id = await send(...args);
      await updateConfig(dir, c => { c.allowlist = []; });
      return id;
    };
    assert.equal((await answer("测".repeat(9000))).ok, false);
    assert.equal(transport.sends.length, 1);
    assert.equal((await bot.handleWorkerRequest("ou_a", origin)).ok, false);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("a live chat switches UI language without replacing the worker or altering replies", async () => {
  const { dir, config } = await fixture("lark-locale-", { locale: undefined });
  const transport = new FakeTransport();
  const worker: Awaited<ReturnType<WorkerFactory["open"]>> = {
    async run(text, emit) { emit({ type: "done", text }); },
    async close() { assert.fail("language changes must not close the worker"); },
  };
  const workers: WorkerFactory = { async open() { return worker; }, async close() {} };
  const bot = new BotController({ config, stateDir: dir, transport, workers });
  try {
    await bot.start();
    for (const locale of [undefined, "en", "zh"] as const) {
      if (locale) await updateConfig(dir, c => { c.locale = locale; });
      await bot.receive({ ...msg("model-" + locale), text: "/model" });
      await bot.drain();
      assert.match(transport.sends.at(-1)!.text, locale === "en" ? /Current model/ : /当前模型/);
      await bot.receive({ ...msg("prompt-" + locale), text: "Test 原文" });
      await bot.drain();
      assert.match(transport.sends.at(-1)!.text, locale === "en" ? /Working/ : /处理/);
      assert.equal(transport.updates.at(-1), "Test 原文");
    }
  } finally {
    await bot.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("voice notes reach Pi as attachments with their origin, including without a transcription tool", async () => {
  const { dir, config } = await fixture("lark-voice-");
  const transport = new FakeTransport();
  const prepared: string[] = [], prompts: string[] = [];
  (transport as BotTransport).prepareMessage = async (message) => {
    prepared.push(message.id);
    const sourceMessageId = message.parentMessageId ?? message.id;
    return { ...message, attachments: [message.id === "missing"
      ? { status: "failed", type: "audio", name: "audio.opus", sourceMessageId, error: "download_failed" }
      : { status: "ready", type: "audio", path: "/cache/audio.opus", name: "audio.opus", size: 42, sourceMessageId }] };
  };
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open() { return { async run(text) { prompts.push(text); }, async close() {} }; }, async close() {},
  } });
  const note = (id: string, sender = "ou_a"): IncomingMessage => ({
    ...msg(id, sender), text: "", resourceReferences: [{ key: id, name: "audio.opus", type: "audio", apiType: "file" }],
  });
  try {
    await bot.start();
    await bot.receive(note("denied", "ou_unknown"));
    await bot.receive(note("direct"));
    await bot.receive({ ...msg("reply"), parentMessageId: "original" });
    await bot.receive({ ...msg("forward"), text: "", mergedForward: true });
    await bot.receive(note("missing"));
    await bot.drain();
    assert.deepEqual(prepared, ["direct", "reply", "forward", "missing"]);
    assert.equal(prompts.length, 4);
    assert.match(prompts[0], /type=audio path="\/cache\/audio.opus".*source=direct/);
    assert.match(prompts[1], /^reply[\s\S]*source=quoted source_message_id=original/);
    assert.match(prompts[2], /source=forwarded/);
    assert.match(prompts[3], /status=failed type=audio.*download_failed/);
    assert.equal(transport.sends.length, 0);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("rejected IDs stay silent after grants, replays and a listener restart", async () => {
  const { dir, config } = await fixture("lark-replay-");
  const received: string[] = [];
  const transport = new FakeTransport();
  const make = () => new BotController({ config, stateDir: dir, transport, workers: {
    async open() { return { async run(text) { received.push(text); }, async close() {} }; }, async close() {},
  } });
  let bot = make();
  const old = msg("replayed", "ou_guest");
  const oldGroup: IncomingMessage = { ...old, id: "oldgroup", chatId: "oc_team", chatType: "group", mentionedBot: true };
  try {
    await bot.start();
    await bot.receive(old); await bot.receive(oldGroup); await bot.drain();
    assert.equal(transport.sends.length, 0);
    await updateConfig(dir, draft => { draft.allowlist.push(old.userId); });
    await bot.receive(old); await bot.drain();
    await bot.stop();
    bot = make(); await bot.start();
    await bot.receive(oldGroup); await bot.receive(old);
    await bot.receive(msg("fresh", old.userId)); await bot.drain();
    assert.deepEqual(received, ["fresh"]);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("slow denial writes are batched before /stop without reordering grants or replaying IDs", async (t) => {
  const { dir, config } = await fixture("lark-denials-", { allowlist: ["ou_a", "ou_guest"] });
  const path = join(dir, "rejected.json");
  const old = Array.from({ length: 10_000 }, (_, i) => `old-${i}`);
  await writePrivateJson(path, { appId: config.appId, ids: old });
  const rename = fs.rename;
  let writes = 0, writesAtStop = 0, persistedAtStop: string[] = [];
  const mock = t.mock.method(fs, "rename", async (...args: Parameters<typeof rename>) => {
    if (args[1] === path) {
      await new Promise(resolve => setTimeout(resolve, 5));
      writes++;
    }
    return rename(...args);
  });
  syncBuiltinESMExports();
  const transport = new FakeTransport(), calls: string[] = [];
  const make = () => new BotController({ config, stateDir: dir, transport, workers: {
    async open() { return {
      async run(text) { calls.push(text); },
      async interrupt() {
        writesAtStop = writes;
        calls.push("stop");
        persistedAtStop = JSON.parse(await fs.readFile(path, "utf8")).ids;
      },
      async close() {},
    }; }, async close() {},
  } });
  let bot = make();
  const denied = Array.from({ length: 50 }, (_, i) => msg(`denied-${i}`, "ou_guest"));
  const stop = { ...msg("stop"), text: "/stop" };
  try {
    await bot.start();
    await bot.receive(msg("active")); await bot.drain();
    await updateConfig(dir, draft => { draft.allowlist = ["ou_a"]; });
    for (const message of denied) await bot.receive(message);
    await bot.receive(stop); await bot.receive(stop); await bot.drain();
    await updateConfig(dir, draft => { draft.allowlist.push("ou_guest"); });
    await bot.receive(denied[0]!); await bot.receive(msg("fresh", "ou_guest"));
    await bot.drain();
    assert(writesAtStop > 0 && writesAtStop <= 2, `/stop waited for ${writesAtStop} denial writes`);
    assert.deepEqual(persistedAtStop, [...old.slice(50), ...denied.map(m => m.id)]);
    await bot.stop();
    bot = make(); await bot.start();
    for (const message of [...denied, stop, msg("fresh", "ou_guest")]) await bot.receive(message);
    await bot.drain();
    assert.deepEqual(calls, ["active", "stop", "fresh"]);
    assert.equal(transport.sends.filter(s => s.reply === "stop").length, 1);
  } finally {
    mock.mock.restore(); syncBuiltinESMExports();
    await bot.stop(); await rm(dir, { recursive: true, force: true });
  }
});

test("slow control replies do not block grants, another chat or /stop", { timeout: 5000 }, async () => {
  const { dir, config } = await fixture("lark-slow-control-");
  const hold = deferred(), sending = deferred(), stopped = deferred(), ran = deferred();
  const transport = new FakeTransport();
  const send = transport.send.bind(transport);
  transport.send = async (chat, text, reply) => {
    if (reply === "slow") { sending.resolve(); await hold.promise; }
    if (reply === "interrupt") await hold.promise;
    return send(chat, text, reply);
  };
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open() { return { async run(text) { if (text === "other") ran.resolve(); },
      async interrupt() { stopped.resolve(); }, async close() {} }; }, async close() {},
  } });
  let timeout: NodeJS.Timeout | undefined;
  try {
    await bot.start();
    await bot.receive(msg("active")); await bot.drain();
    await bot.receive({ ...msg("slow", "ou_admin"), text: "/stop" }); await sending.promise;
    await bot.receive({ ...msg("interrupt"), text: "/stop" });
    await bot.receive({ ...msg("later", "ou_admin"), text: "/stop" });
    await updateConfig(dir, draft => { draft.allowlist.push("ou_guest"); });
    await bot.receive(msg("other", "ou_guest"));
    await Promise.race([Promise.all([stopped.promise, ran.promise]), new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error("control reply blocked independent input")), 1500);
    })]);
    hold.resolve(); await bot.drain();
    assert.deepEqual(transport.sends.filter(s => s.chat === "chat_ou_admin").map(s => s.reply), ["slow", "later"]);
  } finally {
    clearTimeout(timeout); hold.resolve(); await bot.stop(); await rm(dir, { recursive: true, force: true });
  }
});

test("slow worker interrupt acknowledgement cannot block another chat or report premature success", { timeout: 5000 }, async () => {
  const { dir, config } = await fixture("lark-stop-ack-");
  const ack = deferred(), ran = deferred(), errors: unknown[] = [];
  const transport = new FakeTransport();
  const bot = new BotController({ config, stateDir: dir, transport, onError: e => errors.push(e), workers: {
    async open() { return { async run(text) { if (text === "other") ran.resolve(); },
      async interrupt() { await ack.promise; throw new Error("no ack"); }, async close() {} }; }, async close() {},
  } });
  let timeout: NodeJS.Timeout | undefined;
  try {
    await bot.start(); await bot.receive(msg("active")); await bot.drain();
    await bot.receive({ ...msg("interrupt"), text: "/stop" });
    await bot.receive(msg("other", "ou_b"));
    await Promise.race([ran.promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error("IPC blocked independent chat")), 1500);
    })]);
    assert.equal(transport.sends.length, 0);
    ack.resolve(); await bot.drain();
    assert.equal(errors.length, 1);
    assert.equal(transport.sends.length, 1);
    assert.match(transport.sends[0]!.text, /Could not confirm/);
  } finally {
    clearTimeout(timeout); ack.resolve(); await bot.stop(); await rm(dir, { recursive: true, force: true });
  }
});

test("controller deduplicates across restart, reuses per-user worker and sends streamed/final replies", async () => {
  const { dir, config } = await fixture("lark-controller-");
  try {
    const transport = new FakeTransport();
    const calls: string[] = [];
    const workers: WorkerFactory = {
      async open(user) { return { async run(text, emit) {
        calls.push(`${user}:${text}`);
        emit({ type: "progress", text: "Using read" });
        emit({ type: "text", text: "Draft answer" });
        emit({ type: "done", text: `Answer ${text}` });
      }, async close() {} }; }, async close() {},
    };
    const bot = new BotController({ config, stateDir: dir, transport, workers });
    await bot.start();
    await Promise.all([bot.receive(msg("a")), bot.receive(msg("a")), bot.receive(msg("b", "ou_b")), bot.receive(msg("new-user", "ou_x"))]);
    await bot.drain();
    assert.deepEqual(calls.sort(), ["ou_a:a", "ou_b:b", "ou_x:new-user"]);
    assert.equal(transport.sends.filter((x) => x.text.startsWith("Answer")).length, 0);
    assert(transport.sends.some((x) => x.chat === "chat_ou_x"));
    assert(transport.updates.includes("Answer new-user"));
    assert.equal(transport.sends.filter((x) => x.text.startsWith("Answer")).length, 0, "final replies reuse the streamed bubble");
    await bot.stop();
    const bot2 = new BotController({ config, stateDir: dir, transport: new FakeTransport(), workers });
    await bot2.start(); await bot2.receive(msg("a")); await bot2.drain();
    assert.equal(calls.length, 3);
    await bot2.stop();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("each commentary bubble stays in the source chat and later tools and final answer use fresh cards", async () => {
  const { dir, config } = await fixture("lark-milestones-", { groups: ["oc_shared"], pushTarget: teamTarget });
  const transport = new FakeTransport();
  const last = new Map<string, string>();
  transport.update = async (id, text) => { last.set(id, text); };
  const bot = new BotController({ stateDir: dir, config, transport, streamInterval: 1, workers: {
    async open() { return { async run(_, emit) {
      emit({ type: "progress", text: "working" });
      emit({ type: "text", text: "checking" });
      emit({ type: "done", text: "checked inputs" });
      emit({ type: "progress", text: "read" });
      emit({ type: "done", text: "drafting" });
      emit({ type: "progress", text: "write" });
      emit({ type: "done", text: "finished" });
    }, async close() {} }; }, async close() {},
  } });
  try {
    await bot.start();
    await bot.receive({ ...msg("ask"), chatType: "group", chatId: "oc_shared", mentionedBot: true });
    await bot.drain();
    assert.deepEqual(transport.sends.map(s => s.chat), ["oc_shared", "oc_shared", "oc_shared"]);
    assert.deepEqual([...last], [["id_1", "checked inputs"], ["id_2", "drafting"], ["id_3", "finished"]]);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("messages are handed off without model completion; output and stop are chat-wide", async () => {
  const { dir, config } = await fixture("lark-chat-bridge-");
  const transport = new FakeTransport(); const deliveries: string[] = [];
  let sink: ((event: import("../../../../packages/pi-lark/src/types.ts").WorkerEvent) => void) | undefined, interrupts = 0;
  const worker = { async run(text: string, emit: typeof sink) { deliveries.push(text); sink = emit; },
    async interrupt() { interrupts++; }, async close() {} };
  const bot = new BotController({ config, stateDir: dir, transport,
    workers: { async open() { return worker; }, async close() {} } });
  try {
    await bot.start(); await bot.receive(msg("first")); await bot.drain();
    assert.equal(bot.status.queued, 0, "accepted messages are not model jobs");
    await bot.receive(msg("second")); await bot.drain();
    assert.deepEqual(deliveries, ["first", "second"], "neither input needs a done event");
    assert.equal(transport.sends.length, 0, "handoff creates no placeholder reply tied to an input");
    sink!({ type: "done", text: "combined answer" }); await bot.drain();
    sink!({ type: "done", text: "background follow-up" }); await bot.drain();
    assert.deepEqual(transport.updates, ["combined answer", "background follow-up"]);
    assert(transport.sends.every((s) => s.reply === undefined));
    await bot.receive({ ...msg("stop"), text: "/stop" }); await bot.drain();
    assert.equal(interrupts, 1, "stop reaches Pi even when no handoff is pending");
    assert.deepEqual(deliveries, ["first", "second"]);
    await bot.stop(); sink!({ type: "done", text: "late" });
    assert(!transport.updates.includes("late"));
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("slow outbound replies do not block input handoff", async () => {
  const { dir, config } = await fixture("lark-independent-io-");
  const transport = new FakeTransport(), started = deferred(), gate = deferred(), second = deferred();
  const originalSend = transport.send.bind(transport);
  transport.send = async (...args) => { started.resolve(); await gate.promise; return originalSend(...args); };
  const worker = { async run(text: string, emit: (event: import("../../../../packages/pi-lark/src/types.ts").WorkerEvent) => void) {
    if (text === "first") emit({ type: "done", text: "answer" }); else second.resolve();
  }, async close() {} };
  const bot = new BotController({ config, stateDir: dir, transport,
    workers: { async open() { return worker; }, async close() {} } });
  try {
    await bot.start(); await bot.receive(msg("first")); await started.promise;
    await bot.receive(msg("second")); await second.promise;
    gate.resolve(); await bot.drain();
    assert.equal(bot.status.queued, 0);
  } finally { gate.resolve(); await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("a listener cannot start without a locally bound admin", async () => {
  const { dir, config } = await fixture("lark-unbound-", { adminId: undefined });
  const transport = new FakeTransport();
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open() { throw new Error("unused"); }, async close() {},
  } });
  try {
    await assert.rejects(bot.start(), /administrator/);
    assert.equal(bot.status.active, false);
    assert.equal(transport.receiver, undefined);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("only the admin can grant and revoke persistent user access across DMs and groups", async () => {
  const { dir, config } = await fixture("lark-allowlist-", { allowlist: ["ou_a"] });
  const { transport, workers, calls, change } = settingsHarness();
  const member = "ou_member000";
  const group: IncomingMessage = { ...msg("group", member), chatId: "oc_room", chatType: "group", mentionedBot: true };
  const grant = { ...management("grant", "on_hold_long 和 oc_example 项目有 ops@team.example.org，授权 @_user_2 使用你"), mentionedUsers: { "@_user_2": member } };
  const bot = new BotController({ config, stateDir: dir, transport, workers });
  const restored = new BotController({ config, stateDir: dir, transport, workers });
  try {
    await bot.start();
    await change(bot, { ...grant, id: "not-admin", userId: "ou_a", chatId: "chat_ou_a" }, "allow-user", false);
    assert.equal(bot.status.allowlisted, 1);
    await bot.receive(msg("denied", member));
    await bot.receive({ ...group, id: "denied-group" });
    await bot.drain();
    assert.deepEqual(calls, [], "unauthorized input does not invoke Pi");
    assert(!transport.sends.some((send) => send.chat === group.chatId || send.chat === `chat_${member}`));

    await change(bot, grant, "allow-user");
    assert.equal(bot.status.allowlisted, 2, "the admin is implicit");
    assert.deepEqual((await readConfigSnapshot(dir))?.config.allowlist, ["ou_a", member]);
    await Promise.all([bot.receive(msg("first", member)), bot.receive(msg("second", member)), bot.receive(group)]);
    await bot.drain();
    assert.deepEqual(calls.sort(), ["group:oc_room|group", "ou_member000|first", "ou_member000|second"]);
    await bot.stop();

    await restored.start();
    await restored.receive(msg("after-restart", member)); await restored.drain();
    assert.equal(calls.at(-1), "ou_member000|after-restart");
    await change(restored, { ...management("revoke", "撤销 @_user_2 的授权"), mentionedUsers: { "@_user_2": member } }, "deny-user");
    assert.deepEqual((await readConfigSnapshot(dir))?.config.allowlist, ["ou_a"]);
    await restored.receive(msg("revoked", member));
    await restored.receive({ ...group, id: "revoked-group" }); await restored.drain();
    assert.equal(calls.length, 4);
  } finally { await bot.stop(); await restored.stop(); await rm(dir, { recursive: true, force: true }); }
});

for (const stage of ["prepare", "open"]) for (const group of [false, true]) {
  test(`revoking ${group ? "group" : "personal"} access during ${stage} prevents handoff`, { timeout: 5000 }, async () => {
    const { dir, config } = await fixture("lark-revoke-", {
      allowlist: group ? [] : ["ou_a"], groups: group ? ["oc_room"] : [],
    });
    const entered = deferred(), release = deferred();
    const pause = async () => { entered.resolve(); await release.promise; };
    const transport = Object.assign(new FakeTransport(), {
      async prepareMessage(message: IncomingMessage) {
        if (stage === "prepare") await pause();
        // A quote's author must never replace the sender for authorization.
        return { ...message, userId: "ou_admin", quotedText: "quoted" };
      },
    });
    const calls: string[] = [];
    const bot = new BotController({ config, stateDir: dir, transport, workers: {
      async open() {
        calls.push("open");
        if (stage === "open") await pause();
        return { async run() { calls.push("run"); }, async close() {} };
      }, async close() {},
    } });
    try {
      await bot.start();
      await bot.receive({ ...msg("job"), parentMessageId: "quote",
        ...group && { chatType: "group", chatId: "oc_room", mentionedBot: true } });
      await entered.promise;
      await writePrivateJson(join(dir, "config.json"), { ...config, allowlist: [], groups: [] });
      release.resolve(); await bot.drain();
      assert.deepEqual(calls, stage === "prepare" ? [] : ["open"]);
      assert.deepEqual(transport.sends, []);
    } finally { release.resolve(); await bot.stop(); await rm(dir, { recursive: true, force: true }); }
  });
}

test("quoted files are prepared only after authorization and their cache paths reach the worker", async () => {
  const { dir, config } = await fixture("lark-prepared-file-");
  const prompts: string[] = []; const prepared: string[] = [];
  const transport = new FakeTransport();
  (transport as any).prepareMessage = async (message: IncomingMessage) => {
    prepared.push(message.id);
    return { ...message, attachments: [{ status: "ready", type: "file", path: "/private/cache/report.csv", name: "report.csv", size: 12, sourceMessageId: "om_file" }] };
  };
  const workers: WorkerFactory = { async open() { return { async run(text, emit) {
    prompts.push(text); emit({ type: "done", text: "ok" });
  }, async close() {} }; }, async close() {} };
  const bot = new BotController({ config, stateDir: dir, transport, workers });
  try {
    await bot.start();
    await bot.receive({ ...msg("denied", "ou_denied"), parentMessageId: "om_file" });
    await bot.receive({ ...msg("allowed", "ou_allowed"), parentMessageId: "om_file" });
    await bot.drain();
    assert.deepEqual(prepared, ["allowed"]);
    assert.match(prompts[0]!, /\/private\/cache\/report\.csv/);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("mention-only replies resolve quotes after authorization before rejecting empty text", async () => {
  const { dir, config } = await fixture("lark-empty-quote-");
  const transport = new FakeTransport();
  const prepared: string[] = [], prompts: string[] = [];
  (transport as BotTransport).prepareMessage = async (message) => {
    prepared.push(message.id);
    if (message.id === "quote") return { ...message, quotedText: "请解释这段代码" };
    if (message.id === "file") return { ...message, attachments: [{ status: "ready", type: "file",
      path: "/private/cache/report.csv", name: "report.csv", size: 12, sourceMessageId: "parent" }] };
    if (message.id === "unavailable") return { ...message, preparationWarning: "referenced_message_unavailable" };
    return message;
  };
  const bot = new BotController({ config, stateDir: dir, transport,
    workers: { async open() { return { async run(text) { prompts.push(text); }, async close() {} }; }, async close() {} } });
  try {
    await bot.start();
    for (const id of ["quote", "file", "empty", "unavailable", "no-parent", "denied"]) {
      await bot.receive({ ...msg(id, id === "denied" ? "ou_denied" : "ou_a"),
        text: "(empty)", unsupported: "empty_text", chatType: "group", mentionedBot: true,
        ...(id === "no-parent" ? {} : { parentMessageId: "parent" }) });
    }
    await bot.drain();
    assert.deepEqual(prepared, ["quote", "file", "empty", "unavailable"]);
    assert.equal(prompts.length, 2);
    assert.equal(prompts[0], "Quote:\n请解释这段代码");
    assert.match(prompts[1]!, /\/private\/cache\/report\.csv/);
    assert(prompts.every((text) => !text.includes("(empty)")));
    assert(transport.sends.some((send) => send.reply === "empty" && send.text.includes("after the @mention")));
    assert(transport.sends.some((send) => send.reply === "unavailable" && send.text.includes("Could not read the quoted message")));
    assert(transport.sends.some((send) => send.reply === "no-parent" && send.text.includes("after the @mention")));
    assert(!transport.sends.some((send) => send.reply === "denied"));
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("admin DM quotes and attachments stay distinct from the user's message", async () => {
  const { dir, config } = await fixture("lark-dm-context-");
  const prompts: string[] = [];
  const bot = new BotController({ config, stateDir: dir, transport: new FakeTransport(),
    workers: { async open() { return { async run(text) { prompts.push(text); }, async close() {} }; }, async close() {} } });
  try {
    await bot.start();
    const direct = { ...msg("plain", config.adminId!), chatType: "p2p" as const, text: "ask main" };
    await bot.receive(direct);
    await bot.receive({ ...direct, id: "quote", text: "ask again", quotedText: "secret" });
    await bot.receive({ ...direct, id: "attachment", attachments: [{ status: "ready", type: "file",
      path: "/cache/notes", name: "notes", size: 7, sourceMessageId: "attachment" }] });
    await bot.drain();
    assert.equal(prompts[0], "ask main");
    assert.equal(prompts[1], "ask again\n\nQuote:\nsecret");
    assert.match(prompts[2]!, /^ask main\n\nAttachments:.*notes/s);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("handoffs preserve per-chat order without blocking other chats during startup", async () => {
  const { dir, config } = await fixture("lark-controller-");
  const gate = deferred(); const began = deferred();
  const order: string[] = [];
  const workers: WorkerFactory = { async open() { return { async run(text, emit) {
    order.push(text); if (text === "one") { began.resolve(); await gate.promise; }
    emit({ type: "done", text });
  }, async close() {} }; }, async close() { gate.resolve(); } };
  const transport = new FakeTransport();
  const bot = new BotController({ config, stateDir: dir, transport, workers });
  try {
    await bot.start();
    await bot.receive(msg("one")); await began.promise;
    await bot.receive(msg("two")); await bot.receive(msg("other", "ou_b"));
    // Admission barrier via a standalone user job finishing, without a sleep.
    const otherDone = deferred();
    const original = transport.update.bind(transport);
    transport.update = async (...args) => { await original(...args); if (args[1] === "other") otherDone.resolve(); };
    await otherDone.promise;
    assert.deepEqual(order, ["one", "other"]);
    assert.equal(transport.sends.filter((x) => x.reply === "two").length, 0, "queued messages stay silent until execution");
    gate.resolve(); await bot.drain();
    assert.deepEqual(order, ["one", "other", "two"]);
    assert.equal(transport.sends.filter((x) => x.reply).length, 0, "assistant output belongs to the chat, not an input message");
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("group members share ordered handoffs, isolated from DMs and other groups", async () => {
  const { dir, config } = await fixture("lark-groups-");
  const gate = deferred(), began = deferred(), otherDone = deferred();
  const calls: string[] = [], senders: unknown[] = [];
  const workers: WorkerFactory = { async open(key) { return { async run(text, emit, _signal, sender?: Pick<IncomingMessage, "userId" | "chatType" | "chatId">) {
    calls.push(`${key}|${text}`);
    if (key === "group:oc_x") senders.push(sender);
    if (text === "first") { began.resolve(); await gate.promise; }
    if (text === "other") otherDone.resolve();
    emit({ type: "done", text });
  }, async close() {} }; }, async close() { gate.resolve(); } };
  const bot = new BotController({ config, stateDir: dir, transport: new FakeTransport(), workers });
  const group = (id: string, userId = "ou_a", chatId = "oc_x"): IncomingMessage => ({ id, text: id, userId, chatId, chatType: "group", mentionedBot: true });
  try {
    await bot.start(); await bot.receive(group("first")); await began.promise;
    await bot.receive(group("second", "ou_b"));
    await bot.receive(msg("dm")); await bot.receive(group("other", "ou_a", "oc_y"));
    await bot.receive({ ...group("ignored"), mentionedBot: false });
    await otherDone.promise;
    assert.deepEqual(calls, ["group:oc_x|first", "ou_a|dm", "group:oc_y|other"]);
    gate.resolve(); await bot.drain();
    assert.equal(calls.at(-1), "group:oc_x|second");
    assert.deepEqual(senders, [
      { userId: "ou_a", chatType: "group", chatId: "oc_x" },
      { userId: "ou_b", chatType: "group", chatId: "oc_x" },
    ]);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("per-user queue and input-size limits reject excess work without invoking the model", async () => {
  const { dir, config } = await fixture("lark-limits-");
  const started = deferred(); const rejected = deferred(); const gate = deferred();
  let count = 0; const transport = new FakeTransport();
  const send = transport.send.bind(transport);
  transport.send = async (...args) => {
    const id = await send(...args);
    if (args[1].includes("queue full")) rejected.resolve();
    return id;
  };
  const workers: WorkerFactory = { async open() { return { async run(_text, emit) {
    if (++count === 1) { started.resolve(); await gate.promise; }
    emit({ type: "done", text: "ok" });
  }, async close() {} }; }, async close() { gate.resolve(); } };
  const bot = new BotController({ config, stateDir: dir, transport, workers });
  try {
    await bot.start(); await bot.receive(msg("first")); await started.promise;
    for (let i = 0; i < 20; i++) await bot.receive(msg(`queued-${i}`));
    await rejected.promise; gate.resolve(); await bot.drain();
    assert.equal(count, 20);
    await bot.receive({ ...msg("long", "ou_b"), text: "中".repeat(22_000) }); await bot.drain();
    assert.equal(count, 20);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

for (const locale of ["en", "zh"] as const) {
  for (const outcome of ["reset failure", "reply failure", "success"]) {
    test(`/new during a busy turn: ${outcome} (${locale})`, { timeout: 5000 }, async t => {
      const { dir, config } = await fixture("lark-busy-reset-", { locale });
      const busy = deferred(), calls: string[] = [];
      const transport = new FakeTransport(), send = transport.send.bind(transport);
      let attempts = 0;
      transport.send = async (...args) => {
        if (++attempts === 1 && outcome === "reply failure") throw Error("private reply error");
        return send(...args);
      };
      const bot = new BotController({ config, stateDir: dir, transport, workers: {
        async open() { return {
          async isIdle() {
            if (calls.length !== 1) return true;
            await busy.promise;
            return false;
          },
          async run(text) { calls.push(text); },
          async close() {},
        }; },
        async reset() {
          calls.push("reset");
          if (outcome === "reset failure") throw Error("private reset error");
        },
        async close() {},
      } });
      try {
        await bot.start();
        await bot.receive(msg("running")); await bot.drain();
        for (const id of ["waiting", "withdrawn", "queued", "/new", "fresh"]) await bot.receive(msg(id));
        await t.waitFor(() => assert.equal(bot.status.queued, 5));
        bot.recall("withdrawn", "chat_ou_a");
        busy.resolve();
        await bot.drain();
        assert.deepEqual(calls, ["running", "reset", "fresh"]);
        assert.equal(attempts, outcome === "reply failure" ? 2 : 1);
        assert.deepEqual(transport.sends.map(s => [s.chat, s.reply]), [["chat_ou_a", "/new"]]);
        const { text } = transport.sends[0]!;
        assert.doesNotMatch(text, /private/);
        const copy = ui(locale);
        const result = outcome === "reset failure" ? copy.resetFailed("/new")
          : outcome === "reply failure" ? copy.resetReplyFailed : copy.newSession;
        assert.equal(text, result + copy.cancelledQueue(2));
        assert.match(text, /\b2\b/);
      } finally { busy.resolve(); await bot.stop(); await rm(dir, { recursive: true, force: true }); }
    });
  }
}

test("/stop bypasses a full FIFO, checks authorization, isolates chats and never retries the aborted turn", { timeout: 5000 }, async () => {
  const { dir, config } = await fixture("lark-interrupt-");
  const started = deferred(), otherStarted = deferred(), otherGate = deferred();
  const calls: string[] = [], errors: unknown[] = [];
  const transport = new FakeTransport();
  const workers: WorkerFactory = { async open(key) { return { async run(text, emit, signal) {
    calls.push(`${key}|${text}`);
    if (text === "first") {
      started.resolve();
      await new Promise<void>((resolve) => signal!.addEventListener("abort", () => resolve(), { once: true }));
      emit({ type: "done", text: "aborted", error: true });
    } else {
      if (text === "other") { otherStarted.resolve(); await otherGate.promise; assert.equal(signal!.aborted, false); }
      emit({ type: "done", text: "ok" });
    }
  }, async close() {} }; }, async close() { otherGate.resolve(); } };
  const bot = new BotController({ config, stateDir: dir, transport, workers, onError: (e) => errors.push(e) });
  const group = (id: string, text: string, userId = "ou_a"): IncomingMessage => ({ id, text, userId, chatId: "oc_room", chatType: "group", mentionedBot: true });
  try {
    await bot.start(); await bot.receive(group("first", "first")); await started.promise;
    await bot.receive(msg("other", "ou_other")); await otherStarted.promise;
    for (let i = 0; i < 19; i++) await bot.receive(group(`queued-${i}`, `queued-${i}`));
    const barrier = deferred(), stopped = deferred();
    const send = transport.send.bind(transport);
    transport.send = async (...args) => {
      const id = await send(...args);
      if (args[2] === "barrier") barrier.resolve();
      if (args[2] === "stop") stopped.resolve();
      return id;
    };
    await bot.receive(group("denied-stop", "/stop", "ou_denied"));
    // A subsequent idle DM interrupt completes only after the silent denial.
    await bot.receive({ ...msg("barrier", "ou_x"), text: "/stop" }); await barrier.promise;
    assert(!transport.sends.some((s) => s.reply === "denied-stop"));
    assert.equal(calls.length, 2);
    await bot.receive(group("stop", "/stop", "ou_b")); await stopped.promise;
    assert.deepEqual(transport.sends.filter(s => s.reply === "stop").map(s => s.text), ["Stop requested."]);
    otherGate.resolve(); await bot.drain();
    assert.equal(calls.length, 21, "only the active group turn stops; queued messages still run");
    assert.equal(calls.filter((s) => s.endsWith("|first")).length, 1);
    assert.equal(bot.status.queued, 0, "handoff accounting is released");
    assert.equal((await bot.handleWorkerRequest("group:oc_room", { action: "reply", text: "late" })).ok, false);
    await bot.receive({ ...msg("idle-stop"), text: "/stop" }); await bot.drain();
    assert(transport.sends.some((s) => s.reply === "idle-stop" && s.text === "No active session."));
    assert.deepEqual(errors, []);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("/stop during worker startup prevents the prompt from running", { timeout: 3000 }, async () => {
  const { dir, config } = await fixture("lark-interrupt-start-");
  const opening = deferred(), ready = deferred(), stopped = deferred();
  let runs = 0;
  const transport = new FakeTransport(), send = transport.send.bind(transport);
  transport.send = async (...args) => { const id = await send(...args); if (args[2] === "stop") stopped.resolve(); return id; };
  const workers: WorkerFactory = { async open() {
    opening.resolve(); await ready.promise;
    return { async run() { runs++; }, async close() {} };
  }, async close() { ready.resolve(); } };
  const bot = new BotController({ config, stateDir: dir, transport, workers });
  try {
    await bot.start(); await bot.receive(msg("first")); await opening.promise;
    assert.equal(transport.sends.length, 0, "worker preparation stays silent");
    await bot.receive({ ...msg("stop"), text: "/stop" }); await stopped.promise;
    ready.resolve(); await bot.drain();
    assert.equal(runs, 0);
    assert.deepEqual(transport.sends.map((s) => s.reply), ["stop"], "only the stop command needs a reply");
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("worker startup failures still get a reply without a preparation bubble", async () => {
  const { dir, config } = await fixture("lark-start-failure-");
  const transport = new FakeTransport();
  const workers: WorkerFactory = { async open() { throw new Error("startup failed"); }, async close() {} };
  const bot = new BotController({ config, stateDir: dir, transport, workers });
  try {
    await bot.start(); await bot.receive(msg("first")); await bot.drain();
    assert.equal(transport.sends.length, 1);
    assert.equal(transport.sends[0]!.reply, "first");
    assert.match(transport.sends[0]!.text, /failed/);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("terminal disconnect reports queued work in its own chat without replaying uncertain handoffs", { timeout: 5000 }, async () => {
  const { dir, config } = await fixture("lark-disconnect-queue-");
  const entered = deferred(), queued = deferred(), closed = deferred();
  const calls: string[] = [];
  let disconnect!: () => void;
  const transport = Object.assign(new FakeTransport(), {
    async start(_receive: unknown, lost?: () => void) { disconnect = lost!; },
  });
  const make = () => new BotController({ config, stateDir: dir, transport,
    onStatus() { if (bot.status.queued === 3) queued.resolve(); },
    workers: {
      async open() { return { async run(text) {
        calls.push(text);
        if (text === "uncertain") { entered.resolve(); await closed.promise; throw Error("lost ack"); }
      }, async close() {} }; },
      async reset() { calls.push("reset"); },
      async close() { closed.resolve(); },
    },
  });
  let bot = make();
  const messages = [msg("uncertain"), msg("waiting"), { ...msg("new"), text: "/new" }];
  try {
    await bot.start();
    await bot.receive(messages[0]!); await entered.promise;
    await bot.receive(msg("denied", "ou_guest"));
    await bot.receive(messages[1]!); await bot.receive(messages[2]!); await queued.promise;
    disconnect();
    await bot.stop();
    assert.deepEqual(transport.sends.map(s => [s.chat, s.reply]), [["chat_ou_a", "waiting"], ["chat_ou_a", "new"]]);
    assert(transport.sends.every(s => /did not run/.test(s.text)));
    bot = make(); await bot.start();
    for (const message of messages) await bot.receive(message);
    await bot.receive(msg("fresh")); await bot.drain();
    assert.deepEqual(calls, ["uncertain", "fresh"]);
    assert.equal(transport.sends.length, 2);
  } finally { closed.resolve(); await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("stop closes workers, skips queued work and is idempotent", async () => {
  const { dir, config } = await fixture("lark-controller-");
  const gate = deferred(); const began = deferred(); let closes = 0; let runs = 0;
  const workers: WorkerFactory = { async open() { return { async run(_text, emit) {
    runs++; began.resolve(); await gate.promise; emit({ type: "done", text: "stopped" });
  }, async close() {} }; }, async close() { closes++; gate.resolve(); } };
  const transport = new FakeTransport();
  const bot = new BotController({ config, stateDir: dir, transport, workers });
  try {
    await bot.start(); await bot.receive(msg("one")); await began.promise;
    await bot.receive(msg("two"));
    await Promise.all([bot.stop(), bot.stop()]);
    await bot.receive(msg("three"));
    assert.equal(closes, 1); assert.equal(runs, 1); assert.equal(bot.status.active, false);
    assert(!transport.sends.some((x) => x.text === "stopped"));
    assert.equal(bot.status.queued, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("stop during pane startup stays silent without running a prompt", async () => {
  const { dir, config } = await fixture("lark-open-stop-");
  const opened = deferred(); const gate = deferred(); let runs = 0;
  const transport = new FakeTransport();
  const workers: WorkerFactory = { async open() {
    opened.resolve(); await gate.promise;
    return { async run() { runs++; }, async close() {} };
  }, async close() { gate.resolve(); } };
  const bot = new BotController({ config, stateDir: dir, transport, workers });
  try {
    await bot.start(); await bot.receive(msg("one")); await opened.promise;
    await bot.stop();
    assert.equal(runs, 0);
    assert.equal(transport.sends.length, 0);
    assert.equal(transport.updates.length, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("stop during completion update prevents subsequent final answer sends", async () => {
  const { dir, config } = await fixture("lark-final-stop-");
  const began = deferred(); const gate = deferred();
  const transport = new FakeTransport();
  transport.update = async (_id, text) => {
    if (text === "should-not-send") { began.resolve(); await gate.promise; }
    transport.updates.push(text);
  };
  const workers: WorkerFactory = { async open() { return { async run(_text, emit) {
    emit({ type: "done", text: "should-not-send" });
  }, async close() {} }; }, async close() {} };
  const bot = new BotController({ config, stateDir: dir, transport, workers });
  try {
    await bot.start(); await bot.receive(msg("one")); await began.promise;
    const stopping = bot.stop(); gate.resolve(); await stopping;
    assert(!transport.sends.some((x) => x.text === "should-not-send"));
    assert(transport.updates.includes("should-not-send"));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("worker failures are reported, next message still runs", async () => {
  const { dir, config } = await fixture("lark-controller-");
  const transport = new FakeTransport(); let errors = 0;
  const workers: WorkerFactory = { async open() { return { async run(text, emit) {
    if (text === "bad") throw new Error("do not expose secret");
    emit({ type: "done", text: "success" });
  }, async close() {} }; }, async close() {} };
  const bot = new BotController({ config, stateDir: dir, transport, workers, onError: () => { errors++; } });
  try {
    await bot.start(); await bot.receive(msg("bad")); await bot.receive(msg("good")); await bot.drain();
    assert(errors > 0); assert(transport.updates.includes("success"));
    assert(!transport.sends.some((x) => x.text.includes("secret")));
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("stream updates coalesce and final cannot be overwritten by an earlier in-flight edit", async () => {
  const transport = new FakeTransport(); const started = deferred(); const gate = deferred();
  transport.update = async (_id, text) => { if (text === "first") { started.resolve(); await gate.promise; } transport.updates.push(text); };
  const progress = new ProgressMessage(await transport.startStream("chat", ""), 1);
  progress.set("first"); await started.promise;
  for (let i = 0; i < 1000; i++) progress.set(`chunk ${i}`);
  const finished = progress.finish("final"); gate.resolve(); await finished;
  assert.deepEqual(transport.updates, ["first", "final"]);
  progress.set("late"); assert.equal(transport.updates.at(-1), "final");
});

test("close the stream exactly once after success, failure or cancellation", async () => {
  for (const mode of ["success", "failure", "cancel"]) {
    const events: string[] = [];
    const progress = new ProgressMessage({
      async update(text) { events.push(text); if (mode === "failure") throw new Error("failed"); },
      async close() { events.push("closed"); },
    });
    const result = progress.finish(mode === "cancel" ? undefined : "answer");
    if (mode === "failure") await assert.rejects(result); else await result;
    await progress.finish("late");
    assert.deepEqual(events, mode === "cancel" ? ["closed"] : ["answer", "closed"]);
  }
});

test("final card update observes the progress edit interval", async () => {
  const transport = new FakeTransport(), started = deferred();
  const times: number[] = [];
  transport.update = async () => { times.push(Date.now()); started.resolve(); };
  const progress = new ProgressMessage(await transport.startStream("chat", ""), 50);
  progress.set("progress"); await started.promise;
  await progress.finish("final");
  assert.equal(times.length, 2);
  assert.ok(times[1]! - times[0]! >= 49);
});

test("rate-limited progress yields to final after cooldown; no stale snapshot is sent", async () => {
  const { CardUpdateRateLimit } = await import("../../../../packages/pi-lark/src/types.ts");
  const transport = new FakeTransport(), started = deferred();
  const times: number[] = [], errors: unknown[] = [];
  transport.update = async (_id, text) => {
    times.push(Date.now()); transport.updates.push(text);
    if (times.length === 1) { started.resolve(); throw new CardUpdateRateLimit(); }
  };
  const progress = new ProgressMessage(await transport.startStream("chat", ""), 1, error => errors.push(error));
  progress.set("first"); await started.promise;
  progress.set("stale"); await progress.finish("final");
  assert.deepEqual(transport.updates, ["first", "final"]);
  assert.ok(times[1]! - times[0]! >= 1999);
  assert.deepEqual(errors, []);
});

test("stop during asynchronous startup cannot resurrect a listener", async () => {
  const { dir, config } = await fixture("lark-start-stop-");
  const transport = new FakeTransport(); let starts = 0;
  transport.start = async () => { starts++; };
  const bot = new BotController({ config, stateDir: dir, transport,
    workers: { async open() { throw new Error("unexpected"); }, async close() {} } });
  try {
    const starting = bot.start();
    const rejected = assert.rejects(starting, /stopped during startup/);
    await bot.stop(); await rejected;
    assert.equal(starts, 0); assert.equal(bot.status.active, false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("late transport handshake after stop is closed again and cannot report startup success", async () => {
  const { dir, config } = await fixture("lark-handshake-stop-");
  const began = deferred(); const gate = deferred(); let live = false;
  const transport = new FakeTransport();
  transport.start = async () => { began.resolve(); await gate.promise; live = true; };
  transport.stop = async () => { live = false; };
  const bot = new BotController({ config, stateDir: dir, transport,
    workers: { async open() { throw new Error("unexpected"); }, async close() {} } });
  try {
    const starting = bot.start();
    const rejected = assert.rejects(starting, /stopped while connecting/);
    await began.promise; await bot.stop(); gate.resolve(); await rejected;
    assert.equal(live, false); assert.equal(bot.status.active, false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("UTF8 chunking is lossless, including supplementary Unicode", () => {
  assert.deepEqual(splitText(""), []);
  const text = "你好🙂\n".repeat(10_000);
  const chunks = splitText(text);
  assert.equal(chunks.join(""), text);
  assert(chunks.every((x) => Buffer.byteLength(x) <= 12_000));
});

test("chunks end at paragraph breaks, not inside a word", () => {
  const paragraph = "隔夜仓位的风险需要单独说明。".repeat(40);
  const text = Array.from({ length: 12 }, () => paragraph).join("\n\n");
  const chunks = splitText(text);
  assert.equal(chunks.join(""), text);
  assert(chunks.length > 1);
  assert(chunks.every((x) => Buffer.byteLength(x) <= 12_000));
  assert(chunks.slice(0, -1).every((x) => x.endsWith("\n\n")));
  assert(chunks.slice(1).every((x) => x.startsWith("隔夜")));
});

test("chunks fall back to a hard cut when no break exists", () => {
  const text = "字".repeat(9_000);
  const chunks = splitText(text);
  assert.equal(chunks.join(""), text);
  assert(chunks.every((x) => Buffer.byteLength(x) <= 12_000));
});

test("unknown senders are silent; untrusted or ambiguous requests cannot grant access", async () => {
  const { dir, config } = await fixture("lark-denied-", { allowlist: [] });
  const transport = new FakeTransport(), opened: string[] = [];
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open(key) { opened.push(key); return { async run() {}, async close() {} }; }, async close() {},
  } });
  try {
    await bot.start();
    for (let i = 0; i < 25; i++) await bot.receive(msg(`m${i}`, `ou_user${i}`));
    await bot.receive(msg("again", "ou_user24"));
    await bot.receive(management("self", "授权 ou_member000 使用你", "ou_member000"));
    await bot.receive({ ...msg("too-long", "ou_member000"), text: "x".repeat(65_000) });
    await bot.drain();
    assert.deepEqual(opened, []);
    assert.deepEqual(transport.sends, []);

    const grant = "授权 @user 使用你";
    await bot.receive({ ...msg("untrusted", "ou_admin"), text: grant, mentionedUsers: { "@_user_2": "ou_member000" } });
    await bot.receive(management("missing", grant));
    await bot.receive({ ...management("invalid-mention-list", grant), mentionedUsers: { "@_user_2": "ou_member000", "@_user_3": "ou_member000" } });
    await bot.receive({ ...management("ignored", grant), mentionedUsers: { "@_user_2": "ou_member000" },
      chatType: "group", chatId: "oc_room", mentionedBot: false });
    await bot.drain();
    assert.equal(bot.status.allowlisted, 0);
    assert.deepEqual((await readConfigSnapshot(dir))?.config.allowlist, []);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("a whole-group grant is confined to that group, requires a mention and confers no admin rights", async () => {
  const { dir, config } = await fixture("lark-group-access-", { allowlist: [] });
  const { transport, workers, calls, change } = settingsHarness();
  const bot = new BotController({ config, stateDir: dir, transport, workers });
  const room = { chatType: "group" as const, chatId: "oc_room", mentionedBot: true };
  const member = "ou_member000";
  try {
    await bot.start();
    const grant = "允许本群使用你";
    await bot.receive({ ...management("punctuated", grant + "。"), ...room }); await bot.drain();
    assert.deepEqual(calls.splice(0), ["group:oc_room|" + grant + "。"]);
    assert.deepEqual((await readConfigSnapshot(dir))?.config.groups, []);
    await change(bot, { ...management("grant", grant), ...room }, "allow-group");
    assert.deepEqual((await readConfigSnapshot(dir))?.config.groups, ["oc_room"]);
    await bot.receive({ ...msg("shared", member), ...room });
    await bot.receive({ ...msg("unmentioned", member), ...room, mentionedBot: false });
    await bot.receive({ ...msg("other", member), ...room, chatId: "oc_elsewhere" });
    await bot.receive(msg("private", member)); await bot.drain();
    assert.deepEqual(calls, ["group:oc_room|shared"]);
    await change(bot, { ...management("escalate", "授权 @user 使用你", member), ...room,
      mentionedUsers: { "@_user_2": "ou_member001" } }, "allow-user", false);
    assert.deepEqual((await readConfigSnapshot(dir))?.config.allowlist, []);
    await change(bot, { ...management("revoke", "撤销本群授权"), ...room }, "deny-group");
    assert.deepEqual((await readConfigSnapshot(dir))?.config.groups, []);
    await bot.receive({ ...msg("revoked", member), ...room }); await bot.drain();
    assert(!calls.includes("group:oc_room|revoked"));
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("file delivery is routed to the originating chat and reports failures without retry", async () => {
  const { dir, config } = await fixture("lark-send-file-controller-");
  const transport = new FakeTransport();
  const files: Array<{ chat: string; path: string; name?: string }> = [];
  transport.sendFile = async (chat: string, path: string, name?: string) => { files.push({ chat, path, name }); return "file-message"; };
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open() { return { async run() {}, async close() {} }; }, async close() {},
  } });
  try {
    await bot.start();
    await bot.receive({ ...msg("input", "ou_a"), chatId: "oc_user" }); await bot.drain();
    const sent = await bot.handleWorkerRequest("ou_a", { action: "reply", path: "/tmp/result.xlsx", name: "result.xlsx" });
    assert.deepEqual(files, [{ chat: "oc_user", path: "/tmp/result.xlsx", name: "result.xlsx" }]);
    assert.equal(sent.ok, true);
    transport.sendFile = async () => { throw new Error("upload failed"); };
    const failed = await bot.handleWorkerRequest("ou_a", { action: "reply", path: "/tmp/result.xlsx" });
    assert.equal(failed.ok, false);
    assert.equal(files.length, 1, "failed sends are not retried");
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("reply uses only the authorized bound chat, with independent file/text outcomes and no fallback", async () => {
  const { dir, config } = await fixture("lark-reply-", { pushTarget: teamTarget });
  const transport = new FakeTransport(), files: string[] = [];
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open() { return { async run() {}, async close() {} }; }, async close() {}, async reset() {},
  } });
  const ask = async (text: string) => { await bot.receive(msg(text)); await bot.drain(); };
  const reply = (text = "result") => bot.handleWorkerRequest("ou_a", { action: "reply", text });
  const both = () => bot.handleWorkerRequest("ou_a", { action: "reply", path: "report", text: "delivered" });
  try {
    await bot.start();
    assert.equal((await reply()).ok, false);
    await ask("first");
    assert.deepEqual(await reply(), { ok: true, text: "Sent" });
    assert.deepEqual(transport.sends.map(s => [s.chat, s.text]), [["chat_ou_a", "result"]]);
    assert.equal((await reply("x".repeat(12001))).ok, false);
    transport.sendFile = async chat => { files.push(chat); return "file"; };
    assert.equal((await both()).ok, true);
    const send = transport.send;
    transport.send = async () => { throw new Error("ambiguous"); };
    assert.match((await both()).text, /File sent.*Text: Delivery unknown.*Check chat/);
    transport.send = send;
    assert.deepEqual(files, ["chat_ou_a", "chat_ou_a"]);
    transport.sendFile = async () => { throw new Error("upload failed"); };
    assert.match((await both()).text, /Text not sent/);
    assert.equal(transport.sends.length, 2);
    for (const cmd of ["/stop", "/new"]) {
      await ask(cmd);
      assert.equal((await reply()).ok, false);
      await ask("after " + cmd);
      assert.equal((await reply()).ok, true);
    }
    const file = join(dir, "config.json");
    await writePrivateJson(file, { ...config, allowlist: [] });
    assert.equal((await reply()).ok, false);
    await writePrivateJson(file, config);
    assert.equal((await reply()).ok, false, "regrant alone is not a fresh input");
    assert(transport.sends.every(s => s.chat === "chat_ou_a"));
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

for (const wholeGroup of [false, true]) {
  test(`a second group speaker does not interrupt an upload or suppress another member's reply (group grant: ${wholeGroup})`, async () => {
    const { dir, config } = await fixture("lark-two-speakers-", { groups: wholeGroup ? ["oc_room"] : [] });
    const transport = new FakeTransport();
    const uploading = deferred(), proceed = deferred();
    let delivered = false;
    transport.sendFile = async (chat: string, _path: string, _name?: string, check?: () => Promise<void>) => {
      assert.equal(chat, "oc_room");
      uploading.resolve(); await proceed.promise; await check!();
      delivered = true; return "file";
    };
    let output!: (event: import("../../../../packages/pi-lark/src/types.ts").WorkerEvent) => void;
    const worker = { async run(_text: string, emit: typeof output) { output = emit; }, async close() {} };
    const bot = new BotController({ config, stateDir: dir, transport, workers: {
      async open() { return worker; }, async close() {},
    } });
    async function ask(userId: string) {
      await bot.receive({ ...msg("ask-" + userId, userId), chatId: "oc_room", chatType: "group", mentionedBot: true });
      await bot.drain();
    }
    try {
      await bot.start(); await ask("ou_a");
      const pending = bot.handleWorkerRequest("group:oc_room", { action: "reply", senderId: "ou_a", path: "report" });
      await uploading.promise;
      await ask("ou_b");
      if (!wholeGroup) {
        await writePrivateJson(join(dir, "config.json"), { ...config, allowlist: ["ou_a"] });
        const denied = await bot.handleWorkerRequest("group:oc_room", { action: "reply", senderId: "ou_b", path: "other" });
        assert.equal(denied.ok, false);
        assert.equal((await bot.handleWorkerRequest("group:oc_room", { action: "reply", text: "stale" })).ok, false);
      }
      proceed.resolve();
      assert.equal((await pending).ok, true);
      assert.equal(delivered, true);
      output({ type: "done", text: "answer for A" }); await bot.drain();
      assert.deepEqual(transport.updates, ["answer for A"]);
    } finally { proceed.resolve(); await bot.stop(); await rm(dir, { recursive: true, force: true }); }
  });
}

test("group replies recheck access after upload; revocation blocks the file and caption", async () => {
  const { dir, config } = await fixture("lark-group-reply-", { groups: ["oc_room"] });
  const transport = new FakeTransport();
  let delivered = false;
  transport.sendFile = async (chat: string, _path: string, _name?: string, check?: () => Promise<void>) => {
    assert.equal(chat, "oc_room");
    await writePrivateJson(join(dir, "config.json"), { ...config, groups: [] });
    await check!();
    delivered = true; return "file";
  };
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open() { return { async run() {}, async close() {} }; }, async close() {},
  } });
  try {
    await bot.start();
    await bot.receive({ ...msg("ask", "ou_member"), chatId: "oc_room", chatType: "group", mentionedBot: true }); await bot.drain();
    assert.equal((await bot.handleWorkerRequest("group:oc_room", { action: "reply", text: "ok" })).ok, true);
    const result = await bot.handleWorkerRequest("group:oc_room", { action: "reply", path: "p", text: "caption" });
    assert.equal(result.ok, false);
    assert.equal(delivered, false);
    assert.deepEqual(transport.sends.map(s => [s.chat, s.text]), [["oc_room", "ok"]]);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("only the admin can set, replace and clear the persisted push target in chat", async () => {
  const { dir, config } = await fixture("lark-push-");
  const { transport, workers, change } = settingsHarness();
  const notices: string[] = [];
  const bot = new BotController({ config, stateDir: dir, transport, workers, onNotice: (text) => notices.push(text) });
  const restored = new BotController({ config, stateDir: dir, transport, workers });
  const set = "version_control 项目 on_hold_long 和 oc_example 通知 (@scope/pkg) 以后推送到这里", clear = "清除推送目标";
  try {
    await bot.start();
    assert.equal((await bot.push("nothing yet")).ok, false, "no target means no pushing");
    await change(bot, management("not-admin", set, "ou_a"), "set-here", false);
    assert.equal(bot.status.pushTarget, undefined);
    await change(bot, management("dm", set), "set-here");
    assert.deepEqual(bot.status.pushTarget, { chatId: "chat_ou_admin", chatType: "p2p" });
    await change(bot, { ...management("group", set), chatId: "oc_team", chatType: "group", mentionedBot: true }, "set-here");
    assert.equal(notices.length, 2);
    assert(notices.every((text) => text.includes("push target")));
    const target = (await readConfigSnapshot(dir))?.config.pushTarget;
    assert.equal(target?.chatId, "oc_team");
    assert.equal(target?.setBy, "ou_admin");
    assert.deepEqual(bot.status.pushTarget, { chatId: "oc_team", chatType: "group" });
    await change(bot, management("unauthorized-clear", clear, "ou_a"), "clear-target", false);

    transport.sends.length = 0;
    assert.equal((await bot.push("build finished")).ok, true);
    assert.deepEqual(transport.sends, [{ chat: "oc_team", text: "build finished", reply: undefined }],
      "a push is a plain message, never a reply");
    assert.equal((await bot.push("   ")).ok, false);
    await bot.stop();

    await restored.start();
    assert.deepEqual(restored.status.pushTarget, { chatId: "oc_team", chatType: "group" });
    await change(restored, management("clear", clear), "clear-target");
    assert.equal(restored.status.pushTarget, undefined);
    assert.equal((await readConfigSnapshot(dir))?.config.pushTarget, null);
    assert.equal((await restored.push("after clear")).ok, false);
  } finally { await bot.stop(); await restored.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("a concurrent replacement survives a stale push change waiting for the config lock", async t => {
  const { dir, config } = await fixture("lark-target-race-", { pushTarget: teamTarget });
  const { transport, workers } = settingsHarness();
  const bot = new BotController({ config, stateDir: dir, transport, workers });
  const mkdir = fs.mkdir;
  const replacement = { ...teamTarget, chatId: "oc_replacement" };
  let replaced = false;
  const mock = t.mock.method(fs, "mkdir", async (...args: Parameters<typeof mkdir>) => {
    if (!replaced && args[0] === join(dir, ".config.lock")) {
      replaced = true;
      await writePrivateJson(join(dir, "config.json"), { ...config, pushTarget: replacement });
    }
    return mkdir(...args);
  });
  syncBuiltinESMExports();
  try {
    await bot.start();
    const source = management("clear", "Clear the project target.");
    await bot.receive(source); await bot.drain();
    const result = await bot.handleWorkerRequest(source.userId, { action: "manage", operation: "clear-target",
      senderId: source.userId, chatId: source.chatId, management: source });
    assert.equal(replaced, true);
    assert.equal(result.ok, false);
    assert.match(result.text, /changed concurrently/);
    assert.deepEqual((await readConfigSnapshot(dir))?.config.pushTarget, replacement);
    assert.equal((await bot.push("after race")).ok, true);
    assert.equal(transport.sends.at(-1)?.chat, replacement.chatId);
  } finally {
    mock.mock.restore(); syncBuiltinESMExports();
    await bot.stop(); await rm(dir, { recursive: true, force: true });
  }
});

test("newer management decisions win across chats, including no-op revocations and overlapping batches", async () => {
  const { dir, config } = await fixture("management-order-", { allowlist: [] });
  const { transport, workers } = settingsHarness();
  const bot = new BotController({ config, stateDir: dir, transport, workers });
  const users = { "@_user_2": "ou_member2", "@_user_3": "ou_member3", "@_user_4": "ou_member4" };
  const first = { ...management("group", "change @_user_2 @_user_3 @_user_4"), chatId: "oc_team",
    chatType: "group" as const, mentionedBot: true, mentionedUsers: users };
  const second = { ...management("dm", "change @_user_2 @_user_3 @_user_4"), mentionedUsers: users };
  const propose = (source: IncomingMessage, operation: string, ...targets: string[]) =>
    bot.handleWorkerRequest(source.chatType === "group" ? "group:" + source.chatId : source.userId,
      { action: "manage", operation, senderId: source.userId, chatId: source.chatId, management: source,
        targets: targets.length ? targets : undefined });
  try {
    await bot.start();
    await bot.receive(first); await bot.receive(second); await bot.drain();
    assert.ok((await propose(second, "deny-user", "@_user_2")).ok);
    assert.ok((await propose(second, "clear-target")).ok);
    assert.equal((await propose(first, "set-here")).ok, false);
    assert.equal((await propose(first, "allow-user", "@_user_3", "@_user_2")).ok, false);
    assert.ok((await propose(first, "allow-user", "@_user_4")).ok);
    assert.ok((await propose(second, "allow-user", "@_user_2", "@_user_3")).ok);
    assert.ok((await propose(second, "deny-user", "@_user_3")).ok);
    assert.equal((await propose(second, "allow-user", "@_user_3")).ok, false);
    const saved = (await readConfigSnapshot(dir))!.config;
    assert.deepEqual(saved.allowlist, ["ou_member2", "ou_member4"]);
    assert.equal(saved.pushTarget, null);

    await bot.receive({ ...msg("stop", "ou_admin"), text: "/stop" });
    await bot.drain();
    await bot.receive(management("resume", "current target?")); await bot.drain();
    assert.equal((await propose(second, "set-here")).ok, false);
    assert.equal((await propose(second, "target-status")).ok, false);
    // A demoted admin can remain a regular bot user. Rebinding must not
    // reactivate the old delivery, even in a still-authorized conversation.
    await updateConfig(dir, c => { c.adminId = "ou_member2"; c.allowlist.push("ou_admin"); });
    assert.equal((await propose(first, "allow-group")).ok, false);
    await updateConfig(dir, c => { c.adminId = "ou_admin"; });
    await bot.receive(management("again", "help")); await bot.drain();
    assert.equal((await propose(first, "allow-group")).ok, false);
    assert.deepEqual((await readConfigSnapshot(dir))!.config.groups ?? [], []);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("a persisted push target never carries over to another app", async () => {
  const { dir, config } = await fixture("lark-push-other-", { appId: "cli_other", pushTarget: teamTarget });
  const bot = new BotController({ config, stateDir: dir, transport: new FakeTransport(), workers: {
    async open() { throw new Error("unused"); }, async close() {},
  } });
  try {
    await bot.start();
    assert.equal(bot.status.pushTarget, undefined);
    assert.equal((await bot.push("wrong app")).ok, false);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("push reads the current target before sending and never reroutes a partial push", async () => {
  const { dir, config } = await fixture("lark-push-current-", { pushTarget: teamTarget });
  const transport = new FakeTransport(), file = join(dir, "config.json");
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open() { throw new Error("unused"); }, async close() {},
  } });
  try {
    await bot.start();
    await writePrivateJson(file, { ...config, pushTarget: null });
    assert.equal((await bot.push("cleared")).ok, false);
    assert.equal(transport.sends.length, 0);
    const target = { ...teamTarget, chatId: "oc_next" };
    await writePrivateJson(file, { ...config, pushTarget: target });
    const send = transport.send.bind(transport);
    transport.send = async (...args) => {
      const id = await send(...args);
      await writePrivateJson(file, config);
      return id;
    };
    assert.equal((await bot.push("x".repeat(15_000))).ok, false);
    assert.deepEqual(transport.sends.map(s => s.chat), ["oc_next"]);
    await writePrivateJson(file, { ...config, adminId: undefined });
    assert.equal((await bot.push("disabled")).ok, false);
    assert.equal(transport.sends.length, 1);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("pushes are rate limited and truncated, and stop with the listener", async () => {
  const { dir, config } = await fixture("lark-push-limit-", { pushTarget: teamTarget });
  try {
    const transport = new FakeTransport();
    const workers: WorkerFactory = { async open() { return { async run() {}, async close() {} }; }, async close() {} };
    const bot = new BotController({ config, stateDir: dir, transport, workers });
    await bot.start();

    const long = "x".repeat(200_000);
    transport.sends.length = 0;
    assert.equal((await bot.push(long)).ok, true);
    assert.equal(transport.sends.length, 4, "an oversized push is capped at four cards");
    assert(transport.sends.at(-1)!.text.endsWith("(Message truncated)"));

    for (let i = 0; i < 15; i++) assert.equal((await bot.push(`n${i}`)).ok, true);
    assert.equal(transport.sends.length, 19);
    const wholePush = await bot.push(long);
    assert.equal(wholePush.ok, false, "a multi-card push is rejected rather than half sent");
    assert.equal(transport.sends.length, 19, "nothing was sent for the rejected push");
    assert.equal((await bot.push("last one")).ok, true, "a single card still fits the remaining budget");
    const blocked = await bot.push("one too many");
    assert.equal(blocked.ok, false);
    assert(blocked.text.includes("rate limit"));

    await bot.stop();
    assert.equal((await bot.push("after stop")).ok, false);
    assert.equal((await bot.handleWorkerRequest("ou_a", { action: "push", text: "after stop" })).ok, false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("push splits before the fifth Markdown table and ignores examples in code fences", async () => {
  const { dir, config } = await fixture("lark-push-tables-", { pushTarget: teamTarget });
  const transport = new FakeTransport();
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open() { throw new Error("unused"); }, async close() {},
  } });
  try {
    await bot.start();
    const table = "|a|b|\n|---|:---:|\n|1|2|\n\n";
    const first = "```md\n" + table + "```\n\n" + table.repeat(4);
    const last = "a | b\n--- | ---\n3 | 4";
    assert.equal((await bot.push(first + last)).ok, true);
    assert.deepEqual(transport.sends.map(s => s.text), [first, last]);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("a message addressed to the bot is always answered, even when it cannot be run", async () => {
  const { dir, config } = await fixture("lark-unsupported-");
  try {
    const transport = new FakeTransport();
    let opened = 0;
    const workers: WorkerFactory = {
      async open() { opened++; return { async run() {}, async close() {} }; }, async close() {},
    };
    const bot = new BotController({ config, stateDir: dir, transport, workers });
    await bot.start();

    await bot.receive({ ...msg("m1"), text: "(image)", unsupported: "message_type" });
    await bot.receive({ ...msg("m2"), text: "(unparsable)", unsupported: "content" });
    await bot.receive({ id: "m3", userId: "ou_a", chatId: "oc_team", text: "(empty)",
      unsupported: "empty_text", chatType: "group", mentionedBot: true });
    await bot.drain();

    assert.equal(opened, 0, "an unusable message never starts a session");
    const replies = transport.sends.map((send) => send.text);
    assert.equal(replies.length, 3, "every addressed message got exactly one answer");
    assert(replies[0]!.includes("Unsupported") && replies[0]!.includes("(image)"));
    assert(replies[1]!.includes("Could not parse"));
    assert(replies[2]!.includes("after the @mention"));
    assert(transport.sends.every((send) => send.reply), "each answer quotes the message it refers to");
    await bot.stop();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("long final replies are delivered losslessly in bounded cards", async () => {
  const { dir, config } = await fixture("lark-long-output-");
  const transport = new FakeTransport(), answer = "你好🙂\n".repeat(5000);
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open() { return { async run(_text, emit) { emit({ type: "done", text: answer }); }, async close() {} }; }, async close() {},
  } });
  try {
    await bot.start(); await bot.receive(msg("question")); await bot.drain();
    const parts = [...transport.updates, ...transport.sends.slice(1).map((send) => send.text)];
    assert.equal(parts.join(""), answer);
    assert(parts.length > 1 && parts.every((part) => Buffer.byteLength(part) <= 12_000));
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("close failure does not discard continuation cards or send false failures", async () => {
  const { dir, config } = await fixture("lark-close-failure-");
  const transport = new FakeTransport(), answer = "x".repeat(30_000);
  transport.startStream = async () => ({
    async update(value) { transport.updates.push(value); }, async close() { throw new Error("close failed"); },
  });
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open() { return { async run(_text, emit) { emit({ type: "done", text: answer }); }, async close() {} }; }, async close() {},
  } });
  try {
    await bot.start(); await bot.receive(msg("question")); await bot.drain();
    assert.equal([...transport.updates, ...transport.sends.map(m => m.text)].join(""), answer);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("stop waits for active stream cleanup", async () => {
  const { dir, config } = await fixture("lark-stop-cleanup-");
  const transport = new FakeTransport(), gate = deferred(), closing = deferred();
  transport.startStream = async () => ({
    async update() {}, async close() { closing.resolve(); await gate.promise; },
  });
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open() { return { async run(_text, emit) { emit({ type: "progress", text: "busy" }); }, async close() {} }; }, async close() {},
  } });
  try {
    await bot.start(); await bot.receive(msg("question")); await bot.drain();
    let stopped = false;
    const stop = bot.stop().then(() => { stopped = true; });
    await closing.promise; await new Promise(resolve => setImmediate(resolve));
    assert.equal(stopped, false);
    gate.resolve(); await stop;
  } finally { gate.resolve(); await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("failed final delivery is reported to the chat without resending the answer", async () => {
  const { dir, config } = await fixture("lark-output-failure-");
  const transport = new FakeTransport(); let errors = 0, attempts = 0;
  transport.update = async () => { attempts++; throw new Error("private SDK error"); };
  const bot = new BotController({ config, stateDir: dir, transport, onError: () => { errors++; }, workers: {
    async open() { return { async run(_text, emit) { emit({ type: "done", text: "answer" }); }, async close() {} }; }, async close() {},
  } });
  try {
    await bot.start(); await bot.receive(msg("question")); await bot.drain();
    assert.equal(errors, 1); assert.equal(attempts, 1);
    assert.match(transport.sends.at(-1)!.text, /Reply failed/);
    assert(!JSON.stringify(transport.sends).includes("private SDK error"));
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("stopping during final delivery prevents continuation cards", async () => {
  const { dir, config } = await fixture("lark-long-output-stop-");
  const transport = new FakeTransport(), began = deferred(), gate = deferred();
  transport.update = async () => { began.resolve(); await gate.promise; };
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open() { return { async run(_text, emit) { emit({ type: "done", text: "x".repeat(30_000) }); }, async close() {} }; }, async close() {},
  } });
  try {
    await bot.start(); await bot.receive(msg("question")); await began.promise;
    const stopping = bot.stop(); gate.resolve(); await stopping;
    assert.equal(transport.sends.length, 1, "only the initial placeholder was sent");
  } finally { gate.resolve(); await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("expanded quotes and attachment metadata are checked before opening a worker", async () => {
  const { dir, config } = await fixture("lark-expanded-input-");
  const transport = new FakeTransport(); let opens = 0;
  const prompts: string[] = [];
  (transport as BotTransport).prepareMessage = async (message) => message.id === "quote"
    ? { ...message, quotedText: "中".repeat(22_000) }
    : { ...message, attachments: [{ status: "failed", type: "file", name: "x".repeat(64_000), sourceMessageId: "parent", error: "download_failed" }] };
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open() { opens++; return { async run(text) { prompts.push(text); }, async close() {} }; }, async close() {},
  } });
  try {
    await bot.start();
    for (const id of ["quote", "metadata"]) await bot.receive({ ...msg(id), parentMessageId: "parent" });
    await bot.drain();
    assert.equal(opens, 0); assert.deepEqual(prompts, []);
    assert.equal(transport.sends.length, 2);
    assert(transport.sends.every((send) => send.text.includes("64,000 bytes")));
    await bot.receive({ ...msg("valid"), text: "x".repeat(64_000) }); await bot.drain();
    assert.equal(opens, 1); assert.equal(Buffer.byteLength(prompts[0]!), 64_000);
  } finally { await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("concurrent pushes reserve their whole card budget before sending", async () => {
  const { dir, config } = await fixture("lark-push-concurrent-", { pushTarget: teamTarget });
  const transport = new FakeTransport(), gate = deferred();
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open() { throw new Error("unused"); }, async close() {},
  } });
  try {
    await bot.start();
    for (let i = 0; i < 15; i++) await bot.push("one card");
    const send = transport.send.bind(transport);
    transport.send = async (...args) => { await gate.promise; return send(...args); };
    const first = bot.push("a".repeat(36_000));
    assert.equal((await bot.push("b".repeat(36_000))).ok, false);
    gate.resolve(); assert.equal((await first).ok, true);
    assert.equal(transport.sends.length, 18);
    assert.equal((await bot.push("remaining one")).ok, true);
    assert.equal((await bot.push("remaining two")).ok, true);
    assert.equal((await bot.push("over budget")).ok, false);
  } finally { gate.resolve(); await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("push reservations survive slow sends and are released after failed attempts age out", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const { dir, config } = await fixture("lark-push-slow-", { pushTarget: teamTarget }), transport = new FakeTransport(), gate = deferred();
  const bot = new BotController({ config, stateDir: dir, transport, workers: {
    async open() { throw new Error("unused"); }, async close() {},
  } });
  try {
    await bot.start();
    const send = transport.send.bind(transport), text = "a".repeat(36_000);
    transport.send = async (...args) => { if (args[1].length === 12_000) await gate.promise; return send(...args); };
    const slow = bot.push(text);
    t.mock.timers.tick(61_000);
    for (let i = 0; i < 17; i++) assert.equal((await bot.push("one card")).ok, true);
    assert.equal((await bot.push("over budget")).ok, false, "the slow push still owns its three reservations");
    gate.resolve(); assert.equal((await slow).ok, true);
    t.mock.timers.tick(61_000);
    transport.send = async () => { throw new Error("network failed"); };
    assert.equal((await bot.push(text)).ok, false);
    t.mock.timers.tick(61_000);
    transport.send = send;
    for (let i = 0; i < 20; i++) assert.equal((await bot.push("one card")).ok, true);
    assert.equal((await bot.push("over budget")).ok, false, "no failed reservation remains pending forever");
  } finally { gate.resolve(); await bot.stop(); await rm(dir, { recursive: true, force: true }); }
});

test("model failures never cause automatic re-delivery, even in a cold session", async () => {
  const { dir, config } = await fixture("lark-coldstart-");
  try {
    const transport = new FakeTransport();
    const runs: string[] = [];
    let failNext = true;
    const workers: WorkerFactory = {
      async open() {
        return {
          async run(text, emit) {
            runs.push(text);
            if (failNext) { failNext = false; emit({ type: "done", text: "Processing failed. Try again later.", error: true }); return; }
            emit({ type: "done", text: `Answer ${text}` });
          },
          async close() {},
        };
      },
      async close() {},
    };
    const bot = new BotController({ config, stateDir: dir, transport, workers });
    await bot.start();

    await bot.receive(msg("cold"));
    await bot.drain();
    assert.deepEqual(runs, ["cold"], "delivery cannot be retried based on model results");
    assert.equal(transport.updates.at(-1), "Processing failed. Try again later.");

    // The same rule applies to every later message.
    failNext = true;
    runs.length = 0;
    await bot.receive(msg("warm"));
    await bot.drain();
    assert.deepEqual(runs, ["warm"], "a warmed session never re-runs a request");
    assert.equal(transport.updates.at(-1), "Processing failed. Try again later.");
    await bot.stop();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
