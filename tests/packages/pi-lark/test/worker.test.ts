import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createServer, type Socket } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Check } from "typebox/value";
import workerExtension from "../../../../packages/pi-lark/src/worker-extension.ts";

async function harness(t: TestContext, options: { fail?: boolean; brand?: string } = {}) {
  const keys = ["PI_LARK_SOCKET", "PI_LARK_RUN_ID", "PI_LARK_TOKEN", "PI_LARK_WORKER", "PI_LARK_BRAND", "PI_SESSION_ENTRY"];
  const old = keys.map((key) => process.env[key]);
  const root = await mkdtemp(join(tmpdir(), "pi-lark-worker-test-"));
  let peer: Socket | undefined;
  const messages: any[] = [], inbox: any[] = [], readers: ((value: any) => void)[] = [];
  let connected!: () => void;
  const connection = new Promise<void>((resolve) => { connected = resolve; });
  const server = createServer((socket) => {
    peer = socket; socket.setEncoding("utf8"); let buffer = "";
    socket.on("data", (chunk: string) => {
      buffer += chunk; let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const value = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
        messages.push(value); const reader = readers.shift(); if (reader) reader(value); else inbox.push(value);
      }
    });
    connected();
  });
  const handlers = new Map<string, Function>();
  t.after(async () => {
    handlers.get("session_shutdown")?.(); peer?.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
    keys.forEach((key, index) => { if (old[index] === undefined) delete process.env[key]; else process.env[key] = old[index]; });
  });
  const path = join(root, "worker.sock");
  await new Promise<void>((resolve) => server.listen(path, resolve));
  keys.forEach((key) => delete process.env[key]);
  Object.assign(process.env, { PI_LARK_SOCKET: path, PI_LARK_RUN_ID: "run", PI_LARK_TOKEN: "token" });
  if (options.brand) process.env.PI_LARK_BRAND = options.brand;
  const bridges = new Map<string, any>();
  const prompts: { message: any; options: any }[] = [];
  const statuses = new Map<string, string | undefined>();
  let aborts = 0, shutdowns = 0;
  const context = { isIdle: () => false, hasPendingMessages: () => true,
    abort() { aborts++; }, shutdown() { shutdowns++; },
    ui: { select() { assert.fail("Unexpected local dialog"); }, notify() {}, setStatus(key: string, text?: string) { statuses.set(key, text); }, theme: { fg: () => { throw new Error("status must not use theme colors"); } } } };
  const emit = (name: string, event: unknown = {}) => handlers.get(name)?.(event, context);
  const tools = new Map<string, any>();
  workerExtension({ on(name: string, handler: Function) { handlers.set(name, handler); },
    events: { emit(name: string, data: unknown) { bridges.set(name, data); } },
    registerTool(tool: any) { tools.set(tool.name, tool); },
    sendMessage(message: any, opts: any) {
      prompts.push({ message, options: opts });
      if (options.fail) throw new Error("private error");
    },
  } as never);
  emit("session_start"); await connection;
  const next = (): Promise<any> => inbox.length ? Promise.resolve(inbox.shift()) : new Promise((resolve) => readers.push(resolve));
  const until = async (type: string) => { for (;;) { const value = await next(); if (value.type === type) return value; } };
  assert.deepEqual(await next(), { type: "hello", runId: "run", token: "token" });
  assert.deepEqual(await next(), { type: "ready" });
  return { messages, prompts, tools, statuses, next, until, emit, bridges,
    start(index = prompts.length - 1) { emit("message_start", { message: { role: "custom", ...prompts[index]!.message } }); },
    get aborts() { return aborts; }, get shutdowns() { return shutdowns; },
    send(message: object) { peer!.write(`${JSON.stringify(message)}\n`); },
    disconnect() { peer!.destroy(); },
    finish(text: string, stopReason = "stop") {
      const message = { role: "assistant", content: [{ type: "text", text }], stopReason };
      emit("message_start", { message }); emit("message_update", { message }); emit("message_end", { message });
      emit("agent_end", { messages: [message] }); emit("agent_settled");
    },
  };
}

test("busy Pi accepts successive follow-ups without waiting for any answer, even with a dialog open", { timeout: 3000 }, async (t) => {
  const h = await harness(t); h.emit("ui_prompt_start");
  assert.throws(() => h.bridges.get("pi:session-entry").current(), /active Lark message/);
  for (const id of ["first", "second", "/not-a-command"]) {
    h.send({ type: "prompt", id, text: id });
    assert.deepEqual(await h.until("accepted"), { type: "accepted", id });
  }
  assert.deepEqual(h.prompts, ["first", "second", "/not-a-command"].map((text) => ({
    message: { customType: "lark", content: text, display: true, details: { history: { kind: "request" } } },
    options: { triggerTurn: true, deliverAs: "followUp" } })));
  assert.equal(h.messages.some((m) => m.type === "done"), false);
});

test("entry authorization forwards cancellation without cancelling the chat", { timeout: 3000 }, async t => {
  const h = await harness(t);
  h.send({ type: "prompt", id: "d1", text: "check", sender: { userId: "owner", chatId: "dm", chatType: "p2p" } });
  await h.until("accepted"); h.start();
  const origin = h.bridges.get("pi:session-entry").current();
  const stop = new AbortController();
  const pending = origin.authorize(stop.signal);
  const request = await h.until("request");
  assert.deepEqual(request, { type: "request", id: request.id, action: "entry", deliveryId: "d1" });
  stop.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(await h.until("cancel"), { type: "cancel", id: request.id });
  await assert.rejects(origin.authorize(stop.signal), { name: "AbortError" });
  const next = origin.authorize();
  const retry = await h.until("request");
  h.send({ type: "response", id: retry.id, ok: false, text: "Access revoked" });
  await assert.rejects(next, /Access revoked/);
  assert.equal(origin.signal.aborted, false);
  assert.equal(h.messages.filter(m => m.type === "request").length, 2);
});

test("a generic entry binds access to one input and hands off only the final output", async t => {
  const h = await harness(t);
  const entry = h.bridges.get("pi:session-entry");
  assert.throws(() => entry.current(), /active Lark message/);
  h.send({ type: "prompt", id: "d1", text: "question\n\nQuote:\nnot the user", sender: { userId: "owner", chatId: "dm", chatType: "p2p" } });
  await h.until("accepted"); h.start();
  const origin = entry.current();
  const check = origin.authorize();
  const auth = await h.until("request");
  assert.deepEqual(auth, { type: "request", id: auth.id, action: "entry", deliveryId: "d1" });
  h.send({ type: "response", id: auth.id, ok: true });
  await check;
  const deliver = origin.defer();
  const token = (await h.until("defer")).id;
  h.finish(""); await h.until("release");
  assert.deepEqual(h.messages.filter(m => m.type === "done").map(m => m.text), [""]);
  assert.throws(() => origin.defer(), /ended/);
  await assert.rejects(origin.authorize(), /ended/);
  h.emit("message_start", { message: { role: "user", content: "local" } });
  h.finish("local result");
  const probe = deliver.check(origin.signal);
  const checked = await h.until("request");
  assert.equal(checked.action, "check-return");
  assert.equal(checked.token, token);
  h.send({ type: "response", id: checked.id, ok: true });
  await probe;
  const returned = deliver("only final", new AbortController().signal);
  const result = await h.until("request");
  assert.deepEqual(result, { type: "request", action: "resume", token, text: "only final", id: result.id });
  h.send({ type: "response", id: result.id, ok: true });
  await returned;
  assert(!JSON.stringify(h.messages).includes("local result"));
  assert.equal(origin.signal.aborted, false);
  h.send({ type: "abort", id: "stop" }); await h.until("accepted");
  assert.equal(origin.signal.aborted, true);
});

test("an entrance receipt updates live progress without changing the reply", async t => {
  const h = await harness(t);
  const entry = h.bridges.get("pi:session-entry");
  const sender = { userId: "owner", chatId: "dm", chatType: "p2p" };
  h.send({ type: "prompt", id: "turn", text: "again", sender });
  await h.until("accepted"); h.start();
  const origin = entry.current();
  origin.receipt("Sent to Alice");
  assert.match((await h.until("progress")).text, /Alice/);
  h.finish("ok");
  const answer = await h.until("done");
  assert.equal(answer.text, "ok");
  assert.throws(() => origin.receipt("old"));
  h.send({ type: "prompt", id: "later", text: "different", sender });
  await h.until("accepted"); h.start();
  h.finish("later");
  assert.equal((await h.until("done")).text, "later");
});

test("a custom message cannot switch a local turn to automatic forwarding, even with old reply metadata", async t => {
  const h = await harness(t);
  for (const steer of [false, true]) {
    h.emit("message_start", { message: { role: "user", content: "local" } });
    if (steer) h.emit("message_start", { message: { role: "assistant" } });
    await h.emit("message_start", { message: { role: "custom", customType: "task", details: { larkReply: "a".repeat(32) } } });
    h.finish("private answer");
  }
  h.send({ type: "abort", id: "barrier" }); await h.until("accepted");
  assert(!h.messages.some(m => m.type === "request" || m.type === "done"));
});

test("background continuations cannot inherit a completed Lark turn", { timeout: 3000 }, async (t) => {
  const h = await harness(t);
  const entry = h.bridges.get("pi:session-entry");
  h.send({ type: "prompt", id: "first", text: "question", sender: { userId: "member", chatId: "room", chatType: "group" } }); await h.until("accepted"); h.start();
  h.emit("tool_execution_start", { toolName: "subagent" }); await h.until("progress");
  h.emit("message_end", { message: { role: "custom", customType: "subagent_result", content: "private payload" } });
  h.finish("final answer");
  assert.deepEqual(await h.until("done"), { type: "done", text: "final answer", error: false });
  h.emit("before_agent_start", { prompt: "background continuation" });
  assert.throws(() => entry.current(), /active Lark message/);
  h.finish("later answer");
  // The next accepted remote input acts as an IPC barrier.
  h.send({ type: "prompt", id: "next", text: "next question" }); await h.until("accepted"); h.start();
  h.finish("next answer"); assert.equal((await h.until("done")).text, "next answer");
  assert(!JSON.stringify(h.messages).match(/private payload|later answer/));
});

test("a custom agent follow-up takes over before settlement, including pending text", async t => {
  const h = await harness(t);
  h.send({ type: "prompt", id: "remote", text: "question" }); await h.until("accepted"); h.start();
  h.emit("message_start", { message: { role: "assistant" } });
  h.emit("message_start", { message: { role: "custom", customType: "subagent_result", content: "private input" } });
  h.emit("tool_execution_start", { toolName: "private tool" });
  h.finish("private answer");
  h.send({ type: "abort", id: "barrier" }); await h.until("accepted");
  assert(!JSON.stringify(h.messages).includes("private"));
  assert.equal(h.messages.filter(m => m.type === "done").length, 0);
});

test("successful silence is distinct from failure, truncation and abort, including during tools", async t => {
  const h = await harness(t);
  const prompt = async (id: string) => {
    h.send({ type: "prompt", id, locale: "en", text: "test" });
    await h.until("accepted"); h.start();
  };
  await prompt("silent"); h.finish(" \n ");
  assert.deepEqual(await h.until("done"), { type: "done", text: "", error: false });
  await prompt("tool-only");
  const message = { role: "assistant", stopReason: "toolUse", content: [{ type: "text", text: "draft" }] };
  h.emit("message_start", { message }); h.emit("message_end", { message });
  h.emit("tool_execution_end", { toolName: "read" });
  h.emit("agent_settled", { aborted: false });
  assert.equal((await h.until("done")).text, "");
  await prompt("literal"); h.finish("(No text reply)");
  assert.equal((await h.until("done")).text, "(No text reply)");
  await prompt("error"); h.finish("private diagnostic", "error");
  const failed = await h.until("done");
  assert.equal(failed.error, true);
  assert.match(failed.text, /failed/);
  assert.doesNotMatch(failed.text, /private/);
  await prompt("limit"); h.finish("", "length");
  assert.ok((await h.until("done")).text);
  await prompt("abort"); h.finish("", "aborted");
  assert.match((await h.until("done")).text, /stopped/);
  await prompt("tool");
  h.emit("tool_execution_start", { toolName: "read" });
  h.emit("agent_settled", { aborted: true });
  assert.match((await h.until("done")).text, /stopped/);
});

test("retry succeeds without a new input; only terminal failure is reported", async t => {
  const h = await harness(t);
  const fail = () => {
    const message = { role: "assistant", content: [], stopReason: "error" };
    h.emit("message_start", { message }); h.emit("message_end", { message });
    h.emit("agent_end", { messages: [message] });
  };
  h.send({ type: "prompt", id: "remote", text: "question" }); await h.until("accepted"); h.start();
  fail(); h.emit("agent_start"); h.finish("recovered");
  assert.equal((await h.until("done")).text, "recovered");
  h.send({ type: "prompt", id: "again", text: "question" }); await h.until("accepted"); h.start();
  fail(); h.emit("agent_settled");
  assert.equal((await h.until("done")).error, true);
});

test("custom context appended to the Lark trigger does not take over", async t => {
  const h = await harness(t);
  h.send({ type: "prompt", id: "remote", text: "question" }); await h.until("accepted");
  h.emit("before_agent_start", { messageType: "custom", message: h.prompts[0]!.message });
  h.start();
  h.emit("message_start", { message: { role: "custom", customType: "memory", content: "context" } });
  h.finish("answer");
  assert.equal((await h.until("done")).text, "answer");
});

test("a queued input closes the preceding failure before answering the new question", async t => {
  const h = await harness(t);
  h.send({ type: "prompt", id: "q1", text: "first" }); await h.until("accepted"); h.start();
  h.send({ type: "prompt", id: "q2", text: "second" }); await h.until("accepted");
  const message = { role: "assistant", stopReason: "error", content: [] };
  h.emit("message_start", { message }); h.emit("message_end", { message });
  h.start(); h.finish("second answer");
  assert.equal((await h.until("done")).error, true);
  assert.equal((await h.until("done")).text, "second answer");
});

test("length recovery and tool calls without toolUse keep the real final answer", async t => {
  const h = await harness(t);
  for (const [stopReason, tool] of [["length", false], ["length", true], ["stop", true]] as const) {
    h.send({ type: "prompt", id: stopReason + tool, text: "question" }); await h.until("accepted"); h.start();
    const message = { role: "assistant", stopReason, content: [
      { type: "text", text: "partial" }, ...(tool ? [{ type: "toolCall", name: "test" }] : []),
    ] };
    h.emit("message_start", { message }); h.emit("message_end", { message });
    h.finish("recovered");
    assert.equal((await h.until("done")).text, "recovered");
  }
  h.send({ type: "prompt", id: "end", text: "question" }); await h.until("accepted"); h.start();
  h.finish("partial", "length");
  assert.match((await h.until("done")).text, /partial.*截断/s);
});

const signed = (text: string, phase: "commentary" | "final_answer", id: string) =>
  ({ type: "text", text, textSignature: JSON.stringify({ v: 1, id, phase }) });

test("public commentary ends a bubble, not the remote turn; tools and private content never become messages", { timeout: 3000 }, async t => {
  const h = await harness(t);
  h.send({ type: "prompt", id: "work", text: "check the project" }); await h.until("accepted"); h.start();
  for (const [id, note] of [["step1", "Checked the inputs."], ["step2", "Updating the draft."]] as const) {
    const message = { role: "assistant", stopReason: "toolUse", content: [
      { type: "thinking", thinking: "private reasoning" }, signed(note, "commentary", id),
      { type: "toolCall", name: "read", arguments: { path: "private path" } },
    ] };
    h.emit("message_start", { message });
    h.emit("message_update", { message }); h.emit("message_update", { message });
    h.emit("message_end", { message });
    h.emit("tool_execution_start", { toolName: "read" });
    await h.until("progress");
    assert.equal(h.messages.filter(m => m.type === "done" && m.text === note).length, 1);
    h.emit("message_end", { message: { role: "toolResult", content: [{ type: "text", text: "private result" }] } });
    h.emit("tool_execution_end", { toolName: "read" });
    await h.until("progress");
  }
  h.finish("Here is the revised draft.");
  h.send({ type: "abort", id: "barrier" }); await h.until("accepted");
  assert.deepEqual(h.messages.filter(m => m.type === "done").map(m => m.text),
    ["Checked the inputs.", "Updating the draft.", "Here is the revised draft."]);
  assert(!JSON.stringify(h.messages).includes("private"));
});

test("only explicit commentary persists across tools; mixed final blocks stay separate and local steering stays private", async t => {
  const h = await harness(t);
  h.send({ type: "prompt", id: "p", text: "start" }); await h.until("accepted"); h.start();
  const complete = (content: any[], stopReason = "toolUse") => {
    const message = { role: "assistant", stopReason, content };
    h.emit("message_start", { message }); h.emit("message_end", { message });
  };
  for (const textSignature of [undefined, "legacy", "{bad json", '{"phase":"commentary"}']) {
    complete([{ type: "text", text: "not a milestone", textSignature }]);
  }
  complete([signed("   ", "commentary", "empty")]);
  complete([signed("First update", "commentary", "a"), signed("Next update", "commentary", "b"),
    signed("Summary", "final_answer", "c")], "stop");
  h.emit("agent_settled");
  h.emit("message_start", { message: { role: "user", content: "take over" } });
  complete([signed("private local note", "commentary", "local")]);
  h.send({ type: "abort", id: "barrier" }); await h.until("accepted");
  assert.deepEqual(h.messages.filter(m => m.type === "done").map(m => m.text), ["First update", "Next update", "Summary"]);
  assert(!JSON.stringify(h.messages).includes("private local note"));
});

test("a queued Lark input cannot forward the active local reply", { timeout: 3000 }, async (t) => {
  const h = await harness(t);
  h.emit("message_start", { message: { role: "user", content: "local question" } });
  h.send({ type: "prompt", id: "remote", text: "from Lark" }); await h.until("accepted");
  h.finish("private local reply");
  h.start(); h.finish("Lark reply");
  assert.equal((await h.until("done")).text, "Lark reply");
  assert(!JSON.stringify(h.messages).includes("private local reply"));
});

test("a queued local input cannot suppress the active Lark reply", { timeout: 3000 }, async (t) => {
  const h = await harness(t);
  h.send({ type: "prompt", id: "remote", text: "from Lark" }); await h.until("accepted"); h.start();
  h.emit("input", { source: "interactive", text: "queued local question", streamingBehavior: "followUp" });
  h.finish("Lark reply");
  assert.equal((await h.until("done")).text, "Lark reply");
  h.emit("message_start", { message: { role: "user", content: "queued local question" } });
  h.finish("private local reply");
  h.send({ type: "abort", id: "barrier" }); await h.until("accepted");
  assert(!JSON.stringify(h.messages).includes("private local reply"));
  assert.equal(h.messages.filter((m) => m.type === "done").length, 1);
});

test("worker progress follows the prompt locale without translating the reply", { timeout: 3000 }, async t => {
  const h = await harness(t);
  for (const locale of [undefined, "en", "zh"]) {
    h.send({ type: "prompt", id: locale ?? "first", locale, text: "问题" });
    await h.until("accepted"); h.start();
    h.emit("tool_execution_start", { toolName: "read" });
    assert.match((await h.until("progress")).text, locale === "en" ? /Running.*read/ : /工具.*read/);
    h.finish("Working… 原文");
    assert.equal((await h.until("done")).text, "Working… 原文");
  }
});

test("local steering closes remote progress without forwarding local output or tool bodies", { timeout: 3000 }, async (t) => {
  const h = await harness(t);
  h.send({ type: "prompt", id: "remote", text: "from Lark" }); await h.until("accepted"); h.start();
  h.emit("tool_execution_start", { toolName: "read" }); await h.until("progress");
  h.emit("message_start", { message: { role: "user", content: "local steering" } });
  assert.match((await h.until("done")).text, /未完成/);
  h.emit("message_end", { message: { role: "toolResult", content: "secret tool body" } });
  h.emit("message_update", { message: { role: "assistant", content: [{ type: "thinking", thinking: "secret thought" }] } });
  h.finish("private local reply");
  h.send({ type: "abort", id: "barrier" }); await h.until("accepted");
  assert(!JSON.stringify(h.messages).match(/private|secret/));
});

for (const brand of [undefined, "feishu", "lark"]) {
  test(`worker status shows ${brand ?? "default"} brand and is cleared on shutdown`, async (t) => {
    const h = await harness(t, { brand });
    assert.equal(h.statuses.get("lark"), brand === "feishu" ? "🐣 Feishu" : "🐣 Lark");
    h.emit("session_shutdown");
    assert.equal(h.statuses.get("lark"), undefined);
  });
}

test("abort is chat-scoped and acknowledged separately from assistant output", { timeout: 3000 }, async (t) => {
  const h = await harness(t); h.send({ type: "prompt", id: "p", text: "hi" }); await h.until("accepted"); h.start();
  h.send({ type: "abort", id: "stop" });
  assert.deepEqual(await h.until("accepted"), { type: "accepted", id: "stop" });
  assert.equal(h.aborts, 1);
  h.finish("partial", "aborted"); assert.match((await h.until("done")).text, /停止/);
  h.send({ type: "prompt", id: "next", text: "next" }); await h.until("accepted");
  assert.equal(h.prompts.length, 2); assert.equal(h.shutdowns, 0);
});

test("handoff failures are rejected once without exposing errors or auto-retrying", { timeout: 3000 }, async (t) => {
  const h = await harness(t, { fail: true }); h.send({ type: "prompt", id: "p", text: "hi" });
  assert.deepEqual(await h.next(), { type: "rejected", id: "p" });
  assert.equal(h.prompts.length, 1);
});

test("long idle periods do not close the bridge", { timeout: 3000 }, async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 1_000 });
  const h = await harness(t); h.send({ type: "prompt", id: "p", text: "hi" }); await h.until("accepted"); h.start();
  h.finish("answer"); await h.until("done");
  t.mock.timers.tick(24 * 60 * 60_000);
  h.send({ type: "prompt", id: "next", text: "tomorrow" }); await h.until("accepted");
  assert.equal(h.shutdowns, 0); assert.equal(h.aborts, 0);
});

test("group follow-ups retain their individual senders and cannot choose a push destination", async (t) => {
  const h = await harness(t);
  assert(!h.tools.has("lark_push_target"));
  for (const userId of ["ou_one", "ou_two"]) {
    h.send({ type: "prompt", id: userId, text: "hello", sender: { userId, chatType: "group", chatId: "oc_shared" } });
    await h.until("accepted");
  }
  assert.deepEqual(h.prompts.map(({ message }) => message.content), ["ou_one", "ou_two"].map(userId =>
    `来自 \`${userId}\` · 群聊 \`oc_shared\`\n\nhello`));
});

test("bot management uses the active remote turn only and forwards only the operation", { timeout: 3000 }, async t => {
  const h = await harness(t), tool = h.tools.get("lark_manage");
  for (const operation of ["target-status", "help", "set-here", "stop-here", "clear-target",
    "allow-user", "deny-user", "allow-group", "deny-group"]) {
    assert(Check(tool.parameters, { operation }), operation);
    assert(!Check(tool.parameters, { operation, confirmed: true, chatId: "oc_elsewhere" }));
  }
  assert(!Check(tool.parameters, { operation: "unknown" }));
  const propose = () => tool.execute("call", { operation: "set-here", senderId: "ou_admin", chatId: "oc_wrong", deliveryId: "other" });
  await assert.rejects(propose);
  for (const id of ["first", "other"]) {
    h.send({ type: "prompt", id, sender: { userId: "ou_" + id, chatType: "group", chatId: "oc_here" }, text: "以后通知发到这个群" });
    await h.until("accepted");
  }
  h.start(0);
  const pending = propose(), request = await h.until("request");
  assert.deepEqual(request, { type: "request", id: request.id, action: "manage", operation: "set-here", deliveryId: "first" });
  h.send({ type: "response", id: request.id, ok: false, text: "Administrator changed" });
  await assert.rejects(pending, /Administrator changed/);
  h.finish("ok");
  await assert.rejects(propose);
});

test("workers do not inject chat identity system prompts", async (t) => {
  const old = process.env.PI_LARK_GROUP_CHAT_ID;
  process.env.PI_LARK_GROUP_CHAT_ID = "oc_group";
  try {
    const h = await harness(t);
    assert.equal(h.emit("before_agent_start", { systemPrompt: "base" }), undefined);
  } finally {
    if (old === undefined) delete process.env.PI_LARK_GROUP_CHAT_ID;
    else process.env.PI_LARK_GROUP_CHAT_ID = old;
  }
});

test("workspace tool only acts in remote turns and binds queued senders, not model input", async t => {
  const h = await harness(t), tool = h.tools.get("lark");
  const args = { args: ["docs", "--help"], senderId: "ou_admin" };
  await assert.rejects(tool.execute("id", args), /current Lark/);
  for (const userId of ["ou_one", "ou_two"]) {
    h.send({ type: "prompt", id: "delivery-" + userId, text: "hi", sender: { userId, chatId: "oc_g", chatType: "group" } });
    await h.until("accepted");
  }
  h.start(0);
  const abort = new AbortController();
  const pending = tool.execute("id", args, abort.signal);
  const request = await h.until("request");
  assert.equal(request.deliveryId, "delivery-ou_one");
  assert.equal(request.senderId, undefined);
  assert.equal(request.action, "workspace");
  abort.abort();
  await assert.rejects(pending, /Interrupted/);
  assert.deepEqual(await h.until("cancel"), { type: "cancel", id: request.id });
  h.emit("message_start", { message: { role: "user", content: "local" } });
  await assert.rejects(tool.execute("id", args), /current Lark/);
});

test("lark_reply combines text and files with no recipient; chat answers cannot double-send", { timeout: 3000 }, async t => {
  const h = await harness(t), tool = h.tools.get("lark_reply");
  assert.ok(tool); assert(!h.tools.has("lark_send_file"));
  for (const invalid of [{}, { name: "x" }, { text: " " }, { text: "好".repeat(4001) }, { path: "" }, { text: "hi", name: "f" }])
    await assert.rejects(tool.execute("id", invalid));
  h.send({ type: "prompt", id: "d", text: "report", sender: { userId: "owner", chatId: "dm", chatType: "p2p" } });
  await h.until("accepted"); h.start();
  await assert.rejects(tool.execute("id", { text: "manual" }), /automatic/);
  await assert.rejects(tool.execute("id", { text: "manual", path: "report" }), /automatic/);
  const file = tool.execute("id", { path: "report" });
  const request = await h.until("request");
  assert.deepEqual(request, { type: "request", action: "reply", deliveryId: "d", path: "report", id: request.id });
  h.send({ type: "response", id: request.id, ok: true, text: "File sent" });
  assert.match(JSON.stringify(await file), /File sent/);
  h.finish("auto"); await h.until("release");
  for (const body of [{ text: "later" }, { text: "done", path: "report", name: "report.pdf" }]) {
    h.emit("message_start", { message: { role: "custom", customType: "task" } });
    const pending = tool.execute("id", { ...body, chatId: "not-a-destination" });
    const call = await h.until("request");
    assert.deepEqual(call, { type: "request", action: "reply", id: call.id, ...body });
    h.send({ type: "response", id: call.id, ok: true, text: "sent" });
    await pending;
    h.finish("not for automatic forwarding");
  }
  h.send({ type: "abort", id: "barrier" }); await h.until("accepted");
  assert.deepEqual(h.messages.filter(m => m.type === "done").map(m => m.text), ["auto"]);
  assert.equal(h.messages.filter(m => m.type === "request").length, 3);
});

test("file delivery reports its outcome to the tool, not as an automatic text reply", async t => {
  const h = await harness(t);
  for (const ok of [true, false]) {
    h.send({ type: "prompt", id: String(ok), text: "just the file", sender: {userId: "me", chatId: "dm"} });
    await h.until("accepted"); h.start();
    const send = h.tools.get("lark_reply").execute("x", { path: "report.pdf" });
    const call = await h.until("request");
    h.send({ type: "response", id: call.id, ok, text: ok ? "File sent" : "Unknown" });
    if (ok) assert.match(JSON.stringify(await send), /File sent/);
    else await assert.rejects(send, /Unknown/);
    h.finish("");
    assert.deepEqual(await h.until("done"), { type: "done", text: "", error: false });
  }
});

test("explicit local replies send without a dialog and do not mirror the turn", { timeout: 3000 }, async t => {
  const h = await harness(t), tool = h.tools.get("lark_reply");
  h.emit("message_start", { message: { role: "user", content: "Send the report" } });
  const message = { text: "Report ready", path: "report.pdf" };
  const pending = tool.execute("id", message);
  const call = await h.until("request");
  assert.deepEqual(call, { type: "request", action: "reply", id: call.id, ...message });
  h.send({ type: "response", id: call.id, ok: false, text: "Delivery uncertain" });
  await assert.rejects(pending, /Delivery uncertain/);
  h.finish("private answer");
  h.send({ type: "abort", id: "barrier" }); await h.until("accepted");
  assert.equal(h.messages.filter(m => m.type === "request").length, 1);
  assert(!h.messages.some(m => m.type === "text" || m.type === "done"));
});

test("push tools use controller IPC and do not carry chat credentials", { timeout: 3000 }, async (t) => {
  const h = await harness(t);
  await assert.rejects(h.tools.get("lark_push").execute("call", { text: " " }), /empty/i);
  await assert.rejects(h.tools.get("lark_push").execute("call", { text: "x".repeat(64_001) }), /too long/);
  const result = h.tools.get("lark_push").execute("call", { text: "notice" });
  const request = await h.until("request");
  assert.equal(request.action, "push"); assert.equal(request.text, "notice");
  h.send({ type: "response", id: request.id, ok: true, text: "sent" });
  assert.match(JSON.stringify(await result), /sent/);
});
