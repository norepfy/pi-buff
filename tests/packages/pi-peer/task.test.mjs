// Real host events, Peer mailboxes and Wake inbox; scripted assistant messages only.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage as reply, fauxToolCall as call } from "@earendil-works/pi-ai";
import peer from "../../../packages/pi-peer/extensions/index.ts";
import wake from "../../../packages/pi-wake/extensions/index.ts";
import { lab } from "./lab.mjs";

const use = args => reply(call("peer", args), { stopReason: "toolUse" });
const ask = (name, text) => () => use({ op: "ask", name, text });
const rows = client => client.session.messages
  .filter(m => m.role === "custom" && m.customType === "peer")
  .flatMap(m => (typeof m.content === "string" ? m.content : m.content[0].text).split("\n").slice(1).map(line => JSON.parse(line)));
const errors = client => client.session.messages.filter(m => m.role === "toolResult").map(m => m.isError);

test("Pi: a nested result resumes the request, not a new task or a reply loop", async t => {
  const client = await lab(t);
  const a = await client("client", [ask("reviewer", "private task"), "submitted", "local report"]);
  const b = await client("reviewer", [ask("lab", "measure"), "waiting", "verified result"]);
  const c = await client("lab", ["private evidence"]);
  await a.send("Have reviewer verify this.");
  await b.receive();
  await a.receive();
  assert.deepEqual(rows(a), []);
  await c.receive();
  assert.deepEqual(rows(c).map(m => [m.kind, m.from, m.text]), [["ask", "reviewer", "measure"]]);
  await b.receive();
  const [request, result] = rows(b);
  assert.deepEqual([result.from, result.replyPeer, result.replyTo, result.text],
    ["lab", "client", request.id, "private evidence"]);
  await a.receive();
  await b.receive();
  await c.receive();
  assert.deepEqual(rows(a).map(m => [m.from, m.text]), [["reviewer", "verified result"]]);
  assert.deepEqual([a.calls.length, b.calls.length, c.calls.length], [3, 3, 1]);
});


for (const linked of [true, false]) test("local correction, two contributors, one original reply; linked=" + linked, async t => {
  const client = await lab(t);
  const a = await client("client", [ask("main", "verify"), "sent", "noted"]);
  const c = await client("lab", ["one"]), d = await client("check", ["two"]);
  const link = name => () => use({ op: "ask", name, text: "evidence", ...(linked && { id: rows(b)[0].replyTo }) });
  const finish = () => use({ op: "reply", id: rows(b)[0].replyTo, text: "verified: " + rows(b).slice(1).map(r => r.text).join() });
  const b = await client("main", [
    async () => {
      await b.session.steer("Use both sources.");
      return reply(call("write", { path: "step", content: "checked" }), { stopReason: "toolUse" });
    },
    link("lab"), link("check"), "Local only", finish, finish, "Private notes",
  ]);
  await a.send("Ask main");
  await b.receive(); await a.receive();
  assert.deepEqual(rows(a), []);
  await d.receive(); await c.receive();
  await b.receive(); await a.receive(); await a.receive();
  assert.deepEqual(rows(a).map(r => [r.id, r.text]), [[rows(b)[0].id, "verified: two,one"]]);
  assert.deepEqual(errors(b), [false, false, false, false, true]);
  assert.deepEqual(b.warnings, []);
});

for (const inbound of [false, true]) test("local reservation for a first contact on wake; relayed=" + inbound, async t => {
  const client = await lab(t);
  const old = { ...process.env };
  const root = process.env.PI_WAKE_ROOT = join(process.env.PI_CODING_AGENT_DIR, "wake");
  t.after(() => {
    for (const k of ["PI_WAKE_ROOT", "PI_WAKE_ACTIVE_SESSION"]) {
      if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k];
    }
  });
  const job = "c".repeat(32);
  const a = await client("client", [ask("reviewer", "ask lab after the build"), "submitted", "got it"]);
  const b = await client("reviewer", [
    ...inbound ? [() => use({op:"hold",id:rows(b)[0].replyTo,wakeId:job})] : [],
    () => use({op:"defer",name:"lab",wakeId:job}), "not final",
    ask("client", "not authorized"),
    ...inbound ? [
      () => use({op:"ask", id:"0000000000000000", name:"lab", text:"wrong request"}),
      () => use({op:"ask", id:rows(b)[0].replyTo, name:"lab", text:"review"}),
    ] : [ask("lab","review")],
    ask("lab", "duplicate"), "private", "finished",
  ], [wake.default ?? wake, peer]);
  const c = await client("lab", ["evidence"]);
  if (inbound) { await a.send("Ask reviewer"); await b.receive(); }
  else await b.send("Ask lab after the build");
  await c.receive(); assert.equal(c.calls.length, 0);
  const inbox = join(root, "inbox", b.session.sessionManager.getSessionId());
  mkdirSync(inbox, {recursive:true});
  writeFileSync(join(inbox, job + ".json"), JSON.stringify({source:"verifier", kind:"exit_0", time:1, count:1}));
  for (const poll of b.polls) await poll();
  await b.session.waitForIdle();
  await c.receive(); await b.receive(); await a.receive();
  assert.deepEqual(rows(c).map(r=>r.text), ["review"]);
  assert.deepEqual(errors(b), [...inbound ? [false] : [], false, true, ...inbound ? [true] : [], false, true]);
  assert.deepEqual(rows(a).map(r=>r.text), inbound ? ["finished"] : []);
  assert.equal(rows(b).at(-1).text, "evidence");
});

for (const op of ["hold", "tell"]) test("Pi Wake: " + op + " reserves only the matching local reply", async t => {
  const client = await lab(t);
  const old = { ...process.env };
  const root = process.env.PI_WAKE_ROOT = join(process.env.PI_CODING_AGENT_DIR, "wake");
  t.after(() => {
    for (const k of ["PI_WAKE_ROOT", "PI_WAKE_ACTIVE_SESSION"]) {
      if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k];
    }
  });
  const job = "a".repeat(32);
  const a = await client("client", [ask("reviewer", "task"), "submitted", "local", "noted"]);
  const extra = pi => pi.on("before_agent_start", () => ({
    message: { customType: "memory", content: "startup context", display: false },
  }));
  const b = await client("reviewer", [
    () => use({ op, id: rows(b)[0].id, wakeId: job, ...op === "tell" && { text: "update" } }),
    "not final",
    ask("client", "not a new task"),
    () => use({ op: "reply", id: rows(b)[0].id, text: "verified" }),
    () => use({ op: "reply", id: rows(b)[0].id, text: "duplicate" }),
    "private",
  ], [wake.default ?? wake, extra, peer]);
  await a.send("Ask reviewer.");
  await b.receive();
  await a.receive();
  assert.deepEqual(rows(a).map(m => m.kind), op === "tell" ? ["progress"] : []);
  const inbox = join(root, "inbox", b.session.sessionManager.getSessionId());
  mkdirSync(inbox, { recursive: true });
  writeFileSync(join(inbox, job + ".json"), JSON.stringify({ source: "test", kind: "exit_0", time: 1, count: 1 }));
  for (const poll of b.polls) await poll();
  await b.session.waitForIdle();
  assert.ok(b.session.messages.some(m => m.role === "custom" && m.customType === "pi-wake"));
  assert.deepEqual(errors(b), [false, true, false, true]);
  await a.receive(); await a.receive();
  assert.deepEqual(rows(a).filter(m => m.kind !== "progress").map(m => [m.id, m.text]), [[rows(b)[0].id, "verified"]]);
});
