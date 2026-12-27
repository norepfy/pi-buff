// Real Pi sessions and SQLite mailboxes. Only model responses and the poll clock are scripted.
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall as call } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import peer from "../../../packages/pi-peer/extensions/index.ts";

const tool = (name, args) => () => reply(call(name, args), { stopReason: "toolUse" });
const request = (name, text) => tool("peer", { op: "ask", name, text });
const ask = request("reviewer", "Review the patch.");
const submitted = "no further work until the review arrives.";
const inputs = ctx => ctx.messages.filter(m => m.role === "user" && m.content[0]?.text?.startsWith("[peer]"))
  .flatMap(m => m.content[0].text.split("\n").slice(1).map(line => JSON.parse(line)));
const incoming = ctx => inputs(ctx).at(-1);
const save = ctx => {
  const answer = incoming(ctx);
  return tool("write", { path: "verdict", content: answer.text })();
};

async function lab(t) {
  const root = mkdtempSync(join(tmpdir(), "peer-session-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  const sessions = [];
  t.after(async () => {
    for (const s of sessions) {
      await s.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      s.dispose();
    }
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(root, { force: true, recursive: true });
  });
  return async (name, script, extensions = [peer], file) => {
    const dir = mkdtempSync(join(root, "client-"));
    const manager = file ? SessionManager.open(file) : SessionManager.create(dir, dir);
    const fake = createFauxCore({});
    let poll, notice, alias;
    const calls = [], warnings = [];
    fake.setResponses(script.map(step => ctx => {
      calls.push({ messages: ctx.messages });
      return typeof step === "function" ? step(ctx) : reply(step);
    }));
    const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
    const resourceLoader = new DefaultResourceLoader({
      cwd: dir, agentDir: dir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true,
      noThemes: true, noContextFiles: true, extensionFactories: extensions,
    });
    await resourceLoader.reload();
    assert.deepEqual(resourceLoader.getExtensions().errors, []);
    const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
    await modelRuntime.setRuntimeApiKey("openai", "test");
    modelRuntime.streamSimple = fake.streamSimple;
    const { session } = await createAgentSession({
      cwd: dir, modelRuntime, model: modelRuntime.getModel("openai", "gpt-4o"), thinkingLevel: "low",
      resourceLoader, settingsManager, sessionManager: manager, tools: ["peer", "write"],
    });
    sessions.push(session);
    const send = async text => { await session.prompt(text); await session.waitForIdle(); };
    const clock = t.mock.method(globalThis, "setInterval", fn => { poll = fn; return { unref() {} }; });
    try {
      await session.bindExtensions({ mode: "tui",
        uiContext: {
          getEditorText: () => "", notify(v, level) { notice = v; if (level === "warning") warnings.push(v); },
          setStatus(k, v) { if (k === "pi-peer") alias = v; },
        },
      });
      if (name) await send("/peer name " + name);
    } finally { clock.mock.restore(); }
    assert.ok(poll, "peer listener started");
    return { session, send, calls, dir, warnings, alias: () => alias, notice: () => notice,
      poll, receive: async () => { poll(); await session.waitForIdle(); } };
  };
}

test("resume reclaims the last alias or warns once and stays unnamed until a new resume", async t => {
  const client = await lab(t);
  const quit = c => c.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  const original = await client("main", ["saved"]);
  await original.send("persist this session");
  await original.send("/peer name Alice");
  const file = original.session.sessionManager.getSessionFile();
  await original.session.reload();
  assert.match(original.alias(), /Alice/);
  await quit(original);

  const resume = () => client(undefined, [], [peer], file);
  const free = await resume();
  assert.match(free.alias(), /Alice/);
  assert.deepEqual(free.warnings, []);
  await quit(free);

  const replacement = await client("alice", []);
  const old = await resume();
  assert.equal(old.alias(), undefined);
  const conflicts = () => old.warnings.filter(w => w.includes("Alice"));
  assert.equal(conflicts().length, 1);
  assert.match(conflicts()[0], /anonymous|unnamed/i);
  await old.send("/peer");
  assert.equal(old.notice(), "alice");
  await old.session.reload();
  assert.equal(conflicts().length, 1);
  await replacement.send("/peer leave");
  await old.session.reload();
  assert.equal(old.alias(), undefined);
  await quit(old);

  const again = await resume();
  assert.match(again.alias(), /Alice/);
  await again.send("/peer leave");
  await quit(again);
  assert.equal((await resume()).alias(), undefined);
});

test("a review arrives as ordinary input and the agent saves the verdict", async t => {
  const client = await lab(t);
  const b = await client("reviewer", ["retain 817ab"]);
  const a = await client("requester", [ask, submitted, save, "Saved."]);
  await a.send("Ask reviewer and save its verdict");
  assert.equal(a.calls.length, 2);
  assert.ok(!existsSync(join(a.dir, "verdict")));
  await b.receive();
  await a.receive();
  assert.equal(readFileSync(join(a.dir, "verdict"), "utf8"), "retain 817ab");
  assert.equal(a.calls.length, 4);
  await b.receive();
  assert.equal(b.calls.length, 1);
});

// Make Pi defer the poll until another command has started a run. The
// peer input will be consumed as a follow-up, not as that run's trigger.
function atSettlement(user = false) {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const extension = pi => {
    pi.on("agent_settled", () => { entered.resolve(); return release.promise; });
    pi.registerCommand("notice", { handler() {
      if (user) pi.sendUserMessage("Any news?");
      else pi.sendMessage({ customType: "notice", display: false, content: "Unrelated" }, { triggerTurn: true });
    } });
  };
  async function queue(a, prepare, deliver = a.poll) {
    const launch = a.send("Review privately and save the verdict");
    await entered.promise;
    try {
      await prepare();
      await a.session.prompt("/notice");
      await deliver();
    } finally {
      release.resolve();
      await launch;
      await a.session.waitForIdle();
    }
  }
  return { extension, queue };
}

test("a review queued behind another notification at settlement still completes delivery", { timeout: 5000 }, async t => {
  const client = await lab(t);
  const { extension, queue } = atSettlement();
  const b = await client("reviewer", ["queued verdict"]);
  const a = await client("requester", [ask, submitted, "Unrelated notice", save, "Saved."],
    [peer, extension]);
  await queue(a, b.receive);
  assert.equal(readFileSync(join(a.dir, "verdict"), "utf8"), "queued verdict");
  assert.equal(a.calls.length, 5);
});

for (const order of ["separate", "review first", "question first"]) {
  test("a visitor never receives a private review: " + order, { timeout: 5000 }, async t => {
    const client = await lab(t);
    const { extension, queue } = atSettlement();
    let deliver;
    const provider = pi => {
      deliver = () => pi.sendMessage({ customType: "review", display: false, content: "Private result" },
        { triggerTurn: true, deliverAs: "followUp" });
    };
    const b = await client("visitor", [request("requester", "Public status?"), "Asked", "Noted"]);
    const answers = order === "separate" ? ["Read review", "Public reply"] : ["Public + private"];
    const a = await client("requester", [tool("write", { path: "job", content: "review" }), submitted,
      "Read notice", ...answers], [peer, extension, provider]);
    if (order !== "separate") a.session.setFollowUpMode("all");
    await queue(a, () => b.send("Ask requester"), () => {
      if (order !== "question first") deliver();
      a.poll();
      if (order === "question first") deliver();
    });
    await b.receive();
    const result = incoming(b.calls.at(-1));
    if (order === "separate") {
      assert.equal(result.text, "Public reply");
    } else {
      assert.equal(result.kind, "interrupted");
      assert.ok(!result.text);
    }
  });
}

test("a custom follow-up cannot enable a new ask while processing a peer reply", async t => {
  const client = await lab(t);
  let notify;
  const ext = pi => { notify = () => pi.sendMessage({ customType: "notice", display: false, content: "Other" },
    { triggerTurn: true, deliverAs: "followUp" }); };
  const b = await client("reviewer", ["done", "second"]);
  const a = await client("requester", [ask, submitted, () => { notify(); return reply("Reading"); },
    ask, "No second ask.", ask, "Requested"], [peer, ext]);
  await a.send("Review once");
  await b.receive();
  await a.receive();
  await b.receive();
  assert.equal(b.calls.length, 1);
  assert.ok(a.session.messages.findLast(m => m.role === "toolResult").isError);
  await a.send("Now ask again");
  await b.receive();
  assert.equal(b.calls.length, 2);
});

test("a managed rebind without an offer cannot send from a local prompt", async t => {
  const client = await lab(t);
  const b = await client("reviewer", ["unexpected"]);
  let offer = true;
  const provider = pi => pi.on("session_start", (_, ctx) => {
    if (offer) pi.events.emit("pi:session-entry", { ctx, current() { throw Error("No remote input"); } });
  });
  const previous = process.env.PI_SESSION_ENTRY;
  process.env.PI_SESSION_ENTRY = "managed";
  let a;
  try { a = await client("requester", [ask, submitted], [peer, provider]); }
  finally {
    if (previous === undefined) delete process.env.PI_SESSION_ENTRY;
    else process.env.PI_SESSION_ENTRY = previous;
  }
  offer = false;
  await a.session.bindExtensions({ mode: "tui" });
  await a.send("local input");
  await b.receive();
  assert.equal(b.calls.length, 0);
});

test("rebinding the same live Pi session during delivery preserves the return route", async t => {
  const client = await lab(t);
  let alias;
  const rebind = pi => pi.on("before_agent_start", async (event, ctx) => {
    if (event.message?.customType === "peer") await a.session.bindExtensions({ uiContext: {
      ...ctx.ui, setStatus(k, v) { if (k === "pi-peer") alias = v; },
    } });
  });
  const b = await client("reviewer", ["still valid"]);
  const a = await client("requester", [ask, submitted, save, "Saved."], [rebind, peer]);
  await a.send("Save the review");
  await b.receive();
  await a.receive();
  assert.equal(readFileSync(join(a.dir, "verdict"), "utf8"), "still valid");
  assert.ok(alias.includes("requester"));
});

for (const reviewFirst of [true, false]) {
  test("a queued question gets its own answer, review first: " + reviewFirst, async t => {
    const client = await lab(t);
    const b = await client("reviewer", ["private verdict"]);
    const c = await client("visitor", [request("requester", "What time?"), "Asked", "Noted"]);
    const review = [save, "Saved."];
    const a = await client("requester", [ask, submitted, ...(reviewFirst ? [...review, "Noon"] : ["Noon", ...review])]);
    await a.send("Save the private review");
    if (reviewFirst) await b.receive();
    await c.send("Ask the time");
    if (!reviewFirst) await b.receive();
    await a.receive();
    await a.receive();
    await c.receive();
    assert.equal(readFileSync(join(a.dir, "verdict"), "utf8"), "private verdict");
    assert.deepEqual(inputs(c.calls.at(-1)).map(r => r.text), ["Noon"]);
    assert.equal(a.calls.length, 5);
  });
}

test("progress and a clarification leave the review open until the matching answer", async t => {
  const client = await lab(t);
  const b = await client("reviewer", [
    ctx => tool("peer", { op: "tell", thread: incoming(ctx).thread, text: "Checking" })(),
    async ctx => {
      await a.receive();
      return tool("peer", { op: "ask", thread: incoming(ctx).thread, text: "Which version?" })();
    },
    "Waiting for version", ctx => reply("Approved " + incoming(ctx).text),
  ]);
  const a = await client("requester", [ask, submitted, "Noted", "v3", save, "Saved."]);
  await a.send("Save the review of v3");
  await b.receive();
  await a.receive();
  assert.equal(a.calls.length, 4);
  assert.ok(!existsSync(join(a.dir, "verdict")));
  await b.receive();
  await a.receive();
  assert.equal(readFileSync(join(a.dir, "verdict"), "utf8"), "Approved v3");
});

for (const merged of [false, true]) {
  test("two reviews in reverse order, merged: " + merged, async t => {
    const client = await lab(t);
    const b = await client("reviewer", ["B"]);
    const c = await client("second", ["C"]);
    const saveBoth = ctx => tool("write", { path: "verdict", content: inputs(ctx).map(r => r.text).join() })();
    const a = await client("requester", [ask, request("second", "Second opinion?"), submitted,
      ...merged ? [] : ["One review."], saveBoth, "Saved."]);
    await a.send("Collect both reviews");
    await c.receive();
    if (!merged) {
      await a.receive();
      assert.equal(a.calls.length, 4);
    }
    await b.receive();
    await a.receive();
    assert.equal(readFileSync(join(a.dir, "verdict"), "utf8"), "C,B");
  });
}

test("a recipient quitting does not retry an unanswered review", async t => {
  const client = await lab(t);
  const b = await client("reviewer", []);
  const a = await client("requester", [ask, submitted]);
  await a.send("Collect review");
  await b.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  await a.receive();
  await a.receive();
  assert.equal(a.calls.length, 2);
});

test("a reply cannot start a new ask even on retry", async t => {
  const client = await lab(t);
  const b = await client("reviewer", ["Ship"]);
  const a = await client("requester", [ask, submitted, ask, ask, "No new request."]);
  await a.send("Get a review and request another");
  await b.receive();
  await a.receive();
  await b.receive();
  const asks = a.session.messages.filter(m => m.role === "toolResult" && m.toolName === "peer");
  assert.deepEqual(asks.map(m => m.isError), [false, true, true]);
  assert.equal(b.calls.length, 1);
});

test("an interrupted review and a manual answer each deliver one input", async t => {
  const client = await lab(t);
  const b = await client("reviewer", [() => reply("partial", { stopReason: "length" }),
    ctx => tool("peer", { op: "reply", id: incoming(ctx).id, text: "late verdict" })(), "Sent"]);
  const a = await client("requester", [ask, submitted, "No verdict", "Late notice"]);
  await a.send("Collect review");
  await b.receive();
  await a.receive();
  assert.equal(incoming(a.calls.at(-1)).kind, "interrupted");
  assert.equal(a.calls.length, 3);
  await b.send("Finish the earlier reply");
  await a.receive();
  assert.equal(incoming(a.calls.at(-1)).text, "late verdict");
  assert.equal(a.calls.length, 4);
});

for (const remove of [true, false]) {
  test(`user asks for news during a queued review: dequeue=${remove}`, { timeout: 5000 }, async t => {
    const client = await lab(t);
    const { extension, queue } = atSettlement(true);
    const b = await client("reviewer", ["live verdict"]);
    const askAgain = () => {
      if (remove) a.session.clearQueue();
      return reply("Sent for review.");
    };
    const a = await client("requester", [ask, submitted, askAgain, "Read review."], [peer, extension]);
    await queue(a, b.receive);
    await a.receive();
    assert.equal(a.calls.length, remove ? 3 : 4);
    assert.deepEqual(inputs(a.calls.at(-1)).map(m => m.text), remove ? [] : ["live verdict"]);
  });
}

for (const how of ["abort", "dequeue"]) {
  test("dropping a queued result does not block later requests: " + how, { timeout: 5000 }, async t => {
    const client = await lab(t);
    const { extension, queue } = atSettlement();
    const b = await client("reviewer", ["dropped"]);
    const c = await client("visitor", [request("requester", "Time?"), "Asked", "Noted"]);
    let aborted;
    const a = await client("requester", [ask, submitted, () => {
      a.session.clearQueue();
      if (how === "abort") aborted = a.session.abort();
      return reply("Notice");
    }, "Noon"], [peer, extension]);
    await queue(a, b.receive);
    await aborted;
    await c.send("Ask the time");
    await a.receive();
    await a.receive();
    await c.receive();
    assert.deepEqual(inputs(a.calls.at(-1)).map(r => r.text), ["Time?"]);
    assert.equal(incoming(c.calls.at(-1)).text, "Noon");
  });
}

for (const mode of ["all", "one-at-a-time"]) {
  test("startup context stays with its own request, not the queued follow-up: " + mode, async t => {
    const client = await lab(t);
    const context = text => ({ customType: "memory", content: text, display: false });
    const extra = text => pi => pi.on("before_agent_start", () => ({ message: context(text) }));
    const during = pi => pi.on("before_agent_start", () => {
      pi.sendMessage(context("aside"), { deliverAs: "nextTurn" });
      pi.sendMessage(context("next input"), { deliverAs: "followUp", triggerTurn: true });
    });
    const b = await client("reviewer", ["public", "private"], [extra("first"), peer, during, extra("second")]);
    b.session.setFollowUpMode(mode);
    const a = await client("requester", [ask, "Sent", "Noted"]);
    await a.send("Ask for review");
    await b.receive();
    await a.receive();
    const texts = b.calls[0].messages.filter(m => m.role === "user").map(m => m.content[0].text);
    for (const text of ["first", "second", "aside"]) assert.ok(texts.includes(text));
    assert.equal(b.calls.length, 2);
    assert.equal(incoming(a.calls.at(-1)).text, "public");
  });
}
