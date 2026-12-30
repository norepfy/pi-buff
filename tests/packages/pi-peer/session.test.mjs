// Real Pi sessions and SQLite mailboxes. Only model responses and the poll clock are scripted.
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage as reply, fauxToolCall as call } from "@earendil-works/pi-ai";
import { lab } from "./lab.mjs";
import peer from "../../../packages/pi-peer/extensions/index.ts";

const tool = (name, args) => () => reply(call(name, args), { stopReason: "toolUse" });
const request = (name, text) => tool("peer", { op: "ask", name, text });
const review = "Review the patch.";
const ask = request("reviewer", review);
const submitted = "no further work until the review arrives.";
const text = m => typeof m.content === "string" ? m.content : m.content[0]?.text;
const rows = m => text(m)?.startsWith("[peer]") ? text(m).split("\n").slice(1).map(line => JSON.parse(line)) : [];
const inputs = ctx => ctx.messages.filter(m => m.role === "user").flatMap(rows);
const received = client => inputs(client.calls.at(-1)).map(r => r.text);
const replies = client => inputs(client.calls.at(-1)).map(r => [r.kind, r.text ?? ""]);
const displayed = client => client.session.messages.filter(m => m.customType === "peer" && m.display);
const incoming = ctx => inputs(ctx).at(-1);
const save = ctx => tool("write", { path: "verdict", content: incoming(ctx).text })();
const verdict = client => readFileSync(join(client.dir, "verdict"), "utf8");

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
  assert.ok(!existsSync(join(a.dir, "verdict")));
  await b.receive();
  await a.receive();
  assert.equal(verdict(a), "retain 817ab");
  await b.receive();
  assert.deepEqual(received(b), [review]);
});

// Hold Pi inside each settlement until the test releases its deferred inputs.
function atSettlement() {
  let hold;
  const extension = pi => {
    pi.on("agent_settled", (_, ctx) => hold?.(ctx));
    pi.registerCommand("notice", { handler() {
      pi.sendMessage({ customType: "notice", display: false, content: "Unrelated" }, { triggerTurn: true });
    } });
  };
  async function run(client, prompt, ...steps) {
    const launch = client.send(prompt);
    try {
      for (const step of steps) {
        const entered = Promise.withResolvers(), release = Promise.withResolvers();
        hold = ctx => { entered.resolve(ctx); return release.promise; };
        try { await step(await entered.promise); }
        finally { release.resolve(); }
      }
    } finally {
      hold = undefined;
      await launch;
    }
  }
  const queue = (a, prepare, deliver = a.poll) => run(a, "Review privately and save the verdict", async () => {
    await prepare();
    await a.session.prompt("/notice");
    await deliver();
  });
  return { extension, run, queue };
}

test("an idle poll during a second settlement does not interrupt deferred mail", async t => {
  const client = await lab(t);
  const { extension, run } = atSettlement();
  const a = await client("requester", [request("reviewer", "817ab"), submitted, "Noted"]);
  const b = await client("reviewer", ["Ready", "Local only", ctx => reply("Approved " + incoming(ctx).text)],
    [peer, extension]);
  await run(b, "Begin", async () => {
    await b.session.prompt("Any news?");
    await a.send("Ask reviewer");
    b.poll();
  }, async ctx => {
    assert.equal(ctx.isIdle(), true);
    assert.equal(text(b.calls.at(-1).messages.at(-1)), "Any news?");
    b.poll();
    await a.receive();
    assert.deepEqual(received(b), []);
    assert.deepEqual(replies(a), []);
  });
  await a.receive();
  assert.deepEqual(replies(a), [["reply", "Approved 817ab"]]);
});

test("a review queued behind another notification at settlement still completes delivery", { timeout: 5000 }, async t => {
  const client = await lab(t);
  const { extension, queue } = atSettlement();
  const b = await client("reviewer", ["queued verdict"]);
  const a = await client("requester", [ask, submitted, "Unrelated notice", save, "Saved."],
    [peer, extension]);
  await queue(a, b.receive);
  assert.equal(verdict(a), "queued verdict");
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
      assert.ok(!result?.text);
      assert.doesNotMatch(JSON.stringify(b.calls), /Private result|Public \+ private/);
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
  assert.deepEqual(received(b), [review]);
  assert.ok(a.session.messages.findLast(m => m.role === "toolResult").isError);
  await a.send("Now ask again");
  await b.receive();
  assert.deepEqual(received(b), [review, review]);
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
  assert.deepEqual(displayed(b), []);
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
  assert.equal(verdict(a), "still valid");
  assert.ok(alias.includes("requester"));
});

for (const reviewFirst of [true, false]) {
  test("a queued question gets its own answer, review first: " + reviewFirst, async t => {
    const client = await lab(t);
    const b = await client("reviewer", ["private verdict"]);
    const c = await client("visitor", [request("requester", "What time?"), "Asked", "Noted"]);
    const publicReply = ctx => tool("peer", { op: "reply", id: incoming(ctx).replyTo, text: "Noon" })();
    const a = await client("requester", [ask, submitted,
      ...reviewFirst ? [save, publicReply, "Private summary"] : ["Noon", save, "Saved."]]);
    await a.send("Save the private review");
    if (reviewFirst) await b.receive();
    await c.send("Ask the time");
    if (!reviewFirst) await b.receive();
    await a.receive();
    await a.receive();
    await c.receive();
    assert.equal(verdict(a), "private verdict");
    assert.deepEqual(received(c), ["Noon"]);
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
  assert.deepEqual(received(a), ["Checking", "Which version?"]);
  assert.ok(!existsSync(join(a.dir, "verdict")));
  await b.receive();
  await a.receive();
  assert.equal(verdict(a), "Approved v3");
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
      assert.deepEqual(received(a), ["C"]);
    }
    await b.receive();
    await a.receive();
    assert.equal(verdict(a), "C,B");
  });
}

for (const mode of ["all", "one-at-a-time"]) for (const peerFirst of [true, false]) {
  test(`steering reaches the next tool step in input order: ${mode}, peer first=${peerFirst}`, async t => {
    const client = await lab(t);
    const first = "先别改", latest = "现在修改并复审。引用：“先别改”。";
    const a = await client("sender", [request("main", peerFirst ? first : latest), "Sent"]);
    const value = m => rows(m)[0]?.text ?? text(m);
    const act = ctx => tool("write", { path: "action", content: value(ctx.messages.at(-1)) })();
    const b = await client("main", [
      async () => {
        if (!peerFirst) await b.session.steer(first);
        await a.send("Correct main");
        if (peerFirst) await b.session.steer(latest);
        return tool("write", { path: "step", content: "checked" })();
      },
      ...mode === "all" ? [act] : [act, act], "Local only",
    ]);
    b.session.setSteeringMode(mode);
    await b.send("Begin");
    const updates = b.calls.slice(1, -1).map(c => c.messages.filter(m => m.role === "user").slice(1).map(value));
    assert.deepEqual(updates, mode === "all" ? [[first, latest]] : [[first], [first, latest]]);
    assert.equal(readFileSync(join(b.dir, "action"), "utf8"), latest);
    await a.receive();
    assert.deepEqual(displayed(a), []);
  });
}

test("busy steering batches an accumulated 3 + 2 once, including arrivals across polls", async t => {
  const client = await lab(t);
  const a = await client("first", []), c = await client("second", []);
  const bodies = ["first", "second", "third", "fourth", "fifth"];
  const queue = async (start, end) => {
    for (let i = start; i < end; i++) {
      const sender = i % 2 ? c : a;
      const tool = sender.session.extensionRunner.getToolDefinition("peer");
      await tool.execute(String(i), { op: "ask", name: "main", text: bodies[i] });
      b.poll();
    }
    return tool("write", { path: "step", content: String(end) })();
  };
  const b = await client("main", [() => queue(0, 3), () => queue(3, 5), "Private"]);
  await b.send("Begin");
  assert.deepEqual(displayed(b).map(text), b.calls.slice(1).map(c => text(c.messages.at(-1))));
  assert.deepEqual(displayed(b).flatMap(m => m.details.history.items.map(({ start, end }) =>
    JSON.parse(text(m).slice(start, end)).text)), bodies);
  assert.deepEqual(b.calls.map(c => inputs(c).map(r => r.text)), [[], bodies.slice(0, 3), bodies]);
  await a.receive(); await c.receive();
  assert.deepEqual([...displayed(a), ...displayed(c)], []);
});

test("manual compaction finishes before a peer input starts a turn", async t => {
  const client = await lab(t);
  const a = await client("sender", [request("main", "after cut"), "Sent"]);
  let overlap;
  const compact = pi => pi.on("session_before_compact", async ({ preparation }) => {
    await a.send("Send");
    b.poll();
    overlap = b.session.isStreaming;
    return { compaction: { summary: "Archived", firstKeptEntryId: preparation.firstKeptEntryId,
      tokensBefore: preparation.tokensBefore } };
  });
  const b = await client("main", ["Ready", "Done", "Received"], [peer, compact]);
  await b.send("History");
  await b.send("Recent ".repeat(16000));
  await b.session.compact();
  await b.receive();
  assert.equal(overlap, false);
  assert.deepEqual(received(b), ["after cut"]);
});

test("an unconsumed steer reports interruption without replay or blocking later requests", async t => {
  const client = await lab(t);
  const a = await client("sender", [request("main", "dropped"), "Sent", "Noted", request("main", "fresh"), "Sent", "Read"]);
  const c = await client("another", [request("main", "same batch"), "Sent", "Noted"]);
  let aborted;
  const b = await client("main", [async () => {
    await a.send("Send one");
    b.poll();
    await c.send("Send two");
    b.poll();
    b.session.clearQueue();
    aborted = b.session.abort();
    return reply("Private");
  }, "Fresh answer"]);
  await b.send("Busy");
  await aborted;
  await a.receive();
  await c.receive();
  for (const sender of [a, c]) assert.equal(incoming(sender.calls.at(-1))?.kind, "interrupted");
  assert.deepEqual(displayed(b), []);
  await a.send("Send another");
  await b.receive(); await a.receive();
  assert.deepEqual(received(b), ["fresh"]);
  assert.equal(incoming(a.calls.at(-1)).text, "Fresh answer");
});

test("a recipient quitting does not retry an unanswered review", async t => {
  const client = await lab(t);
  const b = await client("reviewer", []);
  const a = await client("requester", [ask, submitted]);
  await a.send("Collect review");
  await b.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  await a.receive();
  await a.receive();
  assert.deepEqual(displayed(a), []);
});

for (const same of [false, true]) {
  test("a solicited result continues the local task with " + (same ? "the same peer" : "another peer"), async t => {
    const client = await lab(t);
    const b = await client("reviewer", ["Ship", "Verified"]);
    const c = same ? b : await client("verifier", ["Verified"]);
    const again = same
      ? ctx => tool("peer", { op: "ask", thread: incoming(ctx).thread, text: "Verify" })()
      : request("verifier", "Verify");
    const a = await client("requester", [ask, submitted, again, "Asked", save, "Saved"]);
    await a.send("Get a review, request verification and save it.");
    await b.receive();
    await a.receive();
    await c.receive();
    assert.equal(incoming(c.calls.at(-1)).text, "Verify");
    await a.receive();
    assert.equal(verdict(a), "Verified");
    await b.receive();
    await c.receive();
    assert.deepEqual(received(b), same ? [review, "Verify"] : [review]);
    assert.deepEqual(received(a), ["Ship", "Verified"]);
  });
}

test("an interrupted review and a manual answer each deliver one input", async t => {
  const client = await lab(t);
  const b = await client("reviewer", [() => reply("partial", { stopReason: "length" }),
    ctx => tool("peer", { op: "reply", id: incoming(ctx).id, text: "late verdict" })(), "Sent"]);
  const a = await client("requester", [ask, submitted, "No verdict", "Late notice"]);
  await a.send("Collect review");
  await b.receive();
  await a.receive();
  assert.deepEqual(replies(a), [["interrupted", ""]]);
  await b.send("Finish the earlier reply");
  await a.receive();
  assert.deepEqual(replies(a), [["interrupted", ""], ["reply", "late verdict"]]);
});

test("clearing steering preserves a review and the review does not block a correction", async t => {
  const client = await lab(t);
  const b = await client("reviewer", ["live verdict"]);
  const c = await client("sender", [request("requester", "corrected"), "Sent"]);
  const a = await client("requester", [ask, submitted, async () => {
    await b.receive();
    a.poll();
    a.session.clearQueue();
    await c.send("Correct");
    return tool("write", { path: "step", content: "checked" })();
  }, "Noted", "Read review."]);
  await a.send("Ask for a review");
  await a.send("Any news?");
  assert.equal(incoming(a.calls.at(-1))?.text, "corrected");
  await a.receive();
  assert.deepEqual(received(a), ["corrected", "live verdict"]);
});

test("clearing steering cannot turn a private wait into an answer to the parent", async t => {
  const client = await lab(t);
  const a = await client("requester", [request("main", "Verify"), "Sent", "Read"]);
  const c = await client("reviewer", ["Evidence"]);
  const b = await client("main", [ask, async () => {
    await c.receive();
    b.poll();
    b.session.clearQueue();
    return reply("Private: waiting for child");
  }, ctx => reply("Final with " + incoming(ctx).text)]);
  await a.send("Check");
  await b.receive();
  await b.receive();
  await a.receive();
  assert.deepEqual(received(a), ["Final with Evidence"]);
});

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
    const id = incoming(b.calls.at(-1)).id;
    assert.ok(a.warnings.some(warning => warning.includes(id)));
    const result = await a.session.extensionRunner.getToolDefinition("peer").execute("lookup", { op: "result", id });
    assert.equal(JSON.parse(result.content[0].text).answer, "dropped");
    await c.send("Ask the time");
    await a.receive();
    await a.receive();
    await c.receive();
    assert.deepEqual(received(a), ["Time?"]);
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
    assert.ok(!texts.includes("next input"));
    assert.equal(text(b.calls.at(-1).messages.at(-1)), "next input");
    assert.equal(incoming(a.calls.at(-1)).text, "public");
  });
}
