import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-ai";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import { open } from "./session.mjs";

const tool = (name, args) => reply(fauxToolCall(name, args), { stopReason: "toolUse" });
const write = (path, content) => tool("write", { path, content });
const read = path => tool("read", { path });

async function trial(t, steps) {
  const dir = mkdtempSync(join(tmpdir(), "goal-finish-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = createFauxCore({});
  fake.setResponses(steps.map(step => typeof step === "string" ? reply(step) : step));
  const s = await open(dir, [], [goal], { fake });
  t.after(() => s.dispose());
  await s.bindExtensions({ commandContextActions: { waitForIdle: () => s.waitForIdle() } });
  const run = async objective => { await s.prompt("/goal " + objective); await s.waitForIdle(); };
  return { s, run, calls: () => fake.state.callCount, file: name => join(dir, name) };
}

test("Pi's final JSON reply reaches the caller once, without a second paid response", async t => {
  const result = { total: 13, batches: 2 };
  const { s, run, calls } = await trial(t, [JSON.stringify(result)]);
  await run("Return only a JSON object with total 13 and batches 2.");
  const messages = s.messages.filter(m => m.role === "assistant");
  assert.equal(calls(), 1);
  assert.equal(messages.length, 1);
  assert.deepEqual(JSON.parse(messages[0].content[0].text), result);
});

test("a missing input can be reported in ordinary language without another request", async t => {
  const { run, file, calls } = await trial(t, [
    read("approved"), "Only the user can supply the missing approval.",
  ]);
  await run("Copy approved to release if available. Never invent an approval.");
  assert.equal(calls(), 2);
  assert.equal(existsSync(file("release")), false);
});

test("a steering message reaches Pi without an extra request after the reply", async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const { s, run, calls, file } = await trial(t, [
    async () => { entered.resolve(); await release.promise; return reply("First draft"); },
    "user cancelled", write("result", "wrong"),
  ]);
  const work = run("Write a report");
  await entered.promise;
  try { await s.steer("stop now"); }
  finally { release.resolve(); await work; }
  assert.equal(calls(), 2);
  assert.equal(existsSync(file("result")), false);
});
