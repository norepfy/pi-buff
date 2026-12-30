import assert from "node:assert/strict";
import { chmod, copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BotController } from "../../../../packages/pi-lark/src/controller.ts";
import { HerdrWorkers } from "../../../../packages/pi-lark/src/panes.ts";
import { readConfigSnapshot, writePrivateJson } from "../../../../packages/pi-lark/src/storage.ts";
import type { BotConfig, WorkerResponse } from "../../../../packages/pi-lark/src/types.ts";
import workerExtension from "../../../../packages/pi-lark/src/worker-extension.ts";

test("the worker sees an opaque prefix, not target IDs; a later tool call uses the current delivery", { timeout: 10000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "lark-ref-")), stateDir = join(root, "lark");
  const herdr = join(root, "herdr");
  await copyFile(new URL("./fixtures/fake-herdr.cjs", import.meta.url), herdr);
  await chmod(herdr, 0o700);
  const env = process.env;
  // Do not launch a worker: connect the extension in this process with a fake Pi instead.
  process.env = { PATH: env.PATH, HOME: root, TMPDIR: root, PI_CODING_AGENT_DIR: root,
    HERDR_BIN_PATH: herdr, HERDR_ENV: "1", HERDR_PANE_ID: "w1:p0", TEST_RUN_NOOP: "1", TEST_PROBE_FAIL: "1" };
  const config: BotConfig = { version: 2, appId: "cli_test", appSecret: "test", adminId: "ou_admin",
    brand: "lark", commands: {}, allowlist: [], pushTarget: null };
  const workers = new HerdrWorkers({ cwd: root, stateDir, appId: config.appId, startupTimeoutMs: 5000,
    onRequest: (key, request, signal): Promise<WorkerResponse> => bot.handleWorkerRequest(key, request, signal) });
  const events = new Map<string, Function>(), prompts: any[] = [];
  const errors: unknown[] = [];
  const bot = new BotController({ config, stateDir, workers, onError: e => errors.push(e), transport: {
    async start() {}, async stop() {}, async send() { assert.fail("Unexpected send"); },
    async startStream() { assert.fail("Unexpected delivery"); },
  } });
  t.after(async () => {
    events.get("session_shutdown")?.();
    try { await bot.stop(); } finally {
      process.env = env;
      await rm(root, { recursive: true, force: true });
    }
    assert.deepEqual(errors, []);
  });
  await writePrivateJson(join(stateDir, "config.json"), config);
  await bot.start();
  const submit = (id: string, text: string, mentionedUsers?: Record<string, string>) =>
    bot.receive({ id, text, managementText: text, userId: "ou_admin", chatId: "oc_here", mentionedUsers });
  await submit("ask", "Allow one of @_user_10 and @_user_2", { "@_user_10": "ou_alice", "@_user_2": "ou_bob" });

  // The fixture records the quoted launch arguments but never runs them.
  let launch: string | undefined;
  for (let i = 0; i < 200 && !launch; i++) {
    const calls = await readFile(join(root, "calls.jsonl"), "utf8").catch(() => "");
    launch = calls.match(/'([^']+\/launch\.json)'/)?.[1];
    if (!launch) await delay(10);
  }
  assert.ok(launch);
  const settings = JSON.parse(await readFile(launch, "utf8")).env;
  for (const key of ["PI_LARK_SOCKET", "PI_LARK_RUN_ID", "PI_LARK_TOKEN"]) process.env[key] = settings[key];
  let manage: any;
  workerExtension({
    on(name: string, handler: Function) { events.set(name, handler); },
    events: { emit() {} },
    registerTool(tool: any) { if (tool.name === "lark_manage") manage = tool; },
    sendMessage(message: any) { prompts.push(message); },
  } as never);
  events.get("session_start")!({}, {
    ui: { setStatus() {} }, abort() {}, shutdown() {}, isIdle: () => true, hasPendingMessages: () => false,
  });
  await bot.drain();
  const start = (i: number) => events.get("message_start")!({ message: { ...prompts[i], role: "custom" } });
  start(0);
  const prefix = prompts[0].content.match(/m[0-9a-f]+:/)?.[0];
  assert.ok(prefix);
  assert.doesNotMatch(JSON.stringify(prompts[0]), /ou_alice|ou_bob/);
  events.get("agent_settled")!({});
  await submit("clarify", "The second person from before.");
  await bot.drain();
  start(1);
  const call = (target: string) => manage.execute("call", { operation: "allow-user", targets: [target] });
  await assert.rejects(call("@_user_2"));
  const granted = await call(prefix + "@_user_2");
  assert.ok(granted.content[0].text.includes("ou_bob"));
  assert.deepEqual((await readConfigSnapshot(stateDir))!.config.allowlist, ["ou_bob"]);
  events.get("agent_settled")!({});
  await assert.rejects(call(prefix + "@_user_10"));
});
