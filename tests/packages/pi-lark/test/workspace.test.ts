import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { BotController } from "../../../../packages/pi-lark/src/controller.ts";
import { writePrivateJson } from "../../../../packages/pi-lark/src/storage.ts";
import type { BotConfig } from "../../../../packages/pi-lark/src/types.ts";

const scope = "calendar:calendar.event:read";
const device = {
  verification_uri_complete: "https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=123&user_code=ABC",
  device_code: "private_device", interval: 1, expires_in: 60,
};
const token = { access_token: "private_token", scope, expires_in: 3600 };
const account = (id: string) => ({ code: 0, data: { open_id: id } });
const user = { args: ["calendar", "+agenda"], userScopes: [scope] };

async function fixture(t: TestContext, replies: unknown[] = []) {
  const stateDir = await mkdtemp(join(tmpdir(), "lark-workspace-"));
  const config: BotConfig = {
    version: 2, locale: "en", brand: "feishu", appId: "cli_test", appSecret: "private_secret",
    adminId: "ou_admin", allowlist: ["ou_a", "ou_b"], groups: [], commands: {},
  };
  const save = () => writePrivateJson(join(stateDir, "config.json"), config);
  await save();
  const sent: { chat: string; text: string }[] = [];
  const cards: { chat: string; id: string; card: any }[] = [];
  const updates = new Map<string, string>();
  const journal = join(stateDir, "cli.jsonl");
  await writeFile(journal, "");
  const invocations = async () => (await readFile(journal, "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line));
  const calls: { url: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply instanceof Response ? reply : Response.json(reply);
  });
  const workers = new Map<string, { run(): Promise<void>; close(): Promise<void> }>();
  const controller = new BotController({
    config, stateDir,
    transport: {
      async start() {}, async stop() {}, async tenantToken() { return "private_bot"; },
      async send(chat, text) { sent.push({ chat, text }); return "message"; },
      async sendCard(chat, card) {
        const id = "card-" + cards.length;
        cards.push({ chat, id, card }); return id;
      },
      async updateCard(id, card) { updates.set(id, JSON.stringify(card)); },
      async startStream() { return { async update() {}, async close() {} }; },
    },
    workers: {
      async open(key) {
        if (!workers.has(key)) workers.set(key, { async run() {}, async close() {} });
        return workers.get(key)!;
      },
      async close() { workers.clear(); }, async reset(key) { workers.delete(key); },
    },
  });
  const env = { ...process.env };
  t.after(async () => {
    await controller.stop();
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await rm(stateDir, { recursive: true, force: true });
  });
  const personal = join(stateDir, "personal");
  await writeFile(personal, "original");
  Object.assign(process.env, {
    HOME: stateDir, PATH: stateDir + ":" + env.PATH, LARKSUITE_CLI_CONFIG_DIR: personal,
    LARKSUITE_CLI_USER_ACCESS_TOKEN: "ambient", LARKSUITE_CLI_AUTH_PROXY: "ambient",
  });
  // Exercise lazy install and the actual subprocess environment without a network.
  const cli = `#!${process.execPath}
const e = process.env;
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(journal)}, JSON.stringify({args,identity:e.LARKSUITE_CLI_STRICT_MODE})+"\\n");
if (args[0] === "base" && args[1] === "+record-delete" && !args.includes("--yes")) {
  if (args.includes("partial")) console.log(JSON.stringify({deleted:"rec_1",token:e.LARKSUITE_CLI_TENANT_ACCESS_TOKEN}));
  console.error(JSON.stringify({error:{type:"confirmation",subtype:"confirmation_required",risk:"high-risk-write",action:"base +record-delete"}}));
  process.exit(10);
}
if (args.includes("uncertain")) process.exit(1);
if (process.argv.includes("api-error")) {
  console.error(JSON.stringify({error:{code:12345,message:"private_token"}}));
  process.exit(1);
}
if (process.argv.includes("oversize")) { console.log("x".repeat(100000)); }
if (process.argv.includes("download")) require("node:fs").writeFileSync("report.pdf", "report");
if (process.argv.includes("expired")) {
  console.error("time zone warning");
  console.error(JSON.stringify({error:{type:"authentication",message:"private_token"}},null,2));
  process.exit(1);
}
if (process.argv.includes("partial")) {
  console.error("time zone warning (private detail)");
  console.log(JSON.stringify({ok:false,created:"item1",token:e.LARKSUITE_CLI_TENANT_ACCESS_TOKEN}));
  process.exit(1);
}
if (process.argv.includes("missing")) {
  console.error("time zone warning");
  console.error(JSON.stringify({error:{type:"authorization",missing_scopes:["docs:document","docs:document:read"],message:"private_bot"}},null,2));
  process.exit(1);
}
console.log(JSON.stringify({
  id:e.LARKSUITE_CLI_APP_ID, identity:e.LARKSUITE_CLI_STRICT_MODE,
  bot:e.LARKSUITE_CLI_TENANT_ACCESS_TOKEN, user:e.LARKSUITE_CLI_USER_ACCESS_TOKEN,
  secret:e.LARKSUITE_CLI_APP_SECRET, proxy:e.LARKSUITE_CLI_AUTH_PROXY, config:e.LARKSUITE_CLI_CONFIG_DIR, args:process.argv.slice(2)
}));`;
  await writeFile(join(stateDir, "npm"), `#!${process.execPath}
const fs = require("node:fs");
const root = "./node_modules/@larksuite/cli/";
if (process.env.LARKSUITE_CLI_USER_ACCESS_TOKEN) process.exit(2);
fs.mkdirSync(root + "scripts", {recursive:true});
fs.mkdirSync(root + "bin");
fs.writeFileSync(root + "scripts/run.js", "");
fs.writeFileSync(root + "bin/lark-cli", ${JSON.stringify(cli)}, {mode:0o700});`, { mode: 0o700 });
  await controller.start();
  for (const id of ["ou_a", "ou_b"]) await controller.receive({ id, userId: id, chatId: "dm-" + id, chatType: "p2p", text: "hi" });
  await controller.receive({ id: "group", userId: "ou_a", chatId: "oc_group", chatType: "group", mentionedBot: true, text: "hi" });
  await controller.drain();
  const run = (key: string, senderId: string, command: { args: string[]; userScopes?: string[] }, signal?: AbortSignal) =>
    controller.handleWorkerRequest(key, { action: "workspace", senderId, ...command }, signal);
  return { calls, sent, run, save, config, personal, controller, cards, updates, invocations };
}

test("entry checks use normal access without prompting and respect cancellation", async t => {
  const { controller, cards, sent } = await fixture(t);
  const admin = "ou_admin", chat = "dm-admin";
  await controller.receive({ id: "admin", userId: admin, chatId: chat, chatType: "p2p", text: "hi" });
  await controller.drain();
  const run = (key: string, senderId: string, chatId: string, signal?: AbortSignal) =>
    controller.handleWorkerRequest(key, { action: "entry", senderId, chatId }, signal);
  assert.equal((await run("ou_a", "ou_a", "dm-ou_a")).ok, true);
  assert.equal((await run("ou_a", "ou_b", "dm-ou_a")).ok, false);
  assert.equal((await run("group:oc_group", "ou_a", "oc_group")).ok, true);
  assert.equal((await run("group:oc_group", "ou_a", "wrong")).ok, false);
  assert.equal((await run("group:oc_group", admin, "oc_group")).ok, false);
  assert.equal((await run(admin, admin, "switched")).ok, false);
  assert.equal((await run(admin, admin, chat)).ok, true);
  assert.equal((await run(admin, admin, chat, AbortSignal.abort())).ok, false);
  assert.equal((await run(admin, admin, chat)).ok, true);
  assert.equal(cards.length, 0);
});

test("entry grants are scoped to the actual speaker, independent of group grants and bot settings", async t => {
  const { controller, config, save, cards, sent } = await fixture(t);
  const chatId = "oc_group", key = "group:" + chatId;
  const input = (id: string, userId: string, mentionedBot = true) =>
    controller.receive({ id, userId, chatId, chatType: "group", mentionedBot, text: "contact neo" });
  const run = (senderId: string) =>
    controller.handleWorkerRequest(key, { action: "entry", senderId, chatId });
  const member = "ou_member";
  await input("denied", member);
  await controller.drain();
  assert.equal((await run(member)).ok, false);
  config.groups = [chatId]; await save();
  await input("silent", member, false);
  await controller.drain();
  assert.equal((await run(member)).ok, false);
  await input("group-only", member);
  await input("individual", "ou_a");
  await controller.drain();
  assert.equal((await run(member)).ok, true);
  assert.equal((await controller.handleWorkerRequest(key, { action: "manage", senderId: member, chatId, operation: "set-here" })).ok, false);
  assert.equal(cards.length, 0);
  config.groups = []; await save();
  assert.equal((await run(member)).ok, false);
  assert.equal((await run("ou_a")).ok, true);
  config.allowlist = ["ou_b"]; await save();
  assert.equal((await run("ou_a")).ok, false);
  assert.equal((await controller.handleWorkerRequest("ou_a", { action: "entry", senderId: "ou_a", chatId: "dm-ou_a" })).ok, false);
  assert.deepEqual(sent, []);
});

test("workspace: bot only in groups, isolated native CLI, no inherited login or CLI management", async t => {
  const f = await fixture(t);
  const group = "group:oc_group";
  assert.match((await f.run(group, "ou_a", user)).text, /DM/);
  assert.equal((await f.run("ou_a", "ou_b", user)).ok, false);
  for (const args of [["im","+messages-send"], ["auth","login"], ["config","show"], ["api","GET","/"], ["docs","--profile=x"], ["docs","--as","user"]])
    assert.equal((await f.run("ou_a", "ou_a", { args })).ok, false);
  const discovery = await f.run("ou_a", "ou_a", { args: ["schema", "drive.quota_details.get"] });
  assert.equal(discovery.ok, true);
  assert.equal(JSON.parse(discovery.text).identity, undefined);
  const args = ["docs", "+fetch", "--doc", "with space; echo ignored"];
  const result = await f.run(group, "ou_a", { args });
  assert.equal(result.ok, true, result.text);
  const { config, ...data } = JSON.parse(result.text);
  assert.deepEqual(data, { identity: "bot", id: "cli_test", bot: "[REDACTED]", args });
  assert.notEqual(config, f.personal);
  assert.equal(await readFile(f.personal, "utf8"), "original");
  assert.equal(f.calls.length, 0);
  const missing = await f.run(group, "ou_a", { args: ["docs", "missing"] });
  assert.match(missing.text, /scope-apply.*cli_test.*docs%3Adocument%3Aread/);
  assert.doesNotMatch(missing.text, /private|%2C|docs%3Adocument(?!%3Aread)/);
  const rejected = await f.run(group, "ou_a", { args: ["task", "api-error"] });
  assert.equal(rejected.ok, false);
  assert.match(rejected.text, /12345/);
  assert.doesNotMatch(rejected.text, /private/);
  const partial = await f.run(group, "ou_a", { args: ["task", "partial"] });
  assert.equal(partial.ok, false);
  assert.match(partial.text, /partial/i);
  assert.match(partial.text, /item1/);
  assert.doesNotMatch(partial.text, /private|time zone warning/);
});

test("workspace: Drive uses the requested personal grant, not a card or a metadata lookup", { timeout: 6000 }, async t => {
  const scope = "space:document:delete";
  const f = await fixture(t, [device, { ...token, scope }, account("ou_a")]);
  const args = ["drive", "+delete", "--file-token", "docxABC", "--type", "docx", "--yes", "--format", "json"];
  const command = { args, userScopes: [scope] };
  assert.equal((await f.run("group:oc_group", "ou_a", command)).ok, false);
  assert.equal((await f.run("ou_a", "ou_b", command)).ok, false);
  assert.equal(f.calls.length, 0);
  const result = await f.run("ou_a", "ou_a", command);
  assert.ok(result.ok, result.text);
  assert.equal((f.calls[0].init.body as URLSearchParams).get("scope"), scope);
  assert.deepEqual(await f.invocations(), [{ args, identity: "user" }]);
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.cards, []);
});

test("workspace: calendar deletion, preview and CLI challenges pass through once, without cards", { timeout: 6000 }, async t => {
  const f = await fixture(t);
  const run = (args: string[]) => f.run("group:oc_group", "ou_a", { args });
  const calendar = ["calendar", "events", "delete", "--calendar-id", "shared", "--event-id", "ev_1"];
  const preview = [...calendar, "--dry-run"];
  const base = ["base", "+record-delete", "--base-token", "abc", "--table-id", "table", "--record-id", "rec_1"];
  assert.ok((await run(preview)).ok);
  assert.ok((await run(calendar)).ok);
  const challenge = await run(base);
  assert.equal(challenge.ok, false);
  assert.match(challenge.text, /--yes/);
  const write = [...base, "--yes"];
  assert.ok((await run(write)).ok);
  const partial = [...base.slice(0, -1), "partial"];
  const batch = await run(partial);
  assert.equal(batch.ok, false);
  assert.match(batch.text, /rec_1/);
  assert.doesNotMatch(batch.text, /private|--yes/);
  const uncertain = [...calendar.slice(0, -1), "uncertain"];
  const failed = await run(uncertain);
  assert.equal(failed.ok, false);
  assert.match(failed.text, /\b1\b/);
  assert.match(failed.text, /verify|unknown/i);
  assert.deepEqual(await f.invocations(), [preview, calendar, base, write, partial, uncertain].map(args => ({ args, identity: "bot" })));
  assert.deepEqual([f.cards, f.sent], [[], []]);
});

for (const reason of ["timeout", "stop", "new", "revoke", "disconnect", "shutdown"]) {
  test("optional card cannot return a stale answer after " + reason, async t => {
    const f = await fixture(t);
    const abort = new AbortController();
    const chatId = "dm-ou_a", senderId = "ou_a";
    const pending = f.controller.handleWorkerRequest(senderId, {
      action: "card", chatId, senderId, card: { title: "Continue?" },
    }, abort.signal);
    await t.waitFor(() => assert.ok(f.cards.length));
    const { id, card } = f.cards[0];
    const confirm = card.body.elements.find((e: any) => e.behaviors?.[0].value.action === "confirm").behaviors[0].value;
    if (reason === "timeout") {
      const future = Date.now() + 121_000;
      t.mock.method(Date, "now", () => future);
    } else if (reason === "revoke") {
      f.config.allowlist = []; await f.save();
    } else if (reason === "disconnect") abort.abort();
    else if (reason === "shutdown") await f.controller.stop();
    else {
      await f.controller.receive({ id: reason, userId: senderId, chatId, chatType: "p2p", text: "/" + reason });
      await f.controller.drain();
    }
    await f.controller.handleCardAction(id, chatId, senderId, confirm);
    assert.equal((await pending).ok, false);
    assert.doesNotMatch(f.updates.get(id)!, /button/);
    assert.deepEqual(await f.invocations(), []);
  });
}

test("workspace: default/primary agenda requires explicit userScopes in an authorized DM without implicit auth, cached reuse, or bot fallback", async t => {
  const f = await fixture(t, [device, { ...token, scope: "auth:user.id:read " + scope }, account("ou_a")]);
  const agenda = { args: ["calendar", "+agenda"] };
  // Group and DM calls omitting userScopes are rejected with an actionable request and never initiate OAuth or fall back to bot.
  for (const [key, options] of [
    ["group:oc_group", []],
    ["group:oc_group", ["--calendar-id", "primary"]],
    ["ou_a", []],
    ["ou_a", ["--calendar-id=primary"]],
    ["ou_a", ["--calendar-id", "primary"]],
    ["ou_a", ["--calendar-id", ""]],
  ] as const) {
    const res = await f.run(key, "ou_a", { args: [...agenda.args, ...options] });
    assert.equal(res.ok, false);
    assert.match(res.text, /DM/);
    assert.match(res.text, /userScopes/);
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.sent.length, 0);
  assert.deepEqual(await f.invocations(), []);

  // Help and shared calendars keep working without userScopes.
  for (const helpFlag of ["--help", "-h"]) {
    assert.equal((await f.run("ou_a", "ou_a", { args: [...agenda.args, helpFlag] })).ok, true);
    assert.equal((await f.run("group:oc_group", "ou_a", { args: [...agenda.args, helpFlag] })).ok, true);
  }
  for (const [key, options] of [
    ["group:oc_group", ["--calendar-id", "shared"]],
    ["ou_a", ["--calendar-id=shared"]],
  ] as const) {
    const shared = await f.run(key, "ou_a", { args: [...agenda.args, ...options] });
    assert.equal(shared.ok, true, shared.text);
    assert.equal(JSON.parse(shared.text).identity, "bot");
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.sent.length, 0);

  // Explicit userScopes in an authorized DM authorize once and reuse the cached grant only when scopes are passed explicitly.
  for (const options of [[], ["--calendar-id=primary"], ["--calendar-id", "primary"]]) {
    const result = await f.run("ou_a", "ou_a", { args: [...agenda.args, ...options], userScopes: [scope] });
    assert.equal(result.ok, true, result.text);
    assert.equal(JSON.parse(result.text).identity, "user");
  }
  assert.equal(f.sent.length, 1);
  assert.equal(f.calls.length, 3);
  assert.equal((f.calls[0].init.body as URLSearchParams).get("scope"), scope);

  // Even with a valid cached personal grant, omitting userScopes still refuses without reusing the grant, starting OAuth, or running as bot.
  const callsBefore = (await f.invocations()).length;
  for (const options of [[], ["--calendar-id=primary"], ["--calendar-id", "primary"]]) {
    const omitted = await f.run("ou_a", "ou_a", { args: [...agenda.args, ...options] });
    assert.equal(omitted.ok, false);
    assert.match(omitted.text, /DM/);
    assert.match(omitted.text, /userScopes/);
  }
  assert.equal(f.sent.length, 1);
  assert.equal(f.calls.length, 3);
  assert.equal((await f.invocations()).length, callsBefore);

  // Group restrictions, --as rejection, and access revocation remain enforced.
  assert.match((await f.run("group:oc_group", "ou_a", { args: agenda.args, userScopes: [scope] })).text, /DM/);
  assert.match((await f.run("ou_a", "ou_a", { args: [...agenda.args, "--as", "user"] })).text, /userScopes/);
  f.config.allowlist = [];
  await f.save();
  const revoked = await f.run("ou_a", "ou_a", agenda);
  assert.equal(revoked.ok, false);
  assert.match(revoked.text, /permissions|Interrupted/i);
  assert.doesNotMatch(revoked.text, /userScopes/);
  assert.equal((await f.invocations()).length, callsBefore);
});

test("workspace: verified grants survive A→B→A, but server extras do not authorize another task silently", async t => {
  const other = "drive:drive:readonly";
  const both = { ...token, scope: scope + " " + other };
  const f = await fixture(t, [device, both, account("ou_a"), device, both, account("ou_a")]);
  for (const action of [user, { args: ["drive", "files", "list"], userScopes: [other] }, user]) {
    assert.ok((await f.run("ou_a", "ou_a", action)).ok);
  }
  assert.equal(f.sent.length, 2);
  assert.equal(f.calls.length, 6);
});

test("workspace: retry only transient account checks, not token exchange or writes", async t => {
  const f = await fixture(t, [device, token, new TypeError("offline"), new Response("busy", {status:503}), account("ou_a")]);
  const result = await f.run("ou_a", "ou_a", user);
  assert.equal(result.ok, true, result.text);
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.calls.map(c => c.init.method), ["POST", "POST", "GET", "GET", "GET"]);
});

test("workspace: warning before CLI auth error invalidates cached login without echoing secrets", async t => {
  const f = await fixture(t, [device, token, account("ou_a"), device, token, account("ou_a")]);
  const result = await f.run("ou_a", "ou_a", { ...user, args: ["calendar", "expired"] });
  assert.match(result.text, /authorization expired/);
  assert.doesNotMatch(result.text, /private/);
  assert.equal((await f.run("ou_a", "ou_a", user)).ok, true);
  assert.equal(f.sent.length, 2);
});

test("workspace: oversized output is distinct from a partial write", async t => {
  const f = await fixture(t);
  const big = await f.run("ou_a", "ou_a", { args: ["schema", "oversize"] });
  assert.equal(big.ok, false);
  assert.match(big.text, /too large/);
  assert.doesNotMatch(big.text, /partial success|xxxxx/);
});

test("workspace: downloads survive cleanup in separate private directories, not the CLI home", async t => {
  const f = await fixture(t);
  const dirs = new Set<string>();
  for (const key of ["ou_a", "ou_b"]) {
    const result = await f.run(key, key, { args: ["drive", "download"] });
    assert.equal(result.ok, true, result.text);
    const [output, dir] = result.text.trim().split("\nDownload directory: ");
    assert.ok(dir);
    assert.equal(await readFile(join(dir, "report.pdf"), "utf8"), "report");
    assert.notEqual(JSON.parse(output).config, dir);
    dirs.add(dir);
  }
  assert.equal(dirs.size, 2);
});

test("workspace: sends one DM link, polls, resumes with verified user only, never borrows another login", async t => {
  const f = await fixture(t, [device, {error:"authorization_pending"}, token, account("ou_a"), device, token, account("ou_a")]);
  const first = await f.run("ou_a", "ou_a", user);
  assert.equal(first.ok, true, first.text);
  const data = JSON.parse(first.text);
  assert.equal(data.identity, "user");
  assert.equal(data.user, "[REDACTED]");
  assert.equal(data.bot, undefined);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].chat, "dm-ou_a");
  assert.ok(f.sent[0].text.includes("](" + device.verification_uri_complete + ")"));
  assert.doesNotMatch(JSON.stringify([f.sent, first]), /private_/);
  assert.deepEqual(f.calls.map(c => c.url), [
    "https://accounts.feishu.cn/oauth/v1/device_authorization",
    "https://accounts.feishu.cn/oauth/v3/token", "https://accounts.feishu.cn/oauth/v3/token",
    "https://open.feishu.cn/open-apis/authen/v1/user_info",
  ]);
  assert.equal((f.calls[0].init.body as URLSearchParams).get("scope"), scope);
  assert.equal((f.calls[1].init.body as URLSearchParams).get("device_code"), device.device_code);
  assert.equal((await f.run("ou_a", "ou_a", user)).ok, true);
  assert.equal(f.calls.length, 4);
  assert.match((await f.run("ou_b", "ou_b", user)).text, /account/);
  assert.equal(f.sent[1].chat, "dm-ou_b");
  assert.equal(f.calls.length, 7);
});

test("workspace: renamed stop bypasses pending personal authorization", async t => {
  const f = await fixture(t, [device, token, account("ou_a")]);
  f.config.defaults = ["new"];
  f.config.commands.adminStop = { action: "session.stop", access: "admin" };
  f.config.commands.halt = { action: "session.stop" };
  await f.save();
  await f.controller.receive({ id: "help", userId: "ou_a", chatId: "dm-ou_a", text: "/help" });
  await f.controller.drain();
  f.sent.length = 0;
  const pending = f.run("ou_a", "ou_a", user);
  await t.waitFor(() => assert.ok(f.sent.length));
  assert.match(f.sent[0]!.text, /\/halt/);
  assert.doesNotMatch(f.sent[0]!.text, /\/stop|\/adminStop/);
  await f.controller.receive({ id: "stop", userId: "ou_a", chatId: "dm-ou_a", text: "/halt" });
  await f.controller.drain();
  assert.match((await pending).text, /Interrupted/);
  assert.equal(f.calls.length, 1);
});

test("workspace: /stop in the originating DM cancels authorization before token exchange", async t => {
  const f = await fixture(t, [device, token, account("ou_a")]);
  const pending = f.run("ou_a", "ou_a", user);
  while (!f.sent.length) await new Promise(r => setTimeout(r, 10));
  await f.controller.receive({ id: "stop", userId: "ou_a", chatId: "dm-ou_a", chatType: "p2p", text: "/stop" });
  await f.controller.drain();
  assert.match((await pending).text, /Interrupted/);
  assert.equal(f.calls.length, 1);
});

test("workspace: reject, expiry, interruption and access revocation never resume a command", async t => {
  const f = await fixture(t, [device, {error:"access_denied"}, {...device,expires_in:0}, device, device, token, account("ou_a")]);
  assert.match((await f.run("ou_a", "ou_a", user)).text, /declined/);
  assert.match((await f.run("ou_a", "ou_a", user)).text, /expired/);
  const abort = new AbortController();
  const pending = f.run("ou_a", "ou_a", user, abort.signal);
  while (f.sent.length < 2) await new Promise(r => setTimeout(r, 10));
  abort.abort();
  assert.match((await pending).text, /Interrupted/);
  const late = f.run("ou_a", "ou_a", user);
  while (f.sent.length < 3) await new Promise(r => setTimeout(r, 10));
  f.config.allowlist = [];
  await f.save();
  assert.match((await late).text, /permissions|Interrupted/);
  assert.equal((await f.run("ou_a", "ou_a", { args: ["docs","--help"] })).ok, false);
  assert.deepEqual(await f.invocations(), []);
});
