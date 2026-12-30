// Real Pi sessions, SQLite mailbox, Wake inbox, worker socket and controller.
// Only the pane launch, model responses, poll clock and external chat are simulated.
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fauxAssistantMessage as reply, fauxToolCall as call } from "@earendil-works/pi-ai";
import { lab } from "../../pi-peer/lab.mjs";
import peer from "../../../../packages/pi-peer/extensions/index.ts";
import wake from "../../../../packages/pi-wake/extensions/index.ts";
import worker from "../../../../packages/pi-lark/src/worker-extension.ts";
import { HerdrWorkers } from "../../../../packages/pi-lark/src/panes.ts";
import { BotController } from "../../../../packages/pi-lark/src/controller.ts";
import { writePrivateJson, updateConfig } from "../../../../packages/pi-lark/src/storage.ts";

const use = args => () => reply(call("peer", args), { stopReason: "toolUse" });
const ask = extra => use({ op: "ask", name: "reviewer", text: "Check artifact", ...extra });
const review = ask({ processReply: true });
const job = "a".repeat(32);
const rows = ctx => ctx.messages.filter(m => m.role === "user" && m.content[0]?.text?.startsWith("[peer]"))
  .flatMap(m => m.content[0].text.split("\n").slice(1).map(line => JSON.parse(line)));
const thread = ctx => rows(ctx).at(-1).thread;
const follow = ctx => use({ op: "ask", thread: thread(ctx), text: "Verify again" })();
const park = ctx => use({ op: "defer", thread: thread(ctx), wakeId: job })();
const until = async check => {
  for (let i = 0; i < 200; i++) { if (check()) return; await delay(5); }
  assert.fail("Timed out: " + check);
};
function startup(pi) {
  pi.on("before_agent_start", () => ({ message: { customType: "memory", content: "startup reference", display: false } }));
}

async function setup(t, script, responses, failure, extra = [], other = {}) {
  const client = await lab(t);
  const root = process.env.PI_CODING_AGENT_DIR;
  const env = { PI_WAKE_ROOT: join(root, "wake"), PI_SESSION_ENTRY: "managed",
    PI_LARK_SOCKET: join(root, "test.sock"), PI_LARK_RUN_ID: "test", PI_LARK_TOKEN: "test", PI_LARK_WORKER: "0" };
  const old = { ...process.env };
  delete process.env.PI_SESSION_ENTRY;
  const b = await client("reviewer", responses);
  const peers = {};
  for (const [name, steps] of Object.entries(other)) peers[name] = await client(name, steps);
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
      if (failure === "reject" && text.startsWith("payload")) throw Error("not accepted");
      chat.push(text);
      if (failure === "lost" && text.startsWith("payload")) throw Error("lost acknowledgement");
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
    a = await client(undefined, script, [wake.default ?? wake, ...extra, peer, worker]);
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
  const event = (id = job) => {
    const dir = join(env.PI_WAKE_ROOT, "inbox", a.session.sessionManager.getSessionId());
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, id + ".json"), JSON.stringify({ source: "verifier", kind: "exit_0", time: 1, count: 1 }));
  };
  const quit = () => a.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  async function resume(script) {
    delete process.env.PI_SESSION_ENTRY;
    return client(undefined, script, [peer], a.session.sessionManager.getSessionFile());
  }
  return { a, b, peers, bot, message, input, tick, chat, attempts, event, quit, resume,
    revoke: () => updateConfig(root, c => { c.allowlist = []; }) };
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

for (const options of [{}, { processReply: false }]) {
  test("forward the peer's own review verbatim: " + JSON.stringify(options), async t => {
    const report = " \t\nReview #07\n\n\tP1:  preserve spacing.\n  P2:\tkeep 03.1400.\n\t ";
    const request = use({ op: "ask", name: "reviewer", text: "Review the patch", ...options });
    const { a, b, tick, chat } = await setup(t, [request, "Waiting"], [report]);
    await b.receive(); await tick(); await tick();
    assert.equal(b.calls.length, 1);
    assert.equal(a.calls.length, 2);
    assert.deepEqual(chat, ["Waiting", report]);
  });
}

test("direct return: preserve whitespace-only parts through the chat transport boundary", async t => {
  const report = "\t\n  start🐣" + " \t".repeat(25_000) + "\n  end\t \n";
  const { a, b, tick, attempts, chat } = await setup(t, [ask(), "Waiting"], [report]);
  const start = attempts.length;
  await b.receive(); await tick(); await tick();
  await until(() => chat.at(-1)?.includes("end"));
  const parts = chat.slice(1);
  assert.ok(parts.some(part => part.length && !part.trim()));
  assert.equal(parts.join(""), report);
  assert.deepEqual(attempts.slice(start), parts);
  assert.equal(a.calls.length, 2);
});

const checkWith = name => use({ op: "ask", name, text: "Review your part", processReply: true });

const revise = (idOf, mode) => ctx => use({ op: "route", mode, id: idOf(ctx) })();
const sentId = ctx => ctx.messages.find(m => m.role === "toolResult" && m.toolName === "peer").content[0].text.split(" ")[0];
for (const mode of ["cancel", "process", "direct"]) test("revised return: " + mode, async t => {
  const { a, b, input, tick, chat } = await setup(t,
    [mode === "direct" ? review : ask(), "started", revise(sentId, mode), "changed", "conclusion"], ["raw"]);
  await input("Use the new instructions");
  await b.receive(); await tick(); await tick(); await tick();
  assert.deepEqual(chat, ["started", "changed", ...({cancel: [], process: ["conclusion"], direct: ["raw"]})[mode]]);
  assert.equal(a.calls[3].messages.at(-1).isError, false);
  assert.equal(b.calls.length, 1);
});

const reserveFirst = use({ op: "defer", name: "reviewer", wakeId: job });

for (const pending of ["first", "review"]) test("cancel a reservation before wake: " + pending, async t => {
  const cancel = use({ op: "route", mode: "cancel", wakeId: job });
  const { a, b, tick, event, input, chat } = await setup(t, [
    ...(pending === "first" ? [reserveFirst, "scheduled"] : [review, "scheduled", park, "held"]),
    cancel, "cancelled", pending === "first" ? ask() : follow, "private",
  ], ["first", "second"]);
  if (pending !== "first") { await b.receive(); await tick(); await tick(); }
  await input("Don't follow up after the job");
  assert.equal(a.calls.at(-1).messages.at(-1).isError, false);
  event(); await tick(); await b.receive(); await tick();
  assert.equal(a.calls.at(-1).messages.at(-1).isError, true);
  assert.equal(b.calls.length, pending === "first" ? 0 : 1);
  assert.deepEqual(chat, ["scheduled", "cancelled"]);
});
test("revise a parked synthesis to direct before the job finishes", async t => {
  const { b, tick, event, input, chat } = await setup(t,
    [review, "scheduled", park, "pending", revise(sentId, "direct"), "changed", follow, "private"], ["raw", "unsafe"]);
  await b.receive(); await tick(); await tick();
  await input("No further checks; just send the original");
  await tick(); event(); await tick(); await b.receive(); await tick();
  assert.equal(b.calls.length, 1);
  assert.deepEqual(chat, ["scheduled", "changed", "raw"]);
});

test("two independent first contacts to the same name do not block or consume each other", async t => {
  const later = "b".repeat(32);
  const { b, tick, event, input, chat } = await setup(t, [
    reserveFirst, "one", use({ op: "defer", name: "reviewer", wakeId: later }), "two",
    ask({ text:"second" }), "private", ask({ text:"first" }), "private",
  ], ["result two","result one"]);
  await input("Separate job");
  const now = Date.now;
  let offset = 0;
  t.mock.method(Date, "now", () => now() + offset);
  for (const id of [later, job]) {
    offset += 11_000; // independent inbox scans
    event(id); await tick(); await b.receive(); await tick();
  }
  assert.deepEqual(chat, ["one", "two", "result two", "result one"]);
  assert.deepEqual(rows(b.calls.at(-1)).map(r=>r.text), ["second","first"]);
});

test("reserve first contact, then check and contact only on the live job", async t => {
  const { b, tick, chat, event } = await setup(t, [reserveFirst, "scheduled", ask(), "private"], ["job verified"]);
  await b.receive(); assert.equal(b.calls.length, 0);
  event(); await tick(); await b.receive(); await tick(); await tick();
  assert.deepEqual(chat, ["scheduled", "job verified"]);
  assert.equal(b.calls.length, 1);
});
test("managed review can consult an additional peer before final delivery", async t => {
  const { b, peers, tick, chat } = await setup(t,
    [review, "started", checkWith("beta"), "private", "final result"], ["first"], undefined, [], {beta: ["second"]});
  await b.receive(); await tick(); await tick();
  await peers.beta.receive(); await tick(); await tick();
  assert.equal(peers.beta.calls.length, 1);
  assert.deepEqual(chat, ["started", "final result"]);
});


test("one input, three asynchronous checks: wait for all, then follow up on a non-leading thread", async t => {
  const supplement = ctx => use({ op: "ask", thread: rows(ctx).find(r => r.from === "beta").thread, text: "Missing count" })();
  const { a, b, peers, tick, chat, quit, resume } = await setup(t, [
    review, checkWith("beta"), checkWith("gamma"), "Waiting", supplement, "internal", "B17 · 42 tests · rollback ready",
  ], ["B17"], undefined, [], { beta: ["passed", "42 tests"], gamma: ["rollback ready"] });
  for (const member of [peers.gamma, peers.beta]) {
    await member.receive(); await tick(); await tick();
    assert.equal(a.calls.length, 4);
    assert.deepEqual(chat, ["Waiting"]);
  }
  await b.receive(); await tick(); await tick();
  assert.deepEqual(rows(a.calls[4]).map(r => r.text).sort(), ["B17", "passed", "rollback ready"]);
  assert.deepEqual(chat, ["Waiting"]);
  await peers.beta.receive();
  assert.equal(rows(peers.beta.calls[1]).at(-1).text, "Missing count");
  await tick(); await tick(); await tick();
  assert.deepEqual(chat, ["Waiting", "B17 · 42 tests · rollback ready"]);
  assert.equal(a.calls.length, 7);
  const ids = rows(a.calls[4]).map(r => r.id);
  const next = rows(a.calls[6]).at(-1).id;
  await quit();
  const c = await resume([...ids, next].map(id => use({ op: "result", id })).concat("checked"));
  await c.send("Check delivery");
  const statuses = c.calls.at(-1).messages.filter(m => m.role === "toolResult").slice(-4)
    .map(m => JSON.parse(m.content[0].text).chatDelivery);
  assert.deepEqual(statuses, [...ids.map(() => "continued " + next), "review delivered"]);
});

for (const sequential of [true, false]) test("two peers need follow-ups; sequential=" + sequential, async t => {
  const more = name => ctx => use({ op: "ask", thread: rows(ctx).find(r => r.from === name).thread, text: "Missing count" })();
  const { a, b, peers, tick, chat } = await setup(t, [
    review, checkWith("beta"), "Waiting", more("reviewer"), ...(sequential ? ["checking"] : []),
    more("beta"), "checking", "combined",
  ], ["partial A", "count A"], undefined, [], { beta: ["partial B", "count B"] });
  await b.receive(); await tick();
  await peers.beta.receive(); await tick(); await tick();
  await b.receive(); await tick(); await tick();
  assert.deepEqual(chat, ["Waiting"]);
  await peers.beta.receive(); await tick(); await tick();
  assert.deepEqual([b.calls.length, peers.beta.calls.length], [2, 2]);
  assert.deepEqual(rows(a.calls.at(-1)).map(r => r.text), ["partial A", "partial B", "count A", "count B"]);
  assert.deepEqual(chat, ["Waiting", "combined"]);
});

test("an interrupted contributor does not strand other results or deliver its later answer twice", async t => {
  const { a, b, peers, tick, chat } = await setup(t, [review, checkWith("beta"), "Waiting", "A ready, B unavailable"],
    ["ready"], undefined, [], { beta: [() => reply("fragment", { stopReason: "aborted" }),
      ctx => use({ op: "reply", id: rows(ctx)[0].replyTo, text: "late B" })(), "saved"] });
  await peers.beta.receive(); await tick();
  assert.deepEqual(chat, ["Waiting"]);
  await b.receive(); await tick(); await tick();
  assert.deepEqual(rows(a.calls.at(-1)).map(r => [r.kind, r.text]), [["interrupted", null], ["reply", "ready"]]);
  await peers.beta.send("Reply now");
  assert.equal(peers.beta.calls.at(-1).messages.at(-1).isError, false);
  await tick(); await tick();
  assert.equal(a.calls.length, 4);
  assert.deepEqual(chat, ["Waiting", "A ready, B unavailable"]);
});

test("an explicit answer before the remaining peers finish replaces the interruption", async t => {
  const { a, b, peers, tick, chat } = await setup(t, [review, checkWith("beta"), "Waiting", "combined"],
    ["ready"], undefined, [], { beta: [() => reply("fragment", { stopReason: "aborted" }),
      ctx => use({ op: "reply", id: rows(ctx)[0].replyTo, text: "recovered B" })(), "saved"] });
  await peers.beta.receive(); await tick();
  await peers.beta.send("Reply now"); await tick();
  assert.deepEqual(chat, ["Waiting"]);
  await b.receive(); await tick(); await tick();
  assert.deepEqual(rows(a.calls.at(-1)).map(r => [r.kind, r.text]), [["reply", "recovered B"], ["reply", "ready"]]);
  assert.deepEqual(chat, ["Waiting", "combined"]);
});

test("a grouped review reserves the selected thread, not the first arrival", async t => {
  const reserve = ctx => use({ op: "defer", thread: rows(ctx).find(r => r.from === "beta").thread, wakeId: job })();
  const { b, peers, tick, event, chat } = await setup(t,
    [review, checkWith("beta"), "Waiting", reserve, "pending", follow, "private", "verified"],
    ["first"], undefined, [startup], { beta: ["second", "proof"] });
  await b.receive(); await tick();
  await peers.beta.receive(); await tick(); await tick();
  event(); await tick(); await peers.beta.receive(); await tick(); await tick();
  assert.equal(b.calls.length, 1);
  assert.equal(peers.beta.calls.length, 2);
  assert.deepEqual(chat, ["Waiting", "verified"]);
});

test("same chat, distinct inputs and direct reports do not wait for or join another review", async t => {
  const { a, b, peers, tick, input, chat } = await setup(t,
    [review, checkWith("beta"), use({ op: "ask", name: "raw", text: "Send" }), "first",
      checkWith("gamma"), "second", "second result", "first result"],
    ["alpha"], undefined, [], { beta: ["beta"], gamma: ["gamma"], raw: ["unchanged"] });
  await b.receive(); await tick(); await tick();
  await input("Independent task");
  await peers.raw.receive(); await tick();
  await peers.gamma.receive(); await tick(); await tick();
  assert.deepEqual(chat, ["first", "second", "unchanged", "second result"]);
  assert.deepEqual(rows(a.calls[6]).map(r => r.text), ["unchanged", "gamma"]);
  await peers.beta.receive(); await tick(); await tick();
  assert.deepEqual(rows(a.calls[7]).slice(-2).map(r => r.text).sort(), ["alpha", "beta"]);
  assert.deepEqual(chat, ["first", "second", "unchanged", "second result", "first result"]);
});

for (const action of ["stop", "revoke"]) test(action + " between results blocks the whole review", async t => {
  const { a, b, peers, input, tick, revoke, chat } = await setup(t, [review, checkWith("beta"), "Waiting"],
    ["first raw"], undefined, [], { beta: ["last raw"] });
  await b.receive(); await tick();
  if (action === "stop") await input("/stop"); else await revoke();
  await peers.beta.receive(); await tick(); await tick();
  assert.equal(a.calls.length, 3);
  assert.ok(!chat.includes("first raw") && !chat.includes("last raw"));
});

test("eleven direct returns survive resume with no extra runs or duplicate sends", async t => {
  const batch = Array.from({ length: 11 }, (_, n) => "result-" + n);
  const responses = batch.map((text, i) => ctx => {
    const request = ctx.messages.find(m => m.role === "user" && m.content[0]?.text?.startsWith("[peer]"));
    const { replyTo } = JSON.parse(request.content[0].text.split("\n")[i + 1]);
    return use({ op: "reply", id: replyTo, text })();
  });
  const { a, b, tick, chat, quit, resume } = await setup(t, [...batch.map(() => ask()), "Waiting"], [...responses, "private"]);
  await b.receive(); await tick(); await tick();
  await until(() => chat.filter(v => batch.includes(v)).length === 11);
  assert.equal(a.calls.length, 12);
  assert.deepEqual(chat.filter(v => batch.includes(v)), batch);
  await quit();
  const resumed = await resume(["noted"]);
  await resumed.send("What happened?");
  assert.deepEqual(rows(resumed.calls[0]).map(r => r.text).sort(), [...batch].sort());
  assert.equal(b.calls.length, 12);
});

test("direct: the next model input after restart has the exact long result, without another run", async t => {
  const value = "测🐣".repeat(9000);
  const { a, b, tick, chat, quit, resume } = await setup(t, [ask(), "Waiting"], [
    () => reply(call("write", { path: "verdict", content: "checked" }), { stopReason: "toolUse" }), value]);
  await b.receive();
  assert.equal(readFileSync(join(b.dir, "verdict"), "utf8"), "checked");
  await tick();
  await until(() => chat.join("").includes(value));
  assert.equal(chat.filter(v => v.includes("测") || v.includes("🐣")).join(""), value);
  assert.equal(a.calls.length, 2);
  await quit();
  const resumed = await resume(["noted"]);
  await resumed.send("What happened?");
  assert.equal(rows(resumed.calls[0]).at(-1).text, value);
  assert.equal(b.calls.length, 2);
});

for (const deferred of [false, true, "with startup context"]) test("verify, follow up and return only the synthesis; wake=" + deferred, async t => {
  const steps = deferred ? [park, "pending", follow] : [follow];
  const { a, b, tick, chat, event } = await setup(t, [review, "Waiting", ...steps, "checking", "verified"], ["draft", "proof"],
    undefined, deferred === "with startup context" ? [startup] : []);
  await b.receive(); await tick(); await tick();
  if (deferred) { event(); await tick(); }
  await b.receive();
  assert.equal(b.calls.length, 2, JSON.stringify(a.calls.at(-1)?.messages.slice(-2)));
  assert.equal(rows(b.calls[1]).at(-1).text, "Verify again");
  await tick(); await tick(); await tick();
  assert.deepEqual(rows(a.calls.at(-1)).map(r => r.text), ["draft", "proof"]);
  assert.deepEqual(chat.filter(v => ["draft", "proof", "pending", "checking", "verified"].includes(v)), ["verified"]);
});

for (const wake of [false, true]) for (const blank of [false, true]) {
  test(`review to chat respects chat limits, not mailbox limits: wake=${wake}, blank=${blank}`, async t => {
    const body = blank ? " \t\n  " : " \t\r\n\u200F" + "x".repeat(63_995) + " ";
    if (!blank) assert.equal(body.length, 64_001);
    const done = ctx => use({ op: "reply", thread: thread(ctx), text: body })();
    const end = wake ? [park, "pending", done, "private"] : [() => reply(body)];
    const { b, tick, chat, event } = await setup(t, [review, "Waiting", ...end], ["draft"]);
    await b.receive(); await tick(); await tick();
    if (wake) { event(); await tick(); await tick(); }
    assert.equal(chat[0], "Waiting");
    if (blank && !wake) {
      // A normal empty stop is silence. An explicit invalid send on wake still fails.
      assert.deepEqual(chat, ["Waiting"]);
    } else if (blank) {
      assert.equal(chat.length, 2);
      assert.match(chat[1], /No separate final reply/);
    } else {
      await until(() => chat.slice(1).join("").length >= body.length);
      assert.ok(chat.slice(1).join("") === body, "Chat must receive the exact untrimmed synthesis");
    }
  });
}

test("a clean silent synthesis does not turn into an interruption alert", async t => {
  const { a, b, tick, chat, input } = await setup(t, [review, "", "", ctx => use({op:"result", id:sentId(ctx)})(), "checked"], ["raw"]);
  await b.receive(); await tick(); await tick(); await tick();
  assert.deepEqual(chat, []);
  await input("Status?");
  assert.equal(JSON.parse(a.calls.at(-1).messages.at(-1).content[0].text).chatDelivery, "silent");
  assert.deepEqual(chat, ["checked"]);
});


test("a progress row in the batch cannot authorize or block a selected task", async t => {
  const background = ctx => use({op:"tell",thread:sentId(ctx),text:"Background only"})();
  const assign = index => ctx => use({op:"ask",id:rows(ctx)[index].id,name:"third",text:"Check"})();
  const {b,peers,chat,tick} = await setup(t, [ask(),background,""], [assign(1),assign(0),"private","verified"],
    undefined,[],{third:["evidence"]});
  await b.receive(); await tick();
  assert.deepEqual(rows(b.calls[0]).map(r=>r.kind),["ask","progress"]);
  assert.equal(b.calls[1].messages.at(-1).isError,true);
  await peers.third.receive(); await b.receive(); await tick();
  assert.equal(peers.third.calls.length,1);
  assert.deepEqual(chat,["verified"]);
});

test("a nested interruption can be answered explicitly, late evidence cannot reopen it", async t => {
  const later = ctx => use({op:"reply",id:rows(ctx)[0].replyTo,text:"late"})();
  const answer = ctx => use({op:"reply",id:rows(ctx)[0].replyTo,text:"could not verify"})();
  const {b,peers,chat,tick} = await setup(t, [ask(),""], [ask({name:"third"}),"private",answer,"private","noted"],
    undefined,[],{third:[()=>reply("partial",{stopReason:"aborted"}),later,"done"]});
  await b.receive(); await peers.third.receive(); await b.receive(); await tick();
  assert.deepEqual(chat,["could not verify"]);
  await peers.third.send("Finish the old reply");
  await b.receive(); await tick();
  assert.deepEqual(chat,["could not verify"]);
});

for (const abort of [false,true]) test("parked review wake distinguishes silence from failure; aborted=" + abort, async t => {
  const end = abort ? () => reply("private",{stopReason:"aborted"}) : "";
  const {b,chat,tick,event} = await setup(t,[review,"",park,"waiting",end],["evidence"]);
  await b.receive(); await tick(); await tick();
  event(); await tick(); await tick();
  if (abort) assert.match(chat[0],/No separate final reply/);
  else assert.deepEqual(chat,[]);
});

test("a single job can reserve two independent raw returns", async t => {
  const reserveBeta = use({op:"defer",name:"beta",wakeId:job});
  const {b,peers,chat,tick,event} = await setup(t,
    [reserveFirst,reserveBeta,"",ask(),ask({name:"beta"}),"private"],["one"],undefined,[],{beta:["two"]});
  event(); await tick(); await b.receive(); await tick(); await peers.beta.receive(); await tick();
  assert.deepEqual(chat,["one","two"]);
});

test("a verified background result can finish the parked review without contacting the peer again", async t => {
  const done = ctx => use({ op: "reply", thread: thread(ctx), text: "local verification passed" })();
  const { a, b, tick, chat, event } = await setup(t, [review, "Waiting", park, "pending", done, "private"], ["draft"], undefined, [startup]);
  await b.receive(); await tick(); await tick();
  event(); await tick(); await tick(); await b.receive();
  assert.equal(b.calls.length, 1);
  assert.equal(a.calls.length, 6);
  assert.deepEqual(chat.filter(v => ["local verification passed", "draft", "pending", "private"].includes(v)), ["local verification passed"]);
});

for (const action of ["other job", "wrong thread", "revoke", "stop"]) test("wake cannot expand a parked review: " + action, async t => {
  const attempt = action === "wrong thread" ? use({ op: "ask", name: "reviewer", text: "new work" }) : follow;
  const { a, b, input, revoke, tick, attempts, event } = await setup(t, [review, "Waiting", park, "pending", attempt, "private"], ["draft"]);
  await b.receive(); await tick(); await tick();
  if (action === "stop") await input("/stop");
  if (action === "revoke") await revoke();
  event(action === "other job" ? "unrelated" : job);
  await tick(); await b.receive();
  assert.equal(a.calls.at(-1).messages.at(-1).isError, true);
  assert.equal(b.calls.length, 1);
  assert.ok(!attempts.includes("draft") && !attempts.includes("private"));
});

for (const failure of ["reject", "lost"]) test("delivery " + failure + ": do not infer success from answered", async t => {
  const { a, b, tick, chat, input, attempts } = await setup(t, [ask(), "Waiting", "summary"], ["payload"], failure);
  await b.receive(); await tick(); await tick();
  await input("Status?");
  const context = JSON.stringify(a.calls.at(-1).messages);
  assert.match(context, /0\/1 parts confirmed/);
  assert.equal(attempts.filter(s => s === "payload").length, 1);
  assert.equal(chat.filter(s => s === "payload").length, Number(failure === "lost"));
});

for (const change of ["stop", "revoke"]) test(change + " blocks a late answer", async t => {
  const { b, input, revoke, tick, attempts } = await setup(t, [ask(), "Waiting"], ["payload"]);
  if (change === "stop") await input("/stop"); else await revoke();
  await b.receive(); await tick(); await tick();
  assert.equal(b.calls.length, 1);
  assert.ok(!attempts.includes("payload"));
});

test("interrupting the reviewing model never reports its partial answer as final", async t => {
  const { b, tick, chat } = await setup(t, [review, "Waiting", () => reply("fragment", { stopReason: "aborted" })], ["draft"]);
  await b.receive(); await tick(); await tick(); await tick(); await b.receive();
  assert.equal(b.calls.length, 1);
  assert.ok(!chat.includes("fragment") && !chat.includes("draft"));
  assert.ok(chat.some(text => /No separate final reply/.test(text)), JSON.stringify(chat));
});

test("offline answer: inspect on resume without replaying work or inheriting the chat grant", async t => {
  const { b, quit, resume, chat } = await setup(t, [ask(), "Waiting"], ["offline proof"]);
  await quit(); await b.receive();
  const id = rows(b.calls[0])[0].id;
  const c = await resume([use({ op: "result", id }), "inspected"]);
  await c.receive();
  assert.equal(c.calls.length, 0);
  await c.send("Status?");
  const answer = JSON.parse(c.calls[1].messages.at(-1).content[0].text);
  assert.deepEqual([answer.answer, answer.state, answer.chatDelivery], ["offline proof", "answered", "unconfirmed"]);
  assert.ok(!chat.includes("offline proof"));
  assert.equal(b.calls.length, 1);
});

for (const grouped of [false, true]) test("three peer clarifications before one " + (grouped ? "synthesis" : "direct return"), async t => {
  const rounds = [["Version?", "v2"], ["Region?", "US"], ["Currency?", "USD"]];
  const questions = rounds.flatMap(([text]) => [
    ctx => use({ op: "ask", thread: thread(ctx), text })(), "waiting for clarification",
  ]);
  const { a, b, peers, tick, chat } = await setup(t, [
    ...(grouped ? [review, checkWith("beta")] : [ask()]), "Waiting",
    ...rounds.map(([, answer]) => answer), ...(grouped ? ["combined"] : []),
  ], [...questions, "cents"], undefined, [], grouped ? { beta: ["B ready"] } : {});
  if (grouped) { await peers.beta.receive(); await tick(); }
  for (const [question] of rounds) {
    await b.receive(); await tick();
    const latest = rows(a.calls.at(-1)).at(-1);
    assert.deepEqual([latest.kind, latest.text], ["clarify", question]);
    assert.deepEqual(chat, ["Waiting"]);
  }
  await b.receive(); await tick(); await tick(); await tick(); await b.receive();
  const [root, ...responses] = rows(b.calls.at(-1));
  assert.deepEqual(responses.map(r => [r.replyTo, r.text]), rounds.map(([, answer]) => [root.id, answer]));
  assert.equal(b.calls.length, 7);
  assert.equal(a.calls.length, grouped ? 7 : 5);
  if (grouped) assert.deepEqual(rows(a.calls.at(-1)).slice(-2).map(r => r.text), ["B ready", "cents"]);
  assert.deepEqual(chat, ["Waiting", grouped ? "combined" : "cents"]);
});
