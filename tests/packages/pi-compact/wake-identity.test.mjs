import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { sessionQueue } from "../../../packages/pi-wake/extensions/queue.ts";
import { publishWake, wakeId } from "../../../skills/agent-delegation/scripts/wake.mts";
import { handoff } from "../../../packages/pi-compact/extensions/checkpoint.ts";
import { events } from "./event-fixture.mjs";

test("producer outcomes retain the lookup key after 50 unrelated reminders", async t => {
  const sm = SessionManager.inMemory();
  const session = sm.getSessionId();
  const root = mkdtempSync(join(tmpdir(), "wake-pressure-"));
  const old = process.env.PI_WAKE_ROOT;
  process.env.PI_WAKE_ROOT = root;
  t.after(() => {
    if (old === undefined) delete process.env.PI_WAKE_ROOT; else process.env.PI_WAKE_ROOT = old;
    rmSync(root, { recursive: true, force: true });
  });
  const env = { PI_SESSION_ID: session, PI_WAKE_ACTIVE_SESSION: session, PI_WAKE_ROOT: root };
  const expected = new Map();
  for (const [kind, state] of [["failed", "failure"], ["unconfirmed", "unknown"], ["result", "result"]]) {
    assert.ok(publishWake(kind, kind, session, env));
    expected.set(wakeId(kind), state);
  }
  const dir = join(root, "inbox", session);
  mkdirSync(dir, { recursive: true });
  for (const [kind, state] of [["link_ready", "result"], ["link_failed", "failure"]]) {
    const channel = "start-" + wakeId(kind);
    writeFileSync(join(dir, channel + "-1.json"), JSON.stringify({
      source: "agent-link", channel, kind, state, count: 1, next: 1, time: 1,
    }));
    expected.set(channel, state);
  }
  const queue = sessionQueue(session);
  const { events: notices } = await queue.readQueue();
  assert.equal(notices.length, expected.size);
  for (const { event, text } of notices) events(sm, [{ ...event, text }]);
  for (let i = 0; i < 50; i++)
    events(sm, [{ key: "other-" + i, state: "progress", text: "Reminder " + i + " " + "x".repeat(200) }]);
  const branch = sm.getBranch();
  const summary = handoff(branch, branch.length, 11000)?.summary;
  for (const [key, state] of expected)
    assert.ok(summary.split("\n").some(line => line.includes(key) && line.includes("untrusted_" + state)), summary);
});

test("identical watch labels and delegation outcomes are independent, even on redelivery", async t => {
  const sm = SessionManager.inMemory();
  const session = sm.getSessionId();
  const root = mkdtempSync(tmpdir() + "/wake-identity-");
  const oldRoot = process.env.PI_WAKE_ROOT;
  process.env.PI_WAKE_ROOT = root;
  t.after(() => {
    if (oldRoot === undefined) delete process.env.PI_WAKE_ROOT;
    else process.env.PI_WAKE_ROOT = oldRoot;
    rmSync(root, { recursive: true, force: true });
  });
  const env = { ...process.env, PI_WAKE_SESSION_ID: session, PI_SESSION_ID: session, PI_WAKE_ACTIVE_SESSION: session };
  const watch = fileURLToPath(new URL("../../../packages/pi-wake/skills/pi-wake/scripts/pi-wake", import.meta.url));
  const jobs = Array.from({ length: 2 }, () => JSON.parse(execFileSync(watch, [
    "watch", "--label", "构建", "--background", "--", "true",
  ], { env, encoding: "utf8" })).id);
  const receipts = ["delegate-receipt-one", "delegate-receipt-two"];
  for (const receipt of receipts) assert.ok(publishWake(receipt, "result", session, env));
  const queue = sessionQueue(session);
  let notices;
  for (let i = 0; i < 100; i++) {
    ({ events: notices } = await queue.readQueue());
    if (notices.length === 4) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(notices.length, 4);
  for (const { event, text, summary } of notices) {
    events(sm, [{ ...event, text }]);
    events(sm, [{ ...event, text: summary ?? text }], "wake");
  }
  const branch = sm.getBranch();
  const summary = handoff(branch, branch.length, 11000)?.summary;
  for (const id of [...jobs, ...receipts.map(wakeId)]) {
    assert.equal(summary.split(id).length - 1, 1, summary);
  }
  assert.equal(summary.match(/构建/g)?.length, 2);
  assert.equal(summary.match(/agent-delegation/g)?.length, 2);
});
