import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage as reply } from "@earendil-works/pi-ai";
import { initTheme, InteractiveMode, SessionManager } from "@earendil-works/pi-coding-agent";
import wake from "../../../packages/pi-wake/extensions/index.ts";
import { open } from "./session.mjs";

const keys = { Esc: "\x1b", dequeue: "\x1b[1;3A" }; // Alt+Up

{
  const actions = ["Esc", "dequeue", "queued", "model error", "late command", "late user"];
  for (const action of actions) test("standalone wake racing another turn: " + action, { timeout: 5000 }, async t => {
    const dir = mkdtempSync(join(tmpdir(), "pi-wake-queue-"));
    const key = keys[action];
    for (const name of ["PI_WAKE_ROOT", "PI_CODING_AGENT_DIR"]) {
      const old = process.env[name];
      process.env[name] = dir;
      t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
    }
    initTheme("dark", false);
    const manager = SessionManager.inMemory(dir);
    const inbox = join(dir, "inbox", manager.getSessionId());
    mkdirSync(inbox, { recursive: true });
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const host = pi => {
      pi.on("agent_settled", () => {
        entered.resolve();
        return release.promise;
      });
      pi.registerCommand("notice", { async handler() {
        pi.sendMessage({ customType: "notice", display: false, content: "Unrelated" }, { triggerTurn: true });
        // If the command waits, even its settlement precedes the deferred wake.
        if (action === "late command") { await session.waitForIdle(); await tick(); }
      } });
    };
    const fake = createFauxCore({});
    const inputs = [];
    fake.setResponses(Array(6).fill(context => {
      inputs.push(JSON.stringify(context.messages.at(-1).content));
      if (inputs.length === 2 && key) mode.ui.handleTerminalInput(key);
      if (inputs.length === 3 && action === "model error") throw new Error("offline failure");
      return reply("Noted.");
    }));
    const extensions = action === "late user" ? [host, wake] : [wake, host];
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
    await session.bindExtensions({ mode: "tui", uiContext: ui,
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
    const start = session.prompt("ordinary work");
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
