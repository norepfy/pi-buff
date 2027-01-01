import assert from "node:assert/strict";
import test from "node:test";
import { estimateTokens, SessionManager } from "@earendil-works/pi-coding-agent";
import compact from "../../../packages/pi-compact/extensions/index.ts";
import { handoff } from "../../../packages/pi-compact/extensions/checkpoint.ts";
const correction = "Correction: no release. Only report the findings for R42.";
const finding = "R42_REJECT_LOST_WRITES";
const user = (sm, content) => sm.appendMessage({ role: "user", content, timestamp: 0 });

function transcript(answer, updates) {
  const sm = SessionManager.inMemory();
  user(sm, "Review the patch and docs, then release R42.");
  const correctionId = user(sm, correction);
  const job = "review → main";
  const entry = user(sm, "[peer] " + job + "\n" + answer);
  for (let i = 0; i < updates; i++) user(sm, "[peer] #87654321 → main\nReading section " + i);
  const entries = JSON.parse(JSON.stringify([sm.getHeader(), ...sm.getEntries()]));
  return { sm: SessionManager.inMemory(undefined, undefined, entries), entry, job, correctionId };
}

for (const [answer, updates] of [[finding, 8], [finding, 32]]) {
  const outcome = "review verdict";
  test(`${outcome} survives ${updates} unrelated peer updates and restart`, () => {
    const { sm, job, entry } = transcript(answer, updates);
    const branch = sm.getBranch();
    const evidence = [answer, job];
    for (const value of evidence) assert.ok(sm.getEntry(entry).message.content.includes(value));
    const summary = handoff(branch, branch.length, 11000).summary;
    assert.ok(summary.length <= 11000);
    assert.deepEqual([...evidence, entry].filter(value => !summary.includes(value)), [], "Missing peer evidence");
  });
}

test("a later peer recommendation cannot displace the user's correction on a small cut", () => {
  const { sm, correctionId } = transcript("Looks good. Release R42 now.", 8);
  const branch = sm.getBranch();
  const summary = handoff(branch, branch.length, 1000).summary;
  assert.ok(summary.length <= 1000 && summary.includes(correctionId) && summary.includes(correction));
});

test("editing or hiding an archived review changes both dispatched context and recall on that branch", async () => {
  const { sm, entry, job } = transcript(finding, 0);
  const hooks = {};
  let recall;
  compact({
    on(name, fn) { hooks[name] = fn; },
    registerTool(tool) { if (tool.name === "session_recall") recall = tool; },
  });
  const ctx = { sessionManager: sm };
  sm.appendMessage({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "notes ".repeat(2000) }] });
  const messages = sm.buildSessionProjection().messages;
  const preparation = { messagesToSummarize: messages, turnPrefixMessages: [], firstKeptEntryId: user(sm, "Continue"),
    tokensBefore: messages.reduce((n, m) => n + estimateTokens(m), 0) };
  const { compaction: cut } = await hooks.session_before_compact({
    preparation, branchEntries: sm.getBranch(), signal: new AbortController().signal,
  }, ctx);
  const fork = sm.appendCompaction(cut.summary, cut.firstKeptEntryId, cut.tokensBefore, cut.details, true);
  const revised = "R42_RECHECK_INDEX";
  async function check(visible) {
    const messages = sm.buildSessionProjection().messages;
    const sent = (await hooks.context({ messages }, ctx))?.messages ?? messages;
    const read = await recall.execute("read", { id: entry }, undefined, undefined, ctx);
    const summary = sent.find(m => m.role === "compactionSummary")?.summary ?? "";
    for (const output of [summary, read.content.map(block => block.text).join("")]) {
      for (const value of [finding, revised]) assert.equal(output.includes(value), value === visible);
      if (visible === finding) assert.ok(output.includes(job));
    }
  }
  await check(finding);
  const edit = sm.appendContextEdit(entry, { content: revised });
  await check(revised);
  sm.branch(fork);
  sm.appendContextEdit(entry, null);
  await check(null);
  sm.branch(edit);
  await check(revised);
});

for (const busy of [true, false]) test("real peer correction survives compaction and resume, busy=" + busy, async t => {
  const { lab } = await import("../pi-peer/lab.mjs");
  const { default: peer } = await import("../../../packages/pi-peer/extensions/index.ts");
  const { fauxAssistantMessage, fauxToolCall } = await import("@earendil-works/pi-ai");
  const client = await lab(t);
  const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const a = await client("sender", [() => call("peer", { op: "send", name: "main", text: correction }), "Sent"]);
  const b = await client("main", [...busy ? [async () => {
    await a.send("Cancel release");
    return call("write", { path: "step", content: "checked" });
  }] : ["Ready"], "Noted", "OK", "Done"], [peer, compact]);
  await b.send("Release R42 after checks.");
  if (!busy) { await a.send("Cancel release"); await b.receive(); }
  const sm = b.session.sessionManager;
  const entry = sm.getBranch().find(e => (e.customType === "peer" || e.message?.role === "user") && JSON.stringify(e).includes(correction));
  assert.ok(entry);
  for (const letter of "ABCDE") sm.appendCustomMessageEntry("progress", letter.repeat(320), false, {});
  sm.appendMessage({role:"assistant", content:[{type:"text", text:"prior notes ".repeat(8000)}],
    stopReason:"stop", timestamp:Date.now()});
  await b.send("Recent ".repeat(16000));
  await b.session.compact();
  const check = async c => {
    await c.send("Continue");
    const messages = JSON.stringify(c.calls.at(-1).messages);
    assert.ok(messages.includes(entry.id) && messages.includes(correction));
    assert.ok(messages.includes("[peer] sender → main"));
  };
  await check(b);
  await b.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  await check(await client(undefined, ["Done"], [peer, compact], sm.getSessionFile()));
});
