import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { InteractionCards } from "../../../../packages/pi-lark/src/cards.ts";
import { BotController } from "../../../../packages/pi-lark/src/controller.ts";
import { DeliveryError } from "../../../../packages/pi-lark/src/types.ts";
import { runFlow } from "../../../../packages/pi-lark/src/flow.ts";
import { writePrivateJson } from "../../../../packages/pi-lark/src/storage.ts";

const message = { userId: "ou_test", chatId: "dm", chatType: "p2p" };
const fail = async () => { throw Error("private-token"); };
const events = handler => ({ emit(_, { offer }) { offer(handler, { model: true }); } });
const run = (handler, { check = async () => {}, model = fail, transport = {}, locale = "en" } = {}) =>
  runFlow(events(handler), "test.job", undefined, transport, message, new InteractionCards(), locale,
    new AbortController().signal, check, () => {}, model);

test("uncommitted card failures differ from unknown provider execution and failed checks", async () => {
  const card = await run(flow => flow.confirm("Review", "Details"));
  assert.equal(typeof card, "string");
  assert.match(card, /confirmation card.*No action taken/i);
  const check = await run(flow => flow.select("Choose", ["A"]), { check: fail });
  assert.match(check, /access|permission/i);
  const model = await run(flow => flow.model());
  assert.match(model, /model/i);
  const execution = await run(async flow => {
    await flow.check();
    await flow.select("Pick", ["A"]).catch(() => {});
    return fail();
  });
  assert.match(execution, /provider.*unknown/i);
  assert.doesNotMatch(execution, /No action taken/i);
  assert.doesNotMatch([card, check, model, execution].join(" "), /private-token/);
});

test("a later card failure never erases a committed change", async () => {
  let attempts = 0;
  for (const step of ["select", "confirm"]) {
    const result = await run(async flow => {
      flow.committed();
      return step === "select" ? flow.select("Choose", ["A"]) : flow.confirm("Review", "Details");
    }, { transport: { async sendCard() { attempts++; return fail(); } } });
    assert.match(result, step === "select" ? /selection card/i : /confirmation card/i);
    assert.match(result, /committed/i);
    assert.doesNotMatch(result, /No action taken|private-token/i);
  }
  assert.equal(attempts, 2);
});

async function fixture(t, send) {
  const stateDir = await mkdtemp(join(tmpdir(), "flow-receipts-"));
  const config = { version: 2, locale: "zh", brand: "feishu", appId: "cli_test", appSecret: "private-token",
    adminId: message.userId, allowlist: [], groups: [], pushTarget: null, commands: { job: { action: "test.job" } } };
  await writePrivateJson(join(stateDir, "config.json"), config);
  const cards = [], updates = [], sent = [];
  const bus = {};
  const bot = new BotController({ stateDir, config, events: bus,
    workers: { async open() { return { async run() {} }; }, async close() {} },
    transport: { async start() {}, async stop() {},
      async send(chat, text) { await send?.(chat, text); sent.push(text); return "msg"; },
      async sendCard(_, card) { cards.push(card); return "card"; },
      async updateCard(_, card) { updates.push(card); },
    },
  });
  t.after(async () => { await bot.stop(); await rm(stateDir, { recursive: true, force: true }); });
  await bot.start();
  await bot.receive({ ...message, id: "origin", text: "fixture" });
  await bot.drain();
  const invoke = signal => bot.handleWorkerRequest(message.userId, {
    action: "command", senderId: message.userId, chatId: message.chatId, name: "test.job",
  }, signal);
  const click = async (index, action) => {
    await t.waitFor(() => assert.ok(cards[index]));
    const value = cards[index].body.elements.find(e => e.behaviors?.[0].value.action === action).behaviors[0].value;
    await bot.handleCardAction("card", message.chatId, message.userId, value);
  };
  return { bot, bus, cards, updates, sent, invoke, click };
}

test("Chinese UI: English worker failures, unchanged provider text, no duplicate answer", async t => {
  const { bot, bus, invoke, sent } = await fixture(t);
  bus.emit = () => {};
  const missing = await invoke();
  assert.equal(missing.ok, false);
  assert.match(missing.text, /provider/i);
  let calls = 0;
  bus.emit = (_, { offer }) => offer(async () => { calls++; return "unexpected"; });
  const denied = await invoke();
  assert.equal(denied.ok, false);
  assert.match(denied.text, /model/i);
  assert.equal(calls, 0);
  bus.emit = events(fail).emit;
  const failed = await invoke();
  assert.equal(failed.ok, false);
  assert.match(failed.text, /provider.*unknown/i);
  assert.doesNotMatch(failed.text, /private-token|\p{Script=Han}/u);
  const business = "失败：No action taken. Outcome unknown.";
  bus.emit = events(async () => business).emit;
  assert.deepEqual(await invoke(), { ok: true, text: business });
  assert.deepEqual(sent, []);
  bus.emit = events(fail).emit;
  await bot.receive({ ...message, id: "direct", text: "/job" });
  await bot.drain();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /提供.*未知/);
  assert.doesNotMatch(sent[0], /private-token/);
});

test("a cancelled selection after confirmation is scoped to that step, including the updated card", async t => {
  const { bus, cards, updates, sent, invoke, click } = await fixture(t);
  bus.emit = events(async flow => {
    assert.equal(flow.locale, "zh");
    await flow.confirm("Review", "Details");
    await flow.select("Choose", ["A"]);
    return "unexpected";
  }).emit;
  const result = invoke();
  await click(0, "confirm");
  await click(1, "cancel");
  const { ok, text } = await result;
  assert.equal(ok, false);
  assert.match(text, /selection.*cancelled/i);
  assert.match(text, /confirmed/i);
  assert.doesNotMatch(text, /No action taken|\p{Script=Han}/iu);
  assert.match(JSON.stringify(cards[0]), /确认/);
  assert.match(JSON.stringify(updates.at(-1)), /取消.*本步/);
  assert.deepEqual(sent, []);
});

test("provider failure after a confirmation cannot downgrade an earlier commit", async t => {
  const { bus, invoke, click, sent } = await fixture(t);
  bus.emit = events(async flow => {
    flow.committed();
    await flow.confirm("Review", "Details");
    return fail();
  }).emit;
  const result = invoke();
  await click(0, "confirm");
  const { ok, text } = await result;
  assert.equal(ok, false);
  assert.match(text, /provider.*committed.*unknown/i);
  assert.doesNotMatch(text, /No action taken|private-token|\p{Script=Han}/iu);
  assert.deepEqual(sent, []);
});

for (const uncertain of [false, true]) {
  test("stopped worker: delivery failure does not replay committed work, uncertain=" + uncertain, async t => {
    const attempts = [];
    const { bus, invoke, sent } = await fixture(t, (chat, text) => {
      attempts.push({ chat, text });
      if (attempts.length === 1) throw new DeliveryError("private-token", uncertain);
    });
    const stop = new AbortController();
    let calls = 0;
    bus.emit = events(async flow => {
      calls++;
      flow.committed();
      stop.abort();
      return "private receipt";
    }).emit;
    const result = await invoke(stop.signal);
    assert.equal(calls, 1);
    assert.equal(result.ok, false);
    assert.doesNotMatch(result.text, /private|was sent|\p{Script=Han}/u);
    assert.match(result.text, uncertain ? /unconfirmed|unknown/i : /reject/i);
    assert.deepEqual(attempts[0], { chat: message.chatId, text: "private receipt" });
    assert.equal(attempts.length, uncertain ? 1 : 2);
    if (!uncertain) {
      assert.equal(attempts[1].chat, message.chatId);
      assert.match(sent[0], /送达/);
      assert.doesNotMatch(sent[0], /private/);
    }
  });
}

test("interrupted committed flow reports once to the original chat in its own language", async t => {
  const { bus, cards, sent, invoke } = await fixture(t);
  bus.emit = events(async flow => {
    flow.committed();
    await flow.confirm("Review", "Details");
    return "unexpected";
  }).emit;
  const stop = new AbortController();
  const result = invoke(stop.signal);
  await t.waitFor(() => assert.equal(cards.length, 1));
  stop.abort();
  assert.equal((await result).ok, false);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /中断/);
  assert.match(sent[0], /已提交|已生效/);
  assert.doesNotMatch(sent[0], /中断，未执行|private-token/);
});
