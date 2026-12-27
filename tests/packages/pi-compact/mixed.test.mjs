import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_COMPACTION_SETTINGS, SessionManager } from "@earendil-works/pi-coding-agent";
import compact from "../../../packages/pi-compact/extensions/index.ts";
import { cases } from "./holdout.mjs";
import { cases as novel } from "./novel.mjs";

const { prepareCompaction } = await import(
  new URL("./core/compaction/compaction.js", import.meta.resolve("@earendil-works/pi-coding-agent"))
);

const user = content => ({ role: "user", content, timestamp: 0 });
const hooks = {};
compact({ on(key, fn) { hooks[key] = fn; }, registerTool() {} });

function project(sm, injected = [], contextWindow = 272000) {
  const messages = [...sm.buildSessionProjection().messages, ...injected];
  const ctx = { sessionManager: sm, model: { contextWindow } };
  const [header] = hooks.context({ messages }, ctx)?.messages ?? messages;
  assert.equal(header.role, "compactionSummary");
  assert.ok(header.summary.length <= 11000);
  return header.summary;
}

// Real Pi cuts and reloads. Neither the question nor its evidence key is
// available to the compressor. Only the diagnostics differ between suites.
function archive(phases) {
  let sm = SessionManager.inMemory();
  let timestamp = 1700000000000;
  function append(role, body) {
    ++timestamp;
    if (role === "user") return sm.appendMessage({ ...user(body), timestamp });
    const tool = role === "tool", id = "c" + timestamp;
    sm.appendMessage({
      role: "assistant", api: "openai-responses", model: "offline", provider: "offline", timestamp,
      stopReason: tool ? "toolUse" : "stop",
      content: tool ? [{ type: "toolCall", name: "bash", id, arguments: { command: "check" } }]
        : [{ type: "text", text: body }],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
    });
    if (tool) sm.appendMessage({ role: "toolResult", toolName: "bash", toolCallId: id,
      content: [{ type: "text", text: body }], timestamp, isError: false });
  }
  const single = phases.length === 1;
  for (const [i, events] of phases.entries()) {
    for (const event of events) append(...event);
    for (let j = 0; j < (single ? 24 : 12); j++) {
      append("user", single ? `Inspect timing sample ${j} for the diagnostics appendix. Report the median, no changes.`
        : `Inspect sample ${i}.${j} for the latency report. Only report median runtime.`);
      append("tool", "sample " + j + "\n" + "elapsed=302ms\n".repeat(single ? 311 : 205));
      append("assistant", single ? `Median: 302ms, sample ${j}.` : `Median runtime: 302ms. Sample ${i}.${j}`);
    }
    const branchEntries = sm.getBranch();
    const preparation = prepareCompaction(branchEntries,
      { ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: single ? 4096 : 1024 });
    const { compaction: c } = hooks.session_before_compact({
      preparation, branchEntries, signal: new AbortController().signal,
    }, { sessionManager: sm, model: { contextWindow: 272000 } });
    sm.appendCompaction(c.summary, c.firstKeptEntryId, c.tokensBefore, c.details, true);
    sm = SessionManager.inMemory(undefined, undefined, [sm.getHeader(), ...sm.getEntries()]);
  }
  return sm;
}

test("returning to earlier work can surface both source reports, not just their IDs", async () => {
  const mixed = novel.flatMap((item, i) => [item, ...cases.slice(i * 2, i * 2 + 2)]).flatMap(c => c.events);
  const streams = [{ phases: [mixed], probes: novel }];
  // One decision per independent pressure history, as in the model comparison.
  for (const [i, index] of [0, 1, 2, 1, 0].entries()) {
    const { stream } = await import(`./pressure-${i}.mjs`);
    streams.push({ phases: stream.phases, probes: [stream.probes[index]] });
  }
  for (const { phases, probes } of streams) {
    const sm = archive(phases);
    const { id: cut, summary: stored } = sm.getLeafEntry();
    const idle = project(sm);
    sm.appendMessage(user("OK"));
    assert.equal(project(sm), idle, "acknowledging should not reshuffle history");
    for (const { question, expect } of probes) {
      sm.appendMessage(user(question));
      const summary = project(sm);
      for (const id of expect.slice(1)) {
        const [, report] = phases.flat().find(([, text]) => text.includes(id));
        assert.ok(summary.includes(report), id);
      }
      assert.equal(project(sm, [user("Continue another goal")], 40000), summary);
    }
    assert.equal(sm.getEntry(cut).summary, stored);
  }
});

test("complete backfill stays cached across requests, keeping reversals and their evidence", async () => {
  for (const n of [1, 3, 5, 7, 8]) {
    const { streams } = await import(`./streams-${Math.floor(n / 2)}.mjs`);
    const { phases, probes } = streams[n % 2];
    const sm = archive(phases);
    const before = project(sm);
    const getBranch = sm.getBranch.bind(sm);
    let reads = 0;
    sm.getBranch = (...args) => { reads++; return getBranch(...args); };
    for (const { question, expect } of probes) {
      sm.appendMessage(user(question));
      const count = reads;
      assert.equal(project(sm), before);
      assert.equal(reads, count);
      for (const id of expect.slice(1)) assert.ok(before.includes(id), id);
    }
  }
});

test("a longer run of the same log shape does not fill the window after a topic change", () => {
  const size = n => project(archive([[["user", "Measure build times."],
    ...Array.from({ length: n }, (_, i) => ["tool", `case ${i} latency=${i} ms; status=ok`]),
    ["user", "Now review the documentation."]]])).length;
  assert.ok(size(128) <= size(32) * 1.1);
});

test("a cached topic cannot bypass edited requests, a hidden source or a withdrawal", async () => {
  const { stream } = await import("./pressure-0.mjs");
  const sm = archive(stream.phases);
  const [one, two] = stream.probes;
  const before = project(sm);
  const request = sm.appendMessage(user(one.question));
  const first = project(sm);
  assert.ok(first.includes("SPAN-642"));
  sm.appendContextEdit(request, { content: two.question });
  const second = project(sm);
  assert.ok(second.includes("PACT-318") && second.includes("ENTRY-587"));
  assert.ok(second.includes("don't release any moves"));
  sm.appendContextEdit(request, null);
  assert.equal(project(sm, [user(one.question)]), before);
  sm.appendMessage(user(one.question));
  const source = sm.getBranch().find(e => e.message?.role === "toolResult" && e.message.content[0].text.includes("SPAN-642"));
  sm.appendContextEdit(source.id, null);
  assert.ok(!project(sm).includes("SPAN-642"));
});
