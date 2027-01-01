import assert from "node:assert/strict";
import test from "node:test";
import { fauxAssistantMessage as reply, fauxToolCall as call } from "@earendil-works/pi-ai";
import { lab } from "./lab.mjs";

const use = args => reply(call("peer", args), { stopReason: "toolUse" });
const ask = (name, text) => () => use({ op: "send", name, text });
const messages = client => client.calls.at(-1).messages.filter(m => m.role === "user")
  .map(m => m.content[0].text).filter(t => t.startsWith("[peer]"));

test("both directions use send, no automatic return", async t => {
  const client = await lab(t);
  const a = await client("Alice", [ask("Bob", "status?"), "local", "private"]);
  const b = await client("Bob", [ask("Alice", "working"), "not a message"]);
  await a.send("Check"); await b.receive(); await a.receive(); await b.receive();
  assert.equal(messages(a).length, 1);
  assert.equal(messages(b).length, 1);
  assert.match(messages(b)[0], /^\[peer\] Alice → Bob\nstatus\?$/);
  assert.match(messages(a)[0], /^\[peer\] Bob → Alice\nworking$/);
});

test("a change of mind arrives as user input; no output is forwarded", async t => {
  const client = await lab(t);
  const a = await client("Alice", [ask("Bob", "Report when finished"), "sent"]);
  const b = await client("Bob", [async () => {
    await a.session.extensionRunner.getToolDefinition("peer").execute("change", {
      op: "send", name: "Bob", text: "No need to report",
    });
    await new Promise(resolve => setTimeout(resolve, 15));
    return reply(call("write", {path:"step",content:"done"}), { stopReason:"toolUse" });
  }, "Local summary"]);
  await a.send("Start"); await b.receive(); await a.receive();
  assert.deepEqual(messages(b).map(t=>t.split("\n")[1]), ["Report when finished","No need to report"]);
  assert.deepEqual(messages(a), []);
});

test("anonymous messages carry distinct stable labels in real model input", async t => {
  const client = await lab(t);
  const anon = async name => {
    const c = await client(name,[ask("Bob","hello"),"sent",ask("Bob","hello"),"sent"]);
    await c.send("/peer leave");
    return c;
  };
  const a = await anon("first"), c = await anon("second");
  const b = await client("Bob", ["local","local","local"]);
  for (const sender of [a,c,a]) { await sender.send("Go"); await b.receive(); }
  const labels = messages(b).map(m => m.split("\n")[0]);
  assert.equal(labels.length, 3);
  for (const label of labels) assert.match(label, /^\[peer\] #[0-9a-f]{8} → Bob$/);
  assert.notEqual(labels[0], labels[1]);
  assert.equal(labels[0], labels[2]);
});
