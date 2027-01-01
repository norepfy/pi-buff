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
  const events = new Map<string, Function>();
  function publish(name: string, data: object) {
    const offer = { ctx: context, ...data };
    events.get(name)?.(offer);
    return offer as any;
  }
  const prompts: { message: any; options: any }[] = [];
  const statuses = new Map<string, string | undefined>();
  let aborts = 0, shutdowns = 0;
  const context = { isIdle: () => false, hasPendingMessages: () => true,
    abort() { aborts++; }, shutdown() { shutdowns++; },
    ui: { select() { assert.fail("Unexpected local dialog"); }, notify() {}, setStatus(key: string, text?: string) { statuses.set(key, text); }, theme: { fg: () => { throw new Error("status must not use theme colors"); } } } };
  const emit = (name: string, event: unknown = {}) => handlers.get(name)?.(event, context);
  const tools = new Map<string, any>();
  workerExtension({ on(name: string, handler: Function) { handlers.set(name, handler); },
    events: { emit(name: string, data: unknown) { bridges.set(name, data); }, on(name: string, fn: Function) { events.set(name, fn); } },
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
  return { messages, prompts, tools, statuses, next, until, emit, bridges, publish,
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

test("a dialog does not grant authority or consume a correction before tools finish", { timeout: 3000 }, async t => {
  const h = await harness(t);
  h.emit("agent_start");
  h.emit("ui_prompt_start");
  const sender = { userId: "ou_one", chatId: "oc_dm", chatType: "p2p" };
  h.send({ type: "prompt", id: "adjust", sender, text: "Use the revised draft" });
  await h.until("accepted");
  assert.equal(h.prompts.length, 0);
  assert.throws(() => h.bridges.get("pi:session-entry").current(), /active Lark message/);
  const boundary = h.emit("turn_end", { message: { role: "assistant", stopReason: "toolUse" } });
  const check = await h.until("request");
  assert.equal(check.deliveryId, "adjust");
  h.send({ type: "response", id: check.id, ok: true });
  await boundary;
  assert.equal(h.prompts.length, 1);
  assert.match(h.prompts[0]!.message.content, /Use the revised draft$/);
  assert.equal(h.prompts[0]!.options.deliverAs, "steer");
  assert.equal(h.aborts, 0);
  assert.equal(h.messages.some(m => m.type === "done"), false);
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

test("a generic entry binds access to one input and never forwards local output", async t => {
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
  assert.equal("defer" in origin, false);
  h.finish(""); await h.until("release");
  assert.deepEqual(h.messages.filter(m => m.type === "done").map(m => m.text), [""]);
  await assert.rejects(origin.authorize(), /ended/);
  h.emit("message_start", { message: { role: "user", content: "local" } });
  h.finish("local result");
  assert(!JSON.stringify(h.messages).includes("local result"));
  assert.equal(origin.signal.aborted, false);
  h.send({ type: "abort", id: "stop" }); await h.until("accepted");
  assert.equal(origin.signal.aborted, true);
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
    assert.match((await h.until("progress")).text, locale === "en" ? /Running.*read/ : /运行.*read/);
    h.emit("tool_execution_end", { toolName: "read", isError: false });
    assert.match((await h.until("progress")).text, locale === "en" ? /Finished.*read/ : /完成.*read/);
    h.finish("Working… 原文");
    assert.equal((await h.until("done")).text, "Working… 原文");
  }
});

test("local steering does not forward local output or tool bodies", { timeout: 3000 }, async (t) => {
  const h = await harness(t);
  h.send({ type: "prompt", id: "remote", text: "from Lark" }); await h.until("accepted"); h.start();
  h.emit("tool_execution_start", { toolName: "read" }); await h.until("progress");
  h.emit("message_start", { message: { role: "user", content: "local steering" } });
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
  for (const operation of ["help", "allow-user", "deny-user", "allow-group", "deny-group"]) {
    assert(Check(tool.parameters, { operation }), operation);
    assert(!Check(tool.parameters, { operation, confirmed: true, chatId: "oc_elsewhere" }));
  }
  for (const removed of ["target-status", "set-here", "stop-here", "clear-target", "unknown"]) {
    assert(!Check(tool.parameters, { operation: removed }), removed);
  }
  const propose = () => tool.execute("call", { operation: "allow-group", senderId: "ou_admin", chatId: "oc_wrong", deliveryId: "other" });
  await assert.rejects(propose);
  for (const id of ["first", "other"]) {
    h.send({ type: "prompt", id, sender: { userId: "ou_" + id, chatType: "group", chatId: "oc_here" }, text: "允许本群使用你" });
    await h.until("accepted");
  }
  h.start(0);
  const pending = propose(), request = await h.until("request");
  assert.deepEqual(request, { type: "request", id: request.id, action: "manage", operation: "allow-group", deliveryId: "first" });
  h.send({ type: "response", id: request.id, ok: false, text: "Administrator changed" });
  await assert.rejects(pending, /Administrator changed/);
  h.finish("ok");
  await assert.rejects(propose);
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

test("lark_send is the only outbound tool; deduplicates DM oc_/ou_ and group oc_ while allowing DM from group, media, and other targets", { timeout: 3000 }, async t => {
  const h = await harness(t), tool = h.tools.get("lark_send");
  assert.ok(tool);
  assert(!h.tools.has("lark_reply"));
  assert(!h.tools.has("lark_push"));
  assert(!h.tools.has("lark_send_file"));
  for (const invalid of [{ to: "bad", text: "hi" }, { to: "oc_dm" }, { to: "oc_dm", name: "x" }, { to: "oc_dm", text: " " }, { to: "oc_dm", path: "" }])
    await assert.rejects(tool.execute("id", invalid));
  // DM turn: both chatId (oc_dm) and equivalent userId (ou_owner) are blocked for text.
  h.send({ type: "prompt", id: "d", text: "report", sender: { userId: "ou_owner", chatId: "oc_dm", chatType: "p2p" } });
  await h.until("accepted"); h.start();
  await assert.rejects(tool.execute("id", { to: "oc_dm", text: "manual" }), /automatic/);
  await assert.rejects(tool.execute("id", { to: "ou_owner", text: "manual" }), /automatic/);
  await assert.rejects(tool.execute("id", { to: "oc_dm", text: "manual", path: "report" }), /automatic/);
  await assert.rejects(tool.execute("id", { to: "ou_owner", text: "manual", path: "report" }), /automatic/);
  // Media to the originating DM IS allowed.
  const file = tool.execute("id", { to: "oc_dm", path: "report" });
  const request = await h.until("request");
  assert.deepEqual(request, { type: "request", action: "send", deliveryId: "d", to: "oc_dm", path: "report", id: request.id });
  h.send({ type: "response", id: request.id, ok: true, text: "File sent" });
  assert.match(JSON.stringify(await file), /File sent/);
  // Text to a DIFFERENT explicit destination IS allowed during a bound DM turn.
  const other = tool.execute("id", { to: "oc_other", text: "summary" });
  const otherReq = await h.until("request");
  assert.deepEqual(otherReq, { type: "request", action: "send", deliveryId: "d", to: "oc_other", text: "summary", id: otherReq.id });
  h.send({ type: "response", id: otherReq.id, ok: true, text: "Sent" });
  assert.match(JSON.stringify(await other), /Sent/);
  // Background task registered during a bound turn carries only source deliveryId (no defer/token/job-send).
  const register = h.publish("pi:background-launch", {}).register;
  register("first", "receipt");
  h.finish("auto"); await h.until("release");
  // Bound background event uses the ordinary "send" action with source deliveryId (and is repeatable, not one-shot).
  const details = { keys: ["first"] };
  h.publish("pi:background-events", { details, ids: ["first"], launch: "receipt" });
  h.emit("message_start", { message: { role: "custom", customType: "task", details } });
  const bg = tool.execute("id", { to: "oc_dm", text: "later" });
  const bgReq = await h.until("request");
  assert.deepEqual(bgReq, { type: "request", action: "send", deliveryId: "d", to: "oc_dm", text: "later", id: bgReq.id });
  h.send({ type: "response", id: bgReq.id, ok: true, text: "sent" });
  await bg;
  h.finish("not for automatic forwarding");
  // Unregistered background / peer / independent event uses ordinary "send" with NO deliveryId and NO token.
  h.emit("message_start", { message: { role: "custom", customType: "peer-event", details: { from: "peer" } } });
  const indep = tool.execute("id", { to: "ou_bob", text: "hello from background" });
  const indepReq = await h.until("request");
  assert.deepEqual(indepReq, { type: "request", action: "send", to: "ou_bob", text: "hello from background", id: indepReq.id });
  h.send({ type: "response", id: indepReq.id, ok: true, text: "sent" });
  await indep;
  h.finish("private background answer");
  // Group turn: group chatId is blocked for text, but DM (ou_alice) to the group sender IS allowed.
  h.send({ type: "prompt", id: "g", text: "dm me", sender: { userId: "ou_alice", chatId: "oc_group", chatType: "group" } });
  await h.until("accepted"); h.start();
  await assert.rejects(tool.execute("id", { to: "oc_group", text: "dup" }), /automatic/);
  const dmFromGroup = tool.execute("id", { to: "ou_alice", text: "private reply" });
  const dmReq = await h.until("request");
  assert.deepEqual(dmReq, { type: "request", action: "send", deliveryId: "g", to: "ou_alice", text: "private reply", id: dmReq.id });
  h.send({ type: "response", id: dmReq.id, ok: true, text: "sent" });
  await dmFromGroup;
  h.finish("sent you a DM");
  h.send({ type: "abort", id: "barrier" }); await h.until("accepted");
  assert.deepEqual(h.messages.filter(m => m.type === "done").map(m => m.text), ["auto", "sent you a DM"]);
  assert.equal(h.messages.some(m => m.action === "job-send" || m.type === "defer" || m.type === "discard"), false);
  assert.equal(h.messages.filter(m => m.type === "request").length, 5);
});

test("bound background timer uses ordinary send without one-shot tokens and survives /stop", async t => {
  const h = await harness(t), tool = h.tools.get("lark_send");
  h.send({ type: "prompt", id: "d", text: "watch", sender: { userId: "owner", chatId: "oc_dm", chatType: "p2p" } });
  await h.until("accepted"); h.start();
  let live = true;
  h.publish("pi:background-launch", {}).register("timer", "receipt", () => live);
  h.finish("auto"); await h.until("release");
  h.send({ type: "abort", id: "stop" }); await h.until("accepted");
  function start() {
    const details = {};
    h.publish("pi:background-events", { details, ids: ["timer"], launch: "receipt", tick: Date.now() });
    h.emit("message_start", { message: { role: "custom", customType: "task", details } });
  }
  start();
  const first = tool.execute("id", { to: "oc_dm", text: "tick 1" });
  const call1 = await h.until("request");
  assert.deepEqual(call1, { type: "request", action: "send", deliveryId: "d", to: "oc_dm", text: "tick 1", id: call1.id });
  h.send({ type: "response", id: call1.id, ok: true, text: "sent" });
  await first;
  h.finish("private");
  start();
  const second = tool.execute("id", { to: "oc_dm", text: "tick 2" });
  const call2 = await h.until("request");
  assert.deepEqual(call2, { type: "request", action: "send", deliveryId: "d", to: "oc_dm", text: "tick 2", id: call2.id });
  h.send({ type: "response", id: call2.id, ok: true, text: "sent" });
  await second;
  h.finish("private");
  assert.equal(h.messages.some(m => m.type === "defer" || m.type === "discard" || m.action === "job-send"), false);
  assert.equal(h.messages.filter(m => m.type === "request").length, 2);
});

test("file delivery reports its outcome to the tool, not as an automatic text reply", async t => {
  const h = await harness(t);
  for (const ok of [true, false]) {
    h.send({ type: "prompt", id: String(ok), text: "just the file", sender: {userId: "me", chatId: "oc_dm"} });
    await h.until("accepted"); h.start();
    const send = h.tools.get("lark_send").execute("x", { to: "oc_dm", path: "report.pdf" });
    const call = await h.until("request");
    h.send({ type: "response", id: call.id, ok, text: ok ? "File sent" : "Unknown" });
    if (ok) assert.match(JSON.stringify(await send), /File sent/);
    else await assert.rejects(send, /Unknown/);
    h.finish("");
    assert.deepEqual(await h.until("done"), { type: "done", text: "", error: false });
  }
});

test("explicit local sends work without a dialog and do not mirror the turn", { timeout: 3000 }, async t => {
  const h = await harness(t), tool = h.tools.get("lark_send");
  h.emit("message_start", { message: { role: "user", content: "Send the report" } });
  const message = { to: "oc_team", text: "Report ready", path: "report.pdf" };
  const pending = tool.execute("id", message);
  const call = await h.until("request");
  assert.deepEqual(call, { type: "request", action: "send", id: call.id, ...message });
  h.send({ type: "response", id: call.id, ok: false, text: "Delivery uncertain" });
  await assert.rejects(pending, /Delivery uncertain/);
  h.finish("private answer");
  h.send({ type: "abort", id: "barrier" }); await h.until("accepted");
  assert.equal(h.messages.filter(m => m.type === "request").length, 1);
  assert(!h.messages.some(m => m.type === "text" || m.type === "done"));
});

test("lark_send validates targets and text limits before IPC and carries no credentials", { timeout: 3000 }, async (t) => {
  const h = await harness(t);
  h.emit("message_start", { message: { role: "user", content: "send notice" } });
  await assert.rejects(h.tools.get("lark_send").execute("call", { to: "oc_team", text: " " }), /nonempty/i);
  await assert.rejects(h.tools.get("lark_send").execute("call", { to: "oc_team", text: "x".repeat(64_001) }), /at most 64000/);
  const result = h.tools.get("lark_send").execute("call", { to: "ou_bob", text: "notice" });
  const request = await h.until("request");
  assert.equal(request.action, "send"); assert.equal(request.to, "ou_bob"); assert.equal(request.text, "notice");
  h.send({ type: "response", id: request.id, ok: true, text: "sent" });
  assert.match(JSON.stringify(await result), /sent/);
});
