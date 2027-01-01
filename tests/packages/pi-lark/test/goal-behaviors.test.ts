import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BotController } from "../../../../packages/pi-lark/src/controller.ts";
import { updateConfig, writePrivateJson } from "../../../../packages/pi-lark/src/storage.ts";
import type { BotConfig, BotTransport, IncomingMessage, WorkerEvent } from "../../../../packages/pi-lark/src/types.ts";

function makeConfig(overrides: Partial<BotConfig> = {}): BotConfig {
  return {
    version: 2, locale: "en", brand: "lark", appId: "cli_same_bot", appSecret: "secret",
    adminId: "ou_admin", allowlist: ["ou_member"], groups: ["oc_team"], commands: {},
    ...overrides,
  };
}

class SpyTransport implements BotTransport {
  readonly sends: Array<{ chatId: string; text: string; replyTo?: string }> = [];
  readonly streamStarts: Array<{ chatId: string; text: string }> = [];
  readonly streamUpdates: Array<{ id: string; text: string }> = [];
  readonly streamRecalls: string[] = [];
  async start() {}
  async stop() {}
  async send(chatId: string, text: string, replyTo?: string) {
    this.sends.push({ chatId, text, replyTo });
    return `m_${this.sends.length}`;
  }
  async startStream(chatId: string, text: string) {
    this.streamStarts.push({ chatId, text });
    const id = `s_${this.streamStarts.length}`;
    return {
      update: async (value: string) => { this.streamUpdates.push({ id, text: value }); },
      recall: async () => { this.streamRecalls.push(id); },
      close: async () => {},
    };
  }
}

async function makeBot(overrides: Partial<BotConfig> = {}, transport = new SpyTransport()) {
  const stateDir = await mkdtemp(join(tmpdir(), "lark-goal-"));
  const config = makeConfig(overrides);
  await writePrivateJson(join(stateDir, "config.json"), config);
  let emit: ((event: WorkerEvent) => void) | undefined;
  let lastSender: import("../../../../packages/pi-lark/src/types.ts").Sender | undefined;
  let interrupts = 0;
  let resets = 0;
  const bot = new BotController({
    stateDir, config, transport, streamInterval: 5,
    workers: {
      async open() {
        return {
          async run(_text, sink, _signal, sender) { emit = sink; lastSender = sender; },
          async interrupt() { interrupts++; },
          async close() {},
        };
      },
      async reset() { resets++; },
      async close() {},
    },
  });
  await bot.start();
  return {
    stateDir, config, transport, bot,
    emit: (event: WorkerEvent) => emit?.(event),
    get lastSender() { return lastSender; },
    get interrupts() { return interrupts; },
    get resets() { return resets; },
    async cleanup() { await bot.stop(); await rm(stateDir, { recursive: true, force: true }); },
  };
}

const dm = (id: string, text: string, userId = "ou_admin", chatId = `dm_${userId}`): IncomingMessage => ({
  id, userId, chatId, chatType: "p2p", text, managementText: text,
});

const group = (id: string, text: string, chatId: string, userId = "ou_admin"): IncomingMessage => ({
  id, userId, chatId, chatType: "group", mentionedBot: true, text, managementText: text,
});

test("independent bots can send directly to any explicit group or DM without shared push targets", async () => {
  const projA = await makeBot({ appId: "cli_shared", brand: "lark", groups: ["oc_a", "oc_b"] });
  const projB = await makeBot({ appId: "cli_shared", brand: "lark", groups: ["oc_a", "oc_b"] });
  const otherApp = await makeBot({ appId: "cli_other", brand: "lark", groups: ["oc_other"] });
  try {
    const rA = await projA.bot.handleWorkerRequest("group:oc_a", { action: "send", to: "oc_a", text: "from project A" });
    const rB = await projB.bot.handleWorkerRequest("group:oc_a", { action: "send", to: "oc_b", text: "from project B" });
    const rO = await otherApp.bot.handleWorkerRequest("group:oc_other", { action: "send", to: "ou_someone", text: "from other app" });
    assert.equal(rA.ok, true, rA.text);
    assert.equal(rB.ok, true, rB.text);
    assert.equal(rO.ok, true, rO.text);
    assert.deepEqual(projA.transport.sends.map(s => [s.chatId, s.text]), [["oc_a", "from project A"]]);
    assert.deepEqual(projB.transport.sends.map(s => [s.chatId, s.text]), [["oc_b", "from project B"]]);
    assert.deepEqual(otherApp.transport.sends.map(s => [s.chatId, s.text]), [["ou_someone", "from other app"]]);

    // Legacy target management actions are rejected.
    await projA.bot.receive(group("set-a", "Send pushes here", "oc_a"));
    await projA.bot.drain();
    const legacySet = await projA.bot.handleWorkerRequest("group:oc_a", {
      action: "manage", senderId: "ou_admin", chatId: "oc_a", operation: "set-here", management: projA.lastSender?.management,
    });
    assert.equal(legacySet.ok, false);
  } finally {
    await Promise.all([projA.cleanup(), projB.cleanup(), otherApp.cleanup()]);
  }
});

test("/stop acts like native Esc and keeps future valid reports live, unlike /new and revocation (even after regrant)", async () => {
  const h = await makeBot();
  try {
    await h.bot.receive(dm("ask-1", "watch tests", "ou_member"));
    await h.bot.drain();

    // /stop aborts the active turn, but does NOT suppress subsequent valid reports.
    await h.bot.receive(dm("stop-1", "/stop", "ou_member"));
    await h.bot.drain();
    assert.equal(h.interrupts, 1);
    const afterStop = await h.bot.handleWorkerRequest("ou_member", {
      action: "send", senderId: "ou_member", to: "ou_member", text: "timer report after stop",
    });
    assert.equal(afterStop.ok, true, afterStop.text);
    assert.equal(h.transport.sends.at(-1)?.text, "timer report after stop");

    // /new permanently closes old bound report route.
    await h.bot.receive(dm("new-1", "/new", "ou_member"));
    await h.bot.drain();
    assert.equal(h.resets, 1);
    const afterNew = await h.bot.handleWorkerRequest("ou_member", {
      action: "send", senderId: "ou_member", to: "ou_member", text: "stale after new",
    });
    assert.equal(afterNew.ok, false);

    // Re-open, then revoke access, then regrant: old report route stays fenced.
    await h.bot.receive(dm("ask-2", "watch again", "ou_member"));
    await h.bot.drain();
    await updateConfig(h.stateDir, d => { d.allowlist = []; });
    const afterRevoke = await h.bot.handleWorkerRequest("ou_member", {
      action: "send", senderId: "ou_member", to: "ou_member", text: "after revoke",
    });
    assert.equal(afterRevoke.ok, false);
    await updateConfig(h.stateDir, d => { d.allowlist = ["ou_member"]; });
    const afterRegrant = await h.bot.handleWorkerRequest("ou_member", {
      action: "send", senderId: "ou_member", to: "ou_member", text: "after regrant",
    });
    assert.equal(afterRegrant.ok, false);
  } finally {
    await h.cleanup();
  }
});

test("progress updates open with real content, avoid redundant edits and keep commentary separate", async () => {
  const h = await makeBot();
  try {
    await h.bot.receive(dm("work", "run check"));
    await h.bot.drain();

    // First message opens directly with the actual progress text (no "Working…" flash).
    h.emit({ type: "progress", text: "Running: tests" });
    await h.bot.drain();
    assert.equal(h.transport.streamStarts.length, 1);
    assert.equal(h.transport.streamStarts[0]!.text, "Running: tests");
    assert.equal(h.transport.streamUpdates.length, 0);

    // Finalizing with the exact same text does not send a redundant update or recall.
    h.emit({ type: "done", text: "Running: tests" });
    await h.bot.drain();
    assert.equal(h.transport.streamUpdates.length, 0);
    assert.equal(h.transport.streamRecalls.length, 0);

    // A separate single-shot final answer opens cleanly with its final text directly.
    h.emit({ type: "done", text: "All checks passed." });
    await h.bot.drain();
    assert.equal(h.transport.streamStarts.length, 2);
    assert.equal(h.transport.streamStarts[1]!.text, "All checks passed.");
    assert.equal(h.transport.streamUpdates.length, 0);
    assert.equal(h.transport.streamRecalls.length, 0);
  } finally {
    await h.cleanup();
  }
});
