import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { estimateTokens, SessionManager } from "@earendil-works/pi-coding-agent";
import compact from "../../../packages/pi-compact/extensions/index.ts";
import { checkpoint } from "../../../packages/pi-compact/extensions/checkpoint.ts";
import { Mailbox } from "../../../packages/pi-peer/extensions/mailbox.ts";
import { Turns } from "../../../packages/pi-peer/extensions/turns.ts";

const correction = "Correction: no release. Only report the findings for R42.";
const finding = "R42_REJECT_LOST_WRITES";
const user = (sm, content) => sm.appendMessage({ role: "user", content, timestamp: 0 });

function transcript(answer, updates) {
  const dir = mkdtempSync(join(tmpdir(), "compact-peer-"));
  const [main, review, docs] = ["main", "review", "docs"].map(name => new Mailbox(dir, name, name));
  try {
    const sm = SessionManager.inMemory();
    user(sm, "Review the patch and docs, then release R42.");
    const job = main.send({ name: "review" }, "ask", "Review the patch", "patch").id;
    const other = main.send({ name: "docs" }, "ask", "Check the docs", "docs").id;
    review.take();
    docs.take();
    const correctionId = user(sm, correction);

    const ctx = { ui: { notify() {} } };
    let id;
    const turns = new Turns({ sendMessage(m) {
      id = sm.appendCustomMessageEntry(m.customType, m.content, m.display, m.details);
      turns.start({ role: "custom", ...m }, main, ctx);
    } });
    function receive() {
      id = undefined;
      turns.poll(ctx, main);
      turns.settle(main, ctx, false);
      assert.ok(id);
      return id;
    }
    if (answer) review.respond(job, answer);
    else review.interrupt();
    const entry = receive();
    for (let i = 0; i < updates; i++) {
      docs.send({ thread: other }, "tell", "Reading section " + i, "section-" + i);
      receive();
    }
    // Reopen only the persisted session, without the peer extension or its database.
    const entries = JSON.parse(JSON.stringify([sm.getHeader(), ...sm.getEntries()]));
    return { sm: SessionManager.inMemory(undefined, undefined, entries), entry, job, correctionId,
      state: main.get(job).state };
  } finally {
    for (const box of [main, review, docs]) box.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const [answer, updates] of [[finding, 8], [finding, 32], [null, 8]]) {
  const outcome = answer ? "review verdict" : "interruption";
  test(`${outcome} survives ${updates} unrelated peer updates and restart`, () => {
    const { sm, job, entry, state } = transcript(answer, updates);
    const branch = sm.getBranch();
    const evidence = [answer ?? state, job];
    for (const value of evidence) assert.ok(sm.getEntry(entry).content.includes(value));
    const summary = checkpoint(branch, branch.length, 11000);
    assert.ok(summary.length <= 11000);
    assert.deepEqual([...evidence, entry].filter(value => !summary.includes(value)), [], "Missing peer evidence");
  });
}

test("a later peer recommendation cannot displace the user's correction on a small cut", () => {
  const { sm, correctionId } = transcript("Looks good. Release R42 now.", 8);
  const branch = sm.getBranch();
  const summary = checkpoint(branch, branch.length, 1000);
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
