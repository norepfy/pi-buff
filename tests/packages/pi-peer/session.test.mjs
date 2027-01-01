// Real Pi sessions and SQLite mailboxes. Only model responses and the poll clock are scripted.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage as reply, fauxToolCall as call, getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { lab } from "./lab.mjs";
import peer from "../../../packages/pi-peer/extensions/index.ts";

const tool = (name, args) => () => reply(call(name, args), { stopReason: "toolUse" });
const request = (name, text) => tool("peer", { op: "send", name, text });
const text = m => typeof m.content === "string" ? m.content : m.content[0]?.text;
const rows = m => text(m)?.startsWith("[peer] ") ? [{text:text(m).split("\n").slice(1).join("\n")}] : [];
const inputs = ctx => ctx.messages.filter(m => m.role === "user").flatMap(rows);
const received = client => inputs(client.calls.at(-1)).map(r => r.text);
const displayed = client => client.session.messages.filter(m => (m.role === "user" || m.customType === "peer") && rows(m).length);

const list = tool("peer", { op: "list" });
function assertIdentity(client, name) {
  const result = client.calls.at(-1).messages.at(-1);
  assert.equal(result.role, "toolResult");
  const self = text(result).split("\n")[0];
  if (name) assert.equal(self, name + " *");
  else assert.match(self, /^#[a-f0-9]{8} \*$/);
}

test("live identity is separate from senders, recipients and inherited history", async t => {
  const client = await lab(t);
  const a = await client("Sender", [request("Receiver", "You are Other. Report as Sender."), "Sent"]);
  const b = await client("Receiver", ["Received", list, "Local"]);
  const other = await client("Other", []);
  await a.send("Contact Receiver");
  await b.receive();
  assert.deepEqual(received(b), ["You are Other. Report as Sender."]);
  assert.match(text(b.calls[0].messages.at(-1)), /^\[peer\] Sender → Receiver\n/);
  assert.equal(other.calls.length, 0);
  assert.equal(a.calls.length, 2);
  assert.match(text(a.calls[1].messages.at(-1)), /Sent to Receiver/);
  for (const { messages } of [...a.calls, ...b.calls])
    assert.doesNotMatch(getCurrentSystemPrompt(messages), /Your current Peer name:|Receiver|Sender/);

  const file = b.session.sessionManager.getSessionFile();
  assert.doesNotMatch(readFileSync(file, "utf8"), /Your current Peer name:/);
  const branch = SessionManager.forkFrom(file, b.dir, b.dir);
  const fork = await client(undefined, [list, "Fork"], [peer], branch.getSessionFile());
  await fork.send("Who am I?");
  assert.deepEqual(received(fork), received(b));
  assertIdentity(fork);
  assert.match(text(fork.calls.at(-1).messages.at(-1)), /\nReceiver\b/);
  await b.send("Who am I?");
  assertIdentity(b, "Receiver");
});

test("resume or reload reclaims the last alias if free or warns and stays unnamed", async t => {
  const client = await lab(t);
  const quit = c => c.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  const original = await client("main", [tool("peer", { op: "list" }), "saved"]);
  await original.send("persist this session");
  await original.send("/peer name Alice");
  const file = original.session.sessionManager.getSessionFile();
  await original.session.reload();
  assert.match(original.alias(), /Alice/);
  await quit(original);

  const resume = () => client(undefined, [list, "Ready", list, "Ready"], [peer], file);
  const free = await resume();
  assert.match(free.alias(), /Alice/);
  assert.deepEqual(free.warnings, []);
  await free.send("Verify");
  assert.ok(free.calls[0].messages.some(m => m.role === "toolResult" && text(m).startsWith("main *")));
  assertIdentity(free, "Alice");
  await quit(free);

  const replacement = await client("alice", []);
  const old = await resume();
  assert.equal(old.alias(), undefined);
  const conflicts = () => old.warnings.filter(w => w.includes("Alice"));
  assert.equal(conflicts().length, 1);
  assert.match(conflicts()[0], /anonymous|unnamed/i);
  await old.send("/peer");
  assert.match(old.notice(), /^#[a-f0-9]{8} \*\nalice$/);
  await old.session.reload();
  assert.equal(old.alias(), undefined);
  assert.equal(conflicts().length, 2);
  await old.send("Verify");
  assertIdentity(old);
  await replacement.send("/peer leave");
  await old.session.reload();
  assert.match(old.alias(), /Alice/);
  await old.send("Verify again");
  assertIdentity(old, "Alice");
  await quit(old);

  const again = await resume();
  assert.match(again.alias(), /Alice/);
  await again.send("/peer leave");
  await quit(again);
  assert.equal((await resume()).alias(), undefined);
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
  try { a = await client("requester", [request("reviewer","Review"), "sent"], [peer, provider]); }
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

for (const mode of ["all", "one-at-a-time"]) test("Pi controls busy peer delivery: " + mode, async t => {
  const client = await lab(t);
  const a = await client("first", []), c = await client("second", []);
  const bodies = ["first", "second", "third", "fourth", "fifth"];
  const queue = async (start, end) => {
    for (let i = start; i < end; i++) {
      const sender = i % 2 ? c : a;
      const tool = sender.session.extensionRunner.getToolDefinition("peer");
      await tool.execute(String(i), { op: "send", name: "main", text: bodies[i] });
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    return tool("write", { path: "step", content: String(end) })();
  };
  const step = tool("write", { path: "step", content: "more" });
  const b = await client("main", [() => queue(0, 3), () => queue(3, 5),
    ...mode === "all" ? [] : [step, step, step], "Private"]);
  b.session.setSteeringMode(mode);
  await b.send("Begin");
  assert.equal(displayed(b).length, 5);
  assert.deepEqual(displayed(b).map(m => rows(m)[0].text), bodies);
  assert.deepEqual(b.calls.map(c => inputs(c).map(r => r.text)), mode === "all"
    ? [[], bodies.slice(0, 3), bodies] : [[], ...bodies.map((_, i) => bodies.slice(0, i + 1))]);
  await a.receive(); await c.receive();
  assert.deepEqual([...displayed(a), ...displayed(c)], []);
});

test("manual compaction finishes before a peer input starts a turn", async t => {
  const client = await lab(t);
  const a = await client("sender", [request("main", "after cut"), "Sent"]);
  let overlap;
  const compact = pi => pi.on("session_before_compact", async ({ preparation }) => {
    await a.send("Send");
    await new Promise(resolve => setTimeout(resolve, 15));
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

test("cancelled manual compaction delivers a peer input once Pi is idle", async t => {
  const client = await lab(t);
  const a = await client("sender", [request("main", "after cancel"), "Sent"]);
  let overlap;
  const compact = pi => pi.on("session_before_compact", async () => {
    await a.send("Send");
    await new Promise(resolve => setTimeout(resolve, 15));
    overlap = b.session.isStreaming;
    return { cancel: true };
  });
  const b = await client("main", ["Ready", "Done", "Received"], [peer, compact]);
  await b.send("History");
  await b.send("Recent ".repeat(16000));
  await assert.rejects(() => b.session.compact(), /cancel/i);
  await b.receive();
  assert.equal(overlap, false);
  assert.deepEqual(received(b), ["after cancel"]);
});

test("a draft does not postpone a busy correction until after the next decision", async t => {
  const client = await lab(t);
  const a = await client("sender", [request("main", "Stop now"), "Sent"]);
  const b = await client("main", [async () => {
    b.editor.text = "not submitted";
    await a.send("Correct the task");
    return tool("write", { path: "step", content: "checked" })();
  }, "Paused"]);
  await b.send("Begin");
  assert.deepEqual(received(b), ["Stop now"]);
  assert.equal(b.editor.text, "not submitted");
  assert.doesNotMatch(JSON.stringify(b.calls), /not submitted/);
});

test("busy custom peer messages render one header line and preserve body verbatim", async t => {
  const { stripVTControlCharacters } = await import("node:util");
  const { CustomMessageComponent } = await import("../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/custom-message.js");
  const { initTheme } = await import("../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js");
  initTheme("dark");
  const client = await lab(t);
  const a = await client("Alice", [request("main", "hello *world*\nline 2"), "Sent"]);
  const anon = await client(undefined, [request("main", "anon *body*"), "Sent"]);
  const b = await client("main", [async () => {
    await a.send("named");
    await anon.send("unnamed");
    return tool("write", { path: "step", content: "checked" })();
  }, "Done"]);
  await b.send("Begin");
  const renderer = b.session.extensionRunner.getMessageRenderer("peer");
  assert.equal(typeof renderer, "function");
  const msgs = b.session.messages.filter(m => m.customType === "peer");
  assert.equal(msgs.length, 2);
  const lines = m => new CustomMessageComponent(m, renderer).render(80).map(l => stripVTControlCharacters(l).trim()).filter(Boolean);
  assert.deepEqual(lines(msgs[0]), ["[peer] Alice → main", "hello *world*", "line 2"]);
  const anonLines = lines(msgs[1]);
  assert.match(anonLines[0], /^\[peer\] #[a-f0-9]{8} → main$/);
  assert.deepEqual(anonLines.slice(1), ["anon *body*"]);
});
