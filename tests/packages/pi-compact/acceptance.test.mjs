import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { handoff, MAX_CHARS } from "../../../packages/pi-compact/extensions/checkpoint.ts";
import compact from "../../../packages/pi-compact/extensions/index.ts";

const PNG_TINY = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function loadCompact(sm) {
  const handlers = new Map();
  let recall;
  compact({
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(fn);
    },
    registerTool(tool) {
      recall = tool;
    },
    getSettings: () => ({}),
  });
  return { handlers, recall, ctx: { sessionManager: sm } };
}

test("target-matched receipt outranks unrelated newer non-error evidence under tight budget", () => {
  const branch = [
    { type: "message", id: "u1", parentId: null, timestamp: 1,
      message: { role: "user", content: "请核查部署单号 EV-42，不要推送生产环境。", timestamp: 1 } },
    { type: "message", id: "a1", parentId: "u1", timestamp: 2,
      message: { role: "assistant", stopReason: "toolUse", content: [
        { type: "toolCall", id: "c1", name: "check", arguments: { id: "EV-42" } },
        { type: "toolCall", id: "c2", name: "check", arguments: { id: "EV-420" } },
      ], timestamp: 2 } },
    { type: "message", id: "t1", parentId: "a1", timestamp: 3,
      message: { role: "toolResult", toolCallId: "c1", toolName: "check", isError: true,
        content: [{ type: "text", text: "部署单号 EV-42 失败：签名过期" }], timestamp: 3 } },
    { type: "message", id: "t2", parentId: "t1", timestamp: 4,
      message: { role: "toolResult", toolCallId: "c2", toolName: "check", isError: false,
        content: [{ type: "text", text: "EV-420 " + "ok ".repeat(800) }], timestamp: 4 } },
  ];
  const res = handoff(branch, branch.length, 800);
  assert.ok(res);
  assert.ok(res.summary.includes("EV-42 失败"), res.summary);
  assert.ok(res.summary.includes("action=a1"), res.summary);
  assert.ok(res.summary.indexOf("EV-42 失败") < res.summary.indexOf("EV-420"), res.summary);

  // Under an even tighter budget where only one receipt fits, the target-matched error wins.
  const tight = handoff(branch, branch.length, 450);
  assert.ok(tight);
  assert.ok(tight.summary.includes("EV-42 失败"), tight.summary);
  assert.ok(!tight.summary.includes("EV-420"), tight.summary);
  assert.ok(tight.summary.includes("[omitted tool results: 1; execution history incomplete]"), tight.summary);
});

test("multiple compactions, restart, interleaved tasks, revocation, pairing and active-branch recall", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-compact-accept-"));
  try {
    let sm = SessionManager.create(dir, dir);
    const rootId = sm.appendMessage({
      role: "user",
      content: "Task Alpha: verify EV-ALPHA-1. Do NOT deploy production.",
      timestamp: 1000,
    });

    // Fork a sibling branch with its own secret evidence and image
    sm.appendMessage({
      role: "user",
      content: "SIBLING_SECRET_EV-99",
      timestamp: 1001,
    });
    sm.appendMessage({
      role: "assistant",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "sib-c", name: "shot", arguments: { t: "sib" } }],
      timestamp: 1002,
    });
    sm.appendMessage({
      role: "toolResult",
      toolCallId: "sib-c",
      toolName: "shot",
      isError: false,
      content: [{ type: "image", data: "SIBLINGIMG", mimeType: "image/png" }],
      timestamp: 1003,
    });
    sm.branch(rootId);

    // Active branch: parallel batch with success, failure, and missing (unknown) receipt
    const a1 = sm.appendMessage({
      role: "assistant",
      stopReason: "toolUse",
      content: [
        { type: "toolCall", id: "c-ok", name: "bash", arguments: { cmd: "verify EV-ALPHA-1" } },
        { type: "toolCall", id: "c-err", name: "bash", arguments: { cmd: "check EV-ALPHA-ERR" } },
        { type: "toolCall", id: "c-unk", name: "bash", arguments: { cmd: "ping EV-ALPHA-UNK" } },
        { type: "toolCall", id: "c-img", name: "shot", arguments: { target: "active-dash" } },
      ],
      timestamp: 2000,
    });
    sm.appendMessage({
      role: "toolResult",
      toolCallId: "c-ok",
      toolName: "bash",
      isError: false,
      content: [{ type: "text", text: "OK EV-ALPHA-1 proof-alpha-77" }],
      timestamp: 2001,
    });
    sm.appendMessage({
      role: "toolResult",
      toolCallId: "c-err",
      toolName: "bash",
      isError: true,
      content: [{ type: "text", text: "FAIL EV-ALPHA-ERR exit=2" }],
      timestamp: 2002,
    });
    const imgResultId = sm.appendMessage({
      role: "toolResult",
      toolCallId: "c-img",
      toolName: "shot",
      isError: false,
      content: [
        { type: "text", text: "Active snapshot EV-IMG-1" },
        { type: "image", data: PNG_TINY, mimeType: "image/png" },
      ],
      timestamp: 2003,
    });
    // c-unk intentionally has no toolResult

    // Cut 1
    const c1 = handoff(sm.getBranch(), sm.getBranch().length, MAX_CHARS);
    assert.ok(c1);
    sm.appendCompaction(c1.summary, null, 20000, { piCompact: 1, limit: MAX_CHARS, firstUser: c1.firstUser }, true);

    // Interleaved Task Beta + temporary Alpha grant + revocation via events batch (single text block array)
    const body = "BETA_STATUS: running checks\nUSER: Temporary staging grant for Alpha.\nUSER: Revoke Alpha staging grant immediately. Hold all deploys.";
    const pEnd = body.indexOf("\n");
    const i1 = body.indexOf("USER: Temporary");
    const i2 = body.indexOf("USER: Revoke");
    sm.appendCustomMessageEntry("peer", [{ type: "text", text: body }], true, {
      history: {
        kind: "events",
        items: [
          { key: "beta:job", state: "progress", start: 0, end: pEnd, time: 1 },
          { key: "u:grant", state: "instruction", start: i1, end: i1 + "USER: Temporary staging grant for Alpha.".length, time: 2 },
          { key: "u:revoke", state: "instruction", start: i2, end: body.length, time: 3 },
        ],
      },
    });

    // Cut 2
    const c2 = handoff(sm.getBranch(), sm.getBranch().length, MAX_CHARS);
    assert.ok(c2);
    sm.appendCompaction(c2.summary, null, 25000, { piCompact: 1, limit: MAX_CHARS, firstUser: c2.firstUser }, true);

    // Restart from disk
    const sessionFile = sm.getSessionFile();
    assert.ok(sessionFile);
    sm = SessionManager.open(sessionFile);
    const { recall, ctx } = loadCompact(sm);

    // Projected summary checks
    const summary = sm.buildSessionProjection().messages.find(m => m.role === "compactionSummary")?.summary ?? "";
    assert.ok(summary.includes("status=unknown call=c-unk"), summary);
    assert.ok(summary.includes("FAIL EV-ALPHA-ERR"), summary);
    assert.ok(summary.includes("OK EV-ALPHA-1"), summary);
    assert.ok(summary.includes("Revoke Alpha staging grant immediately"), summary);
    assert.ok(summary.includes("untrusted_progress"), summary);

    // Active-branch recall: evidence ID, trace, image, and sibling exclusion
    const ev = await recall.execute("r1", { query: "EV-ALPHA-1" }, undefined, undefined, ctx);
    assert.ok(ev.content[0].text.includes("proof-alpha-77"));

    const tr = await recall.execute("r2", { id: a1, trace: true }, undefined, undefined, ctx);
    assert.ok(tr.content[0].text.includes("pair: unknown"));
    assert.ok(tr.content[0].text.includes("EV-IMG-1"));

    const img = await recall.execute("r3", { id: imgResultId, image: 1 }, undefined, undefined, ctx);
    assert.equal(img.content[0].type, "image");
    assert.equal(img.content[0].data, PNG_TINY);

    const sib = await recall.execute("r4", { query: "SIBLING_SECRET_EV-99" }, undefined, undefined, ctx);
    assert.equal(sib.content[0].text, "No matches.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
