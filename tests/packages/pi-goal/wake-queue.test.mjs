import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-ai";
import { initTheme, InteractiveMode, SessionManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import wake from "../../../packages/pi-wake/extensions/index.ts";
import { open } from "./session.mjs";

const keys = { Esc: "\x1b", dequeue: "\x1b[1;3A" }; // Alt+Up

for (const parked of [false, true]) {
  const actions = parked ? ["dequeue", "late command"] : ["Esc", "dequeue", "queued", "model error", "late command", "late user"];
  for (const action of actions) test((parked ? "waiting goal" : "standalone wake") + " racing another turn: " + action, { timeout: 5000 }, async t => {
    const dir = mkdtempSync(join(tmpdir(), "pi-wake-queue-"));
    const key = keys[action];
    for (const name of ["XDG_CACHE_HOME", "PI_CODING_AGENT_DIR"]) {
      const old = process.env[name];
      process.env[name] = dir;
      t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
    }
    initTheme("dark", false);
    const manager = SessionManager.inMemory(dir);
    const inbox = join(dir, "pi-wake", "inbox", manager.getSessionId());
    mkdirSync(inbox, { recursive: true });
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const host = pi => {
      let skip = parked;
      pi.on("agent_settled", () => {
        if (skip) { skip = false; return; }
        entered.resolve();
        return release.promise;
      });
      if (parked) {
        pi.registerTool({ name: "goal_job", label: "Job", description: "Job", parameters: Type.Object({}),
          async execute() { return { content: [{ type: "text", text: "launched" }], details: {} }; } });
        pi.events.on("pi:background-jobs", ({ event, add }) => {
          if (event.type === "tool_execution_end" && event.toolName === "goal_job") add("pi-wake", "old-worker");
        });
        pi.registerCommand("other", { handler() {
          pi.sendMessage({ customType: "other", display: false, content: "Other" }, { triggerTurn: true });
        } });
      }
      pi.registerCommand("notice", { async handler() {
        pi.sendMessage({ customType: "notice", display: false, content: "Unrelated" }, { triggerTurn: true });
        // If the command waits, even its settlement precedes the deferred wake.
        if (action === "late command") { await session.waitForIdle(); await tick(); }
      } });
    };
    const fake = createFauxCore({});
    const inputs = [], history = [], late = Promise.withResolvers();
    if (parked) fake.setResponses([
      () => reply(fauxToolCall("goal_job", {}), { stopReason: "toolUse" }),
      () => reply("Goal waiting: old-worker"),
    ]);
    fake.appendResponses(Array(6).fill(context => {
      history.push(JSON.stringify(context.messages));
      inputs.push(JSON.stringify(context.messages.at(-1).content));
      if (inputs.length === 2 && key) mode.ui.handleTerminalInput(key);
      if (inputs.length === 3) late.resolve();
      if (inputs.length === 3 && action === "model error") throw new Error("offline failure");
      return reply(parked ? "Goal met: checked." : "Noted.");
    }));
    const extensions = parked ? [wake, goal, host] : action === "late user" ? [host, wake] : [wake, host];
    const session = await open(dir, [], extensions, { manager, fake });
    const mode = new InteractiveMode({ session, setBeforeSessionInvalidate() {}, setRebindSession() {} },
      { terminal: { columns: 90, rows: 30, write() {}, start() {}, stop() {} } });
    mode.setupKeyHandlers();
    mode.ui.setFocus(mode.editor);
    mode.editor.setText("unsent draft");
    t.after(async () => {
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      mode.footerDataProvider.dispose();
      session.dispose();
      rmSync(dir, { recursive: true, force: true });
    });
    let poll, now = Date.now();
    const errors = [];
    const interval = t.mock.method(globalThis, "setInterval", fn => { poll = fn; return { unref() {} }; });
    const ui = mode.createExtensionUIContext();
    const notices = [];
    await session.bindExtensions({ mode: "tui", uiContext: { ...ui, notify: text => notices.push(text) },
      commandContextActions: { waitForIdle: () => session.waitForIdle() }, onError: e => errors.push(e) });
    interval.mock.restore();
    const tick = async source => {
      if (source) writeFileSync(join(inbox, source + ".json"), JSON.stringify({ source, kind: "exit_0", count: 1, time: 100 }));
      now += 60_000;
      const clock = t.mock.method(Date, "now", () => now);
      try { await poll(); } finally { clock.mock.restore(); }
      await session.waitForIdle();
    };

    // Pi is idle but defers both actions. Only a command returning mid-run
    // puts the wake in the follow-up queue; a plain prompt runs to completion.
    const status = () => mode.footerDataProvider.getExtensionStatuses().get("goal");
    if (parked) {
      await session.prompt("/goal check the worker");
      await session.waitForIdle();
    }
    const waiting = status();
    const start = parked ? session.prompt("/other").then(() => session.waitForIdle()) : session.prompt("ordinary work");
    await entered.promise;
    try {
      await session.prompt(action === "late user" ? "Unrelated" : "/notice");
      await tick("old-worker");
      await tick();
      assert.deepEqual(readdirSync(inbox), ["old-worker.json"]);
      assert.equal(inputs.length, 1);
    } finally {
      release.resolve();
      await start;
      await session.waitForIdle();
    }
    await tick();
    if (parked) {
      assert.ok(waiting);
      if (key) {
        assert.equal(inputs.length, 2, "never replay a removed wake");
        assert.notEqual(status(), waiting, "cannot keep promising automatic delivery");
        assert.ok(notices.some(n => n.includes("old-worker") && n.includes("/goal resume")));
        await session.prompt("/goal resume");
        await session.waitForIdle();
      }
      // The inner settlement may resolve waitForIdle before the outer
      // deferred command has returned and delivered the original input.
      if (!key) await late.promise;
      await session.waitForIdle();
      assert.equal(status(), undefined);
      assert.equal(inputs.length, 4, "a single continuation and its check");
      assert.ok(history.slice(2).every(text => text.includes("old-worker")));
      assert.deepEqual(readdirSync(inbox), []);
      assert.deepEqual(errors, []);
      return;
    }
    await tick("fresh-worker");
    await tick();
    await tick();
    assert.deepEqual(errors, []);
    assert.match(inputs[1], /Unrelated/);
    assert.equal(mode.editor.getText(), "unsent draft");
    assert.ok(inputs.every(text => !text.includes("unsent draft")));
    const deliveries = inputs.slice(2).map(text => text.match(/(?:old|fresh)-worker/g));
    assert.deepEqual(deliveries, key ? [["fresh-worker"]] : [["old-worker"], ["fresh-worker"]]);
    assert.deepEqual(readdirSync(inbox), []);
    const stops = session.messages.filter(m => m.role === "assistant").map(m => m.stopReason);
    assert.deepEqual(stops, key
      ? ["stop", action === "Esc" ? "aborted" : "stop", "stop"]
      : ["stop", "stop", action === "model error" ? "error" : "stop", "stop"]);
  });
}
