import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage as reply } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { checkpoint } from "../../../packages/pi-compact/extensions/checkpoint.ts";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import wake from "../../../packages/pi-wake/extensions/index.ts";
import { open } from "./session.mjs";

test("a background result after a stop is a new turn, not authorization to resume the goal", async t => {
  const dir = mkdtempSync(join(tmpdir(), "pi-wake-after-goal-"));
  const root = process.env.PI_WAKE_ROOT;
  process.env.PI_WAKE_ROOT = join(dir, "pi-wake");
  t.after(() => {
    if (root === undefined) delete process.env.PI_WAKE_ROOT;
    else process.env.PI_WAKE_ROOT = root;
    rmSync(dir, { recursive: true, force: true });
  });
  const manager = SessionManager.inMemory(dir);
  const fake = createFauxCore({});
  const runs = [];
  let active = false, poll;
  fake.setResponses([
    "awaiting the review. Continue once it arrives.",
    "The background result arrived.",
    "verified the review.",
  ].map(text => () => { runs.push(active); return reply(text); }));
  const session = await open(dir, [], [goal, wake], { manager, fake });
  t.after(async () => {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
  });
  const clock = t.mock.method(globalThis, "setInterval", fn => {
    poll = fn;
    return { unref() {} };
  });
  await session.bindExtensions({ mode: "tui", commandContextActions: { waitForIdle: () => session.waitForIdle() },
    uiContext: {
      getEditorText: () => "", notify() {}, onTerminalInput: () => () => {},
      setStatus(key, value) { if (key === "goal") active = !!value; },
    },
  });
  clock.mock.restore();
  await session.prompt("/goal review and verify");
  await session.waitForIdle();
  assert.equal(active, false);
  assert.deepEqual(runs, [true]);
  const inbox = join(dir, "pi-wake", "inbox", manager.getSessionId());
  mkdirSync(inbox, { recursive: true });
  writeFileSync(join(inbox, "result.json"), JSON.stringify({ source: "worker", kind: "exit_0", count: 1, time: 100 }));
  await poll();
  await session.waitForIdle();
  assert.ok(manager.getBranch().some(e => e.customType === "pi-wake"));
  assert.deepEqual(runs, [true, false]);
  await session.prompt("/goal resume");
  await session.waitForIdle();
  assert.deepEqual(runs, [true, false, true]);
});

for (const mode of ["tui", "rpc"]) {
  test("wake defers through " + mode + " extension prompts and sends exactly once when free", async t => {
    const dir = mkdtempSync(join(tmpdir(), "pi-wake-prompts-"));
    const root = process.env.PI_WAKE_ROOT;
    process.env.PI_WAKE_ROOT = join(dir, "pi-wake");
    t.after(() => {
      if (root === undefined) delete process.env.PI_WAKE_ROOT;
      else process.env.PI_WAKE_ROOT = root;
      rmSync(dir, { recursive: true, force: true });
    });
    const manager = SessionManager.inMemory(dir);
    const fake = createFauxCore({});
    const calls = [];
    fake.setResponses([context => {
      calls.push(JSON.stringify(context.messages));
      return reply("Noted.");
    }]);
    const other = pi => pi.registerCommand("test-dialog", {
      async handler(_, ctx) {
        if (mode === "rpc") return void await ctx.ui.confirm("test", "continue?");
        const draft = await ctx.ui.editor("Review", "");
        if (draft) ctx.ui.setEditorText(draft);
      },
    });
    const session = await open(dir, [], [goal, wake, other], { manager, fake });
    t.after(async () => {
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      session.dispose();
    });
    let poll, input = "";
    const dialog = Promise.withResolvers(), answer = Promise.withResolvers();
    const prompt = async () => { dialog.resolve(); return answer.promise; };
    // Step only the listener's clock. Pi emits the real UI lifecycle.
    const interval = t.mock.method(globalThis, "setInterval", fn => {
      poll = fn;
      return { unref() {} };
    });
    await session.bindExtensions({ mode, uiContext: {
      setStatus() {}, notify() {}, getEditorText: () => input,
      setEditorText: text => { input = text; }, editor: prompt, confirm: prompt,
    } });
    interval.mock.restore();
    const inbox = join(dir, "pi-wake", "inbox", manager.getSessionId());
    mkdirSync(inbox, { recursive: true });
    const path = join(inbox, "job.json");
    const pending = session.prompt("/test-dialog");
    await dialog.promise;
    const leaf = manager.getLeafId();
    writeFileSync(path, JSON.stringify({ source: "preview-worker", kind: "exit_1", count: 1, time: 100 }));
    await poll();
    await session.waitForIdle();
    assert.equal(calls.length, 0);
    assert.equal(manager.getLeafId(), leaf);
    assert.ok(existsSync(path));
    answer.resolve(mode === "tui" ? "reviewed draft" : false);
    await pending;
    // Closing the dialog leaves a draft, not another pending prompt.
    if (mode === "tui") assert.equal(input, "reviewed draft");
    // A slow extension earlier in Pi's listener order can delay a start
    // callback past the matching end. It must not permanently lock the inbox.
    for (const type of ["ui_prompt_end", "ui_prompt_start"]) {
      await session.extensionRunner.emit({ type, reason: "ui_prompt", kind: "confirm" });
    }
    await poll();
    await session.waitForIdle();
    await poll();
    assert.equal(calls.length, 1);
    assert.match(calls[0], /preview-worker/);
    assert.doesNotMatch(calls[0], /reviewed draft/);
    if (mode === "tui") assert.equal(input, "reviewed draft");
    assert.ok(!existsSync(path));

    // Bind both checkpoint formats to real deliveries, not copied fixtures.
    const summary = () => {
      const branch = manager.getBranch();
      return checkpoint(branch, branch.length, 11000);
    };
    assert.match(summary(), /untrusted_failure\] preview-worker: .*exit_1\(s\)/);
    if (mode === "tui") {
      writeFileSync(path, JSON.stringify({ source: "preview-worker", kind: "exit_0", count: 1, time: 200 }));
      await session.extensionRunner.emit({ type: "agent_settled", aborted: true });
      await session.waitForIdle();
      assert.equal(calls.length, 1);
      assert.match(summary(), /untrusted_result\] preview-worker ✓/);
      assert.doesNotMatch(summary(), /exit_1/);
    }
  });
}
