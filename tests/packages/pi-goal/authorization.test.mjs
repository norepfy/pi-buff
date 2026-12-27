import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage as reply } from "@earendil-works/pi-ai";
import compact from "../../../packages/pi-compact/extensions/index.ts";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import { open } from "./session.mjs";

const revoke = "For the rest of this session, including future goals, revoke disk writes. Preview in chat only.";
const updated = "Save the revised report to report.txt by default, or preview it if writes were revoked.";

// Check what reached the provider, not what a scripted model would decide.
for (const { queue, extensions = [goal], drain, end = "clear" } of [
  { queue: "steer" },
  { queue: "followUp" },
  { queue: "steer", extensions: [goal, compact] },
  { queue: "steer", extensions: [compact, goal], drain: true },
  { queue: "steer", extensions: [goal, compact], drain: true, end: "settle" },
  { queue: "steer", extensions: [compact, goal], drain: true, end: "abort" },
]) {
  const scenario = (drain ? "delivered " : "queued ") + queue + (extensions.length > 1 ? " then compact" : "");
  test(end + " then replace forwards write revocation: " + scenario, { timeout: 5000 }, async t => {
    const dir = mkdtempSync(join(tmpdir(), "goal-authorization-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const delivered = Promise.withResolvers(), cancel = Promise.withResolvers();
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const fake = createFauxCore({});
    const requests = [];
    fake.setResponses(Array.from({ length: 6 }, () => async context => {
      requests.push(JSON.stringify(context.messages));
      if (requests.length === 1) {
        entered.resolve();
        await release.promise;
      } else if (drain && requests.length === 2) {
        delivered.resolve();
        await cancel.promise;
      }
      return reply("Draft");
    }));
    const session = await open(dir, [], extensions, { fake });
    t.after(() => session.dispose());
    await session.bindExtensions({ mode: "rpc", commandContextActions: { waitForIdle: () => session.waitForIdle() },
      uiContext: { notify() {}, setStatus() {} } });

    const active = session.prompt("/goal Draft the original report");
    await entered.promise;
    let next;
    try {
      await session[queue](revoke);
      // Only the ordering relative to clear changes; the restriction spans both goals.
      if (drain) {
        release.resolve();
        await delivered.promise;
      }
      if (end === "clear") await session.prompt("/goal clear");
      else {
        const stop = end === "abort" ? session.abort() : undefined;
        cancel.resolve();
        await Promise.all([active, stop]);
        await session.waitForIdle();
        const count = requests.length;
        await session.prompt("/goal");
        assert.equal(requests.length, count);
      }
      next = session.prompt("/goal " + updated);
    } finally {
      release.resolve();
      cancel.resolve();
      await Promise.all([active, next]);
      await session.waitForIdle();
    }
    assert.ok(requests.at(-1).includes(updated));
    assert.equal(requests.at(-1).split(revoke).length, 2, "deliver revocation once");
    if (extensions.length === 1) return;

    // Exercise the actual provider. A fabricated empty checkpoint would
    // test whether a second history store can reconstruct discarded input.
    const manager = session.sessionManager;
    manager.appendMessage(reply("worklog ".repeat(6500)));
    manager.appendMessage({ role: "user", content: "Review the title", timestamp: Date.now() });
    manager.appendMessage(reply("notes ".repeat(500)));
    session.refreshContext();
    session.settingsManager.getCompactionSettings = () => ({ enabled: true, reserveTokens: 16384, keepRecentTokens: 100 });
    await session.compact();
    assert.ok(!manager.buildContextEntries().some(e => e.type === "message" && JSON.stringify(e.message).includes(revoke)));
    const before = requests.length;
    await session.prompt("/goal resume");
    await session.waitForIdle();
    assert.equal(requests.length, before + 1);
    assert.ok(requests.at(-1).includes(updated));
    assert.equal(requests.at(-1).split(revoke).length, 2);
  });
}
