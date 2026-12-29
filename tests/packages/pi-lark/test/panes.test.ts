import assert from "node:assert/strict";
import test from "node:test";
import { chmod, copyFile, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { __panesTest__, HerdrWorkers } from "../../../../packages/pi-lark/src/panes.ts";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { BotController } from "../../../../packages/pi-lark/src/controller.ts";
import { readConfigSnapshot, writePrivateJson } from "../../../../packages/pi-lark/src/storage.ts";
import type { BotConfig, WorkerEvent, WorkerResponse } from "../../../../packages/pi-lark/src/types.ts";

test("user session keys are deterministic and do not expose identifiers", () => {
  const one = __panesTest__.sessionKey("app-id", "user-id");
  assert.match(one, /^[a-f0-9]{64}$/);
  assert.equal(one, __panesTest__.sessionKey("app-id", "user-id"));
  assert.notEqual(one, __panesTest__.sessionKey("app-id", "another-user"));
  assert.notEqual(one, __panesTest__.sessionKey("another-app", "user-id"));
  assert.equal(one.includes("user-id"), false);
});

test("factory validates required controller identity and resolves the real pi CLI", async () => {
  assert.throws(() => new HerdrWorkers({ cwd: "", appId: "app" }));
  assert.throws(() => new HerdrWorkers({ cwd: "/tmp", appId: "" }));
  assert((await readFile(__panesTest__.piCliPath(), "utf8")).length > 0);
});

async function fixture(settings: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), "lark-pane-test-"));
  const previous = Object.fromEntries(["HERDR_BIN_PATH", "HERDR_ENV", "HERDR_PANE_ID", ...Object.keys(settings)]
    .map(key => [key, process.env[key]]));
  const herdrPath = join(root, "herdr");
  await copyFile(fileURLToPath(new URL("./fixtures/fake-herdr.cjs", import.meta.url)), herdrPath);
  await chmod(herdrPath, 0o700);
  Object.assign(process.env, { HERDR_BIN_PATH: herdrPath, HERDR_ENV: "1", HERDR_PANE_ID: "w1:p0", ...settings });
  const options = { cwd: root, appId: "cli_test", startupTimeoutMs: 3000 };
  const cleanup = async () => {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    for (const file of await readdir(root)) {
      if (/^pane-\d+\.json$/.test(file)) {
        try { process.kill(JSON.parse(await readFile(join(root, file), "utf8")).pid, "SIGTERM"); } catch {}
      }
    }
    await rm(root, { recursive: true, force: true });
  };
  return { root, options, cleanup };
}

test("only live deliveries reach the controller; IPC cannot substitute an admin, chat or mentioned person", { timeout: 6000 }, async () => {
  const f = await fixture(), seen: unknown[] = [];
  const workers = new HerdrWorkers({ ...f.options, onRequest: async (key, request) => {
    seen.push({ key, ...request }); return { ok: true, text: "ok" };
  } });
  try {
    const key = "group:oc_room", worker = await workers.open(key);
    const sender = { userId: "ou_admin", chatId: "oc_room", chatType: "group" as const };
    const management = { ...sender, id: "om_1", text: "MANAGE", managementText: "移除 @_user_2", mentionedUsers: { "@_user_2": "ou_real" } };
    for (const source of [undefined, management]) {
      let done!: (value: string) => void;
      const result = new Promise<string>(resolve => { done = resolve; });
      await worker.run("MANAGE", e => { if (e.type === "done") done(e.text); }, undefined, { ...sender, management: source });
      assert.deepEqual(JSON.parse(await result), sender);
    }
    assert.deepEqual(seen, ["@_user_999", "@_user_2", "@_user_2"].map(ref => ({ key, action: "manage", operation: "deny-user",
      targets: [ref], senderId: sender.userId, chatId: sender.chatId, management })));
  } finally { await workers.close(); await f.cleanup(); }
});

test("management IPC permits checks and distinct changes, rejecting repeats without cards", { timeout: 8000 }, async () => {
  const f = await fixture(), stateDir = join(f.root, "lark");
  const userId = "ou_admin", chatId = "oc_room";
  const config: BotConfig = {
    version: 2, appId: f.options.appId, appSecret: "test", brand: "lark", adminId: userId,
    allowlist: [], commands: {}, pushTarget: { version: 1, appId: f.options.appId, chatId: "oc_other",
      chatType: "group", setBy: userId, setAt: new Date().toISOString() },
  };
  let afterRead: (() => Promise<void>) | undefined;
  const workers = new HerdrWorkers({ ...f.options, stateDir,
    onRequest: async (key, request, signal): Promise<WorkerResponse> => {
      const result = await bot.handleWorkerRequest(key, request, signal);
      if (request.action === "manage" && request.operation === "target-status") await afterRead?.();
      return result;
    } });
  let finish!: (results: WorkerResponse[]) => void;
  const bot = new BotController({ config, stateDir, workers, transport: {
    async start() {}, async stop() {}, async send(_chat, _text, replyTo) { assert.equal(replyTo, "interrupt"); return "ok"; },
    async startStream() { return { async update(value) { finish(JSON.parse(value)); }, async close() {} }; },
    async sendCard() { assert.fail("Management must not request confirmation"); },
  } });
  try {
    await writePrivateJson(join(stateDir, "config.json"), config);
    await bot.start();
    for (const [id, text, before, after] of [
      ["set", "MANAGE target-status set-here target-status set-here", "oc_other", chatId],
      ["stop", "MANAGE target-status stop-here target-status stop-here", chatId, undefined],
      ["help", "MANAGE help set-here clear-target set-here", undefined, undefined],
    ] as const) {
      const result = new Promise<WorkerResponse[]>(resolve => { finish = resolve; });
      await bot.receive({ id, userId, chatId, chatType: "group", mentionedBot: true, text, managementText: text });
      const responses = await result;
      assert.deepEqual(responses.map(r => r.ok), [true, true, true, false]);
      if (id === "set") assert.ok(responses[2]!.text.includes(chatId));
      if (id === "stop") assert.match(responses[2]!.text, /No push target/);
      if (before) assert(responses[0]!.text.includes(before));
      assert.ok(responses[1]!.text.includes(chatId));
      assert.equal((await readConfigSnapshot(stateDir))?.config.pushTarget?.chatId, after);
    }
    const result = new Promise<WorkerResponse[]>(resolve => { finish = resolve; });
    const text = "MANAGE allow-user,@_user_2+allow-user,@_user_2 allow-user,@_user_2,@_user_3 allow-user,@_user_4 set-here target-status";
    await bot.receive({ id: "multi", userId, chatId, chatType: "group", mentionedBot: true, text, managementText: text,
      mentionedUsers: { "@_user_2": "ou_member2", "@_user_3": "ou_member3", "@_user_4": "ou_member4" } });
    const responses = await result;
    assert.equal(responses.slice(0, 2).filter(r => r.ok).length, 1);
    assert.deepEqual(responses.slice(2).map(r => r.ok), [false, true, true, true]);
    assert.ok(responses.at(-1)!.text.includes(chatId));
    const saved = (await readConfigSnapshot(stateDir))!.config;
    assert.deepEqual(saved.allowlist, ["ou_member2", "ou_member4"]);
    assert.equal(saved.pushTarget?.chatId, chatId);

    for (const id of ["cancel", "demote"]) {
      const from = { userId, chatId, chatType: "group" as const, mentionedBot: true };
      afterRead = async () => {
        if (id === "cancel") {
          await bot.receive({ ...from, id: "interrupt", text: "/stop" });
          await bot.drain();
        } else {
          await writePrivateJson(join(stateDir, "config.json"), { ...saved,
            adminId: "ou_member2", allowlist: [userId] });
        }
      };
      const done = new Promise<WorkerResponse[]>(resolve => { finish = resolve; });
      const command = "MANAGE target-status clear-target";
      await bot.receive({ ...from, id, text: command, managementText: command });
      assert.deepEqual((await done).map(r => r.ok), [true, false]);
      assert.equal((await readConfigSnapshot(stateDir))!.config.pushTarget?.chatId, chatId);
    }
  } finally { await bot.stop(); await f.cleanup(); }
});

test("workspace IPC binds a group sender to a live controller delivery, not worker claims", { timeout: 6000 }, async () => {
  const f = await fixture();
  const seen: string[] = [];
  let lifetime: AbortSignal | undefined;
  const workers = new HerdrWorkers({ ...f.options, onRequest: async (key, request, signal) => {
    if (request.action === "workspace") {
      seen.push(key + "/" + request.senderId);
      lifetime = signal;
      if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    }
    return { ok: true, text: "ok" };
  } });
  try {
    const worker = await workers.open("group:oc_test");
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    await worker.run("WORKSPACE", event => { if (event.type === "done") finish(); }, undefined,
      { userId: "ou_actual", chatId: "oc_test", chatType: "group" });
    await done;
    assert.deepEqual(seen, ["group:oc_test/ou_actual"]);
    assert.ok(lifetime?.aborted, "local takeover releases the pending workspace call");
  } finally { await workers.close(); await f.cleanup(); }
});

test("entry IPC binds DMs and groups to the original sender and chat, ignoring forged and released deliveries", { timeout: 8000 }, async () => {
  const f = await fixture();
  const seen: string[] = [];
  const workers = new HerdrWorkers({ ...f.options, onRequest: async (key, request) => {
    if (request.action === "entry") seen.push([key, request.senderId, request.chatId, request.preview].join("/"));
    return { ok: true, text: "ok" };
  } });
  try {
    for (const key of ["ou_owner", "ou_guest", "group:oc_group"]) {
      const worker = await workers.open(key);
      let finish!: () => void;
      const done = new Promise<void>(resolve => { finish = resolve; });
      const group = key.startsWith("group:");
      await worker.run("ENTRY", e => { if (e.type === "done") finish(); }, undefined,
        { userId: group ? "ou_guest" : key, chatId: group ? "oc_group" : "original", chatType: group ? "group" : "p2p" });
      await done;
    }
    assert.deepEqual(seen, ["ou_owner/ou_owner/original/confirm", "ou_guest/ou_guest/original/confirm", "group:oc_group/ou_guest/oc_group/confirm"]);
  } finally { await workers.close(); await f.cleanup(); }
});

test("reply IPC ignores forged destinations and rejects automatic-turn text and stale senders", { timeout: 6000 }, async () => {
  const f = await fixture(), seen: unknown[] = [];
  const workers = new HerdrWorkers({ ...f.options, onRequest: async (key, request) => {
    seen.push({ key, ...request }); return { ok: true, text: "sent" };
  } });
  try {
    const worker = await workers.open("group:oc_room");
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    await worker.run("REPLY", e => { if (e.type === "done") finish(); }, undefined,
      { userId: "member", chatId: "oc_room", chatType: "group" });
    await done;
    assert.deepEqual(seen, [
      { key: "group:oc_room", action: "reply", senderId: "member", path: "f", name: undefined, text: undefined },
      { key: "group:oc_room", action: "reply", senderId: undefined, path: "p", name: undefined, text: "done" },
    ]);
  } finally { await workers.close(); await f.cleanup(); }
});

test("a deferred reply follows the original group speaker once, even hours later; stop and revocation cancel it", { timeout: 8000 }, async t => {
  const f = await fixture();
  const seen: unknown[] = [];
  const workers = new HerdrWorkers({ ...f.options, onRequest: async (_, request) => {
    seen.push(request);
    return { ok: true, text: "" };
  } });
  try {
    const worker = await workers.open("group:original");
    async function run(text: string) {
      let finish!: () => void;
      const done = new Promise<void>(resolve => { finish = resolve; });
      await worker.run(text, e => { if (e.type === "done") finish(); }, undefined,
        { userId: text === "DEFER" ? "member" : "other", chatId: "original", chatType: "group" });
      await done;
    }
    await run("DEFER"); await run("RESUME");
    assert.deepEqual(seen, [], "a grant cannot enable automatic forwarding");
    await run("DEFER"); await worker.interrupt!(); await run("RETURN");
    assert.equal(seen.length, 0);
    await run("DEFER"); worker.revokeReplies!("member"); await run("RETURN");
    assert.equal(seen.length, 0);
    t.mock.timers.enable({ apis: ["Date"] });
    await run("DEFER"); worker.revokeReplies!("other"); t.mock.timers.tick(2 * 60 * 60_000); await run("RETURN");
    assert.deepEqual(seen, [{ action: "entry", senderId: "member", chatId: "original", replyText: "result" }]);
  } finally { await workers.close(); await f.cleanup(); }
});

test("offline Pi IPC: effective thinking persists before first turn, follows model, resets per chat", { timeout: 45000 }, async () => {
  const f = await fixture({ TEST_OFFLINE_PI: "1" });
  const model = { provider: "offline-test", id: "reasoning" };
  const options = { ...f.options, model, thinkingLevel: "low", startupTimeoutMs: 8000 };
  let workers = new HerdrWorkers(options);
  try {
    // Exercise the real CLI without depending on the SDK's changing model catalog.
    await writePrivateJson(join(f.root, "models.json"), { providers: {
      [model.provider]: {
        baseUrl: "http://127.0.0.1:1/v1", api: "openai-completions", apiKey: "offline",
        models: [
          { id: model.id, reasoning: true, thinkingLevelMap: { off: null, minimal: null } },
          { id: "plain", reasoning: false },
        ],
      },
    } });
    const state = await workers.thinking("ou_a");
    assert.deepEqual(state.model, model);
    assert.deepEqual(state.levels, ["low", "medium", "high"]);
    assert.equal(state.level, "low");
    const changed = await workers.thinking("ou_a", { model, level: "high" });
    assert.equal(changed.applied, true);
    assert.equal(changed.level, "high");
    assert.equal((await workers.thinking("ou_a", { model, level: "max" })).applied, false);
    assert.equal((await workers.thinking("ou_a", { model: { ...model, id: "other" }, level: "low" })).applied, false);
    assert.equal((await workers.thinking("ou_a")).level, "high");
    await workers.close();
    workers = new HerdrWorkers(options);
    assert.equal((await workers.thinking("ou_a")).level, "high");
    const stale = await workers.thinking("ou_a", { model, level: "low", runId: state.runId });
    assert.equal(stale.applied, false);
    assert.equal(stale.level, "high");
    assert.equal((await workers.thinking("ou_b")).level, "low");
    const plain = { provider: model.provider, id: "plain" };
    await workers.setModel("ou_a", plain);
    const off = await workers.thinking("ou_a");
    assert.deepEqual(off.model, plain);
    assert.deepEqual(off.levels, ["off"]);
    assert.equal(off.level, "off");
    await workers.reset("ou_a");
    assert.equal((await workers.thinking("ou_a")).level, "low");
  } catch (e) {
    console.error((await readFile(join(f.root, "offline.log"), "utf8").catch(() => "")).slice(-1200));
    throw e;
  } finally { await workers.close(); await f.cleanup(); }
});

test("model choices persist in native Pi history, including before the first prompt", { timeout: 10000 }, async () => {
  const f = await fixture(), chosen = { provider: "p", id: "chosen" };
  const options = { ...f.options, model: { provider: "p", id: "default" } };
  const first = new HerdrWorkers(options);
  let resumed: HerdrWorkers | undefined;
  try {
    await first.setModel("ou_a", chosen);
    await first.close();
    resumed = new HerdrWorkers(options);
    assert.deepEqual(await resumed.getModel("ou_a"), chosen);
    assert.equal(await resumed.getModel("ou_b"), undefined, "private selections are isolated");
    const otherApp = new HerdrWorkers({ ...options, appId: "cli_other" });
    assert.equal(await otherApp.getModel("ou_a"), undefined, "another app cannot inherit the choice");
    await otherApp.close();
    const worker = await resumed.open("ou_a");
    const launches = () => readFile(join(f.root, "creates.jsonl"), "utf8").then((text) => text.trim().split("\n").map((line) => JSON.parse(line)).filter((entry) => entry.action === "run"));
    let args = (await launches()).at(-1).args as string[];
    assert.equal(args[args.indexOf("--model") + 1], "p/chosen");
    await worker.run("keep this history", () => {});
    const path = resumed.list()[0]!.sessionFile;
    await resumed.setModel("ou_a", { provider: "p", id: "next" });
    assert.equal(SessionManager.open(path).getBranch().filter((entry) => entry.type === "custom_message").length, 1);
    await resumed.close();
    resumed = new HerdrWorkers(options);
    assert.deepEqual(await resumed.getModel("ou_a"), { provider: "p", id: "next" });
    await resumed.open("ou_a");
    args = (await launches()).at(-1).args;
    assert.equal(args[args.indexOf("--model") + 1], "p/next");
    await resumed.reset("ou_a");
    assert.equal(await resumed.getModel("ou_a"), undefined);
    await resumed.open("ou_a");
    args = (await launches()).at(-1).args;
    assert.equal(args[args.indexOf("--model") + 1], "p/default", "/new clears both history and model selection");
  } finally { await first.close(); await resumed?.close(); await f.cleanup(); }
});

test("real socket/subprocess bridge reuses users, preserves Unicode, filters wrong IDs and restores sessions", { timeout: 10000 }, async () => {
  const f = await fixture();
  const factory = new HerdrWorkers({ ...f.options, env: { TEST_READY_DELAY: "50" } });
  let resumed: HerdrWorkers | undefined;
  try {
    const [a, a2, b] = await Promise.all([factory.open("ou_a"), factory.open("ou_a"), factory.open("group:oc_a")]);
    assert.equal(a, a2); assert.notEqual(a, b);
    assert.equal(factory.list().length, 2);
    assert.notEqual(factory.list()[0]!.paneId, factory.list()[1]!.paneId);
    const tabs = (await readFile(join(f.root, "creates.jsonl"), "utf8")).trim().split("\n")
      .map(line => JSON.parse(line)).filter(entry => entry.action === "tab");
    assert.equal(tabs.length, 2, "one private tab and one group tab, no duplicate for the same chat");
    assert(tabs.every(tab => tab.workspace === "w1" && tab.focus === "--no-focus"));
    assert.notEqual(tabs[0].label, tabs[1].label);
    const events: WorkerEvent[] = [];
    const prompt = "你好🙂\n!this-is-not-shell\n'\"\\";
    let done!: () => void;
    const completed = new Promise<void>((resolve) => { done = resolve; });
    await a.run(prompt, (event) => { events.push(event); if (event.type === "done") done(); });
    await completed;
    assert(events.some((event) => event.type === "text" && event.text === "你好🙂"));
    assert.equal(events.at(-1)?.text, prompt);
    assert(!events.some((event) => event.text === "must-ignore"));
    const sessionFile = factory.list().find((pane) => pane.userId === "ou_a")!.sessionFile;
    assert.equal(JSON.parse((await readFile(sessionFile, "utf8")).trim().split("\n").at(-1)!).content, prompt);
    await factory.close();
    assert.equal(factory.list().length, 0);
    resumed = new HerdrWorkers(f.options);
    const again = await resumed.open("ou_a"); await again.run("follow-up", () => {});
    assert.equal(resumed.list()[0]!.sessionFile, sessionFile);
    assert.equal((await readFile(sessionFile, "utf8")).trim().split("\n").length, 3);
  } finally { await factory.close(); await resumed?.close(); await f.cleanup(); }
});

test("handoff does not wait for output; the next message and interrupt reach the same pane", { timeout: 10000 }, async () => {
  const f = await fixture(); const factory = new HerdrWorkers(f.options);
  try {
    const worker = await factory.open("ou_a");
    await worker.run("NO_OUTPUT", () => { throw new Error("unexpected output"); });
    await worker.run("NO_OUTPUT", () => {});
    await worker.interrupt!();
    assert.equal(await factory.open("ou_a"), worker);
    const history = await readFile(factory.list()[0]!.sessionFile, "utf8");
    assert.equal(history.trim().split("\n").length, 3);
  } finally { await factory.close(); await f.cleanup(); }
});

test("the background tab's worker is named even when ready arrives before launch acknowledgement", { timeout: 10000 }, async () => {
  const f = await fixture({ TEST_RUN_GATE: "1" });
  const workers = new HerdrWorkers(f.options);
  const opening = workers.open("ou_a");
  const release = () => writeFile(join(f.root, "release-run"), "");
  try {
    const readyDeadline = Date.now() + 2000;
    while (!workers.list()[0]?.connected && Date.now() < readyDeadline) await new Promise(done => setTimeout(done, 20));
    assert.equal(workers.list()[0]?.connected, true);
    assert.equal(workers.list()[0]?.paneId, undefined, "herdr has not acknowledged the launch");
    await release();
    await opening;
    const paneId = workers.list()[0]!.paneId!;
    const filename = join(f.root, `pane-${paneId.replace("w1:p", "")}.json`);
    let pane: { agent?: string; label: string } | undefined;
    const namingDeadline = Date.now() + 2000;
    while (!pane?.agent && Date.now() < namingDeadline) {
      try { pane = JSON.parse(await readFile(filename, "utf8")); }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; }
      if (!pane?.agent) await new Promise(done => setTimeout(done, 20));
    }
    assert(pane);
    assert.match(pane.label, /^lark-[a-f0-9]{10}$/);
    assert.equal(pane.agent, pane.label, "the ready worker is named in herdr's agents sidebar");
    await workers.close();
    assert.deepEqual((await readdir(f.root)).filter(file => /^pane-\d+\.json$/.test(file)), []);
  } finally { await release(); await workers.close(); await f.cleanup(); }
});

test("an unresolved controller workspace creates no tab, and a failed launch closes its root pane", { timeout: 10000 }, async () => {
  let f = await fixture({ TEST_CURRENT_FAIL: "1" });
  let workers = new HerdrWorkers(f.options);
  try {
    await assert.rejects(workers.open("ou_a"), /herdr pane current failed \(pane_not_found\)/);
    assert(!(await readdir(f.root)).includes("creates.jsonl"));
  } finally { await workers.close(); await f.cleanup(); }
  f = await fixture({ TEST_RUN_FAIL: "1" });
  workers = new HerdrWorkers(f.options);
  try {
    await assert.rejects(workers.open("ou_a"), /herdr pane run failed \(pane_not_found\)/);
    assert.deepEqual((await readdir(f.root)).filter(file => /^pane-\d+\.json$/.test(file)), []);
  } finally { await workers.close(); await f.cleanup(); }
});

test("missing project directory fails before invoking herdr or recreating it", async () => {
  const f = await fixture();
  const factory = new HerdrWorkers({ ...f.options, cwd: join(f.root, "missing-project") });
  try {
    await assert.rejects(factory.open("ou_a"), /project directory is unavailable/);
    assert.deepEqual((await readdir(f.root)).filter((name) => name.startsWith("pane-")), []);
    assert(!(await readdir(f.root)).includes("missing-project"));
  } finally { await factory.close(); await f.cleanup(); }
});

test("crashed worker rejects current prompt and is replaced on the next open", { timeout: 10000 }, async () => {
  const f = await fixture(); const factory = new HerdrWorkers(f.options);
  try {
    const first = await factory.open("ou_a");
    await assert.rejects(first.run("CRASH", () => {}), /exited|closed|connection/);
    const next = await factory.open("ou_a"); assert.notEqual(first, next);
    await next.run("recovered", () => {});
  } finally { await factory.close(); await f.cleanup(); }
});

test("closing while startup is pending rejects promptly and cleans resources", { timeout: 10000 }, async () => {
  const f = await fixture();
  const factory = new HerdrWorkers({ ...f.options, env: { TEST_READY_DELAY: "2000" } });
  try {
    const opening = factory.open("ou_a"); const rejected = assert.rejects(opening, /closed|cancelled/);
    await Promise.all([factory.close(), factory.close(), rejected]);
    assert.deepEqual(factory.list(), []);
    await assert.rejects(factory.open("ou_a"), /closed/);
  } finally { await factory.close(); await f.cleanup(); }
});

test("startup deadline cancels the pending handshake and permits a clean retry", { timeout: 10000 }, async () => {
  const f = await fixture();
  const env = { TEST_READY_DELAY: "5000" };
  const factory = new HerdrWorkers({ ...f.options, startupTimeoutMs: 1500, env });
  try {
    await assert.rejects(factory.open("ou_a"), /Timed out waiting for pi worker startup/);
    const calls = (await readFile(join(f.root, "calls.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert(calls.some(call => call[0] === "pane" && call[1] === "run"), "the worker started but did not become ready");
    assert.deepEqual(factory.list(), []);
    assert.deepEqual((await readdir(f.root)).filter(file => /^pane-\d+\.json$/.test(file)), []);
    env.TEST_READY_DELAY = "0";
    await factory.open("ou_a");
    assert.equal(factory.list()[0]?.connected, true);
  } finally { await factory.close(); await f.cleanup(); }
});

test("closing finds a moved worker pane through its agent name", { timeout: 10000 }, async () => {
  const f = await fixture(); const workers = new HerdrWorkers(f.options);
  try {
    await workers.open("ou_a");
    const { paneId } = workers.list()[0]!;
    const read = async (id: string) => {
      for (let i = 0; i < 50; i++) {
        try { return JSON.parse(await readFile(join(f.root, `pane-${id.replace("w1:p", "")}.json`), "utf8")); }
        catch (error) { if (!(error instanceof SyntaxError)) throw error; await new Promise((done) => setTimeout(done, 20)); }
      }
      throw new Error("pane state was not written");
    };
    for (let i = 0; i < 250 && !(await read(paneId!)).agent; i++) await new Promise((done) => setTimeout(done, 20));
    const { agent } = await read(paneId!);
    // The worker closes by name only once the rename's reply has reached it.
    const worker = (workers as any).entries.get("ou_a").worker;
    for (let i = 0; i < 250 && !worker.named; i++) await new Promise((done) => setTimeout(done, 20));
    assert.equal(worker.named, true, "the worker holds its agent name");
    // The user moves the pane to another workspace: herdr gives it a new id; the agent name follows.
    await rename(join(f.root, `pane-${paneId!.replace("w1:p", "")}.json`), join(f.root, "pane-50.json"));
    await writeFile(join(f.root, "moved.json"), JSON.stringify({ [agent]: "w1:p50" }));
    await workers.close();
    assert.deepEqual((await readdir(f.root)).filter((file) => /^pane-\d+\.json$/.test(file)), [], "the moved pane is closed");
  } finally { await workers.close(); await f.cleanup(); }
});

test("a closed worker cannot retry naming a reused pane", async () => {
  const f = await fixture({ TEST_NAME_ERROR: "agent_not_found" });
  const workers = new HerdrWorkers(f.options);
  try {
    await workers.open("ou_a");
    const pane = join(f.root, `pane-${workers.list()[0]!.paneId!.split(":p")[1]}.json`);
    await workers.close();
    delete process.env.TEST_NAME_ERROR;
    await writeFile(pane, JSON.stringify({ agent: "replacement" }));
    await new Promise(done => setTimeout(done, 1500)); // allow a pending rename retry
    assert.equal(JSON.parse(await readFile(pane, "utf8")).agent, "replacement");
  } finally { await workers.close(); await f.cleanup(); }
});

test("a worker that could not take its name is closed by its own pane id, never by name", { timeout: 10000 }, async () => {
  const f = await fixture({ TEST_NAME_ERROR: "agent_name_taken" }); const workers = new HerdrWorkers(f.options);
  try {
    await workers.open("ou_a");
    const { paneId } = workers.list()[0]!;
    // Another live agent already holds the worker's name, in pane w1:p77.
    await writeFile(join(f.root, "pane-77.json"), "{}");
    const name = `lark-${__panesTest__.sessionKey("cli_test", "ou_a").slice(0, 10)}`;
    await writeFile(join(f.root, "moved.json"), JSON.stringify({ [name]: "w1:p77" }));
    await new Promise((done) => setTimeout(done, 100));  // let the rename attempt settle
    await workers.close();
    const left = (await readdir(f.root)).filter((file) => /^pane-\d+\.json$/.test(file));
    assert.deepEqual(left, ["pane-77.json"], `closed ${paneId} only; the other agent's pane stays`);
  } finally { await workers.close(); await f.cleanup(); }
});
