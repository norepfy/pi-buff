// Only run inside the disposable, permission-limited child created by run.py.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { createRequire } from "node:module";
import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as wait } from "node:timers/promises";

const [version, trust, start] = process.argv.slice(2);
const { TMPDIR: root, NODE_PATH: deps, PI_CODING_AGENT_DIR: agentDir } = process.env;
const cwd = process.cwd();
assert.equal(process.permission.has("child"), false);
assert.equal(process.permission.has("fs.write", deps), false);
assert.equal(process.version, "v22.24.0");
const sdk = join(deps, "@earendil-works/pi-coding-agent/dist/index.js");
const pi = await import(sdk);
assert.equal(pi.VERSION, version);
assert.equal(pi.getAgentDir(), agentDir);

const phases = {};
let row;
function begin(reason) {
  row = phases[reason] = { calls: {}, notices: [], errors: [], sends: [], background: 0, footers: 0 };
}
begin(start);
const count = (o, key) => o[key] = (o[key] ?? 0) + 1;
const paths = JSON.parse(readFileSync(join(root, "paths.json"), "utf8"));
const id = path => paths[relative(root, path)] ?? relative(root, path);

// Control only intervals created inside extension callbacks. In particular, drive
// both copies' polling loops, without depending on clock or scheduler jitter.
const owner = new AsyncLocalStorage();
const intervals = new Map();
const { setInterval, clearInterval } = globalThis;
globalThis.setInterval = (fn, ms, ...args) => {
  const key = owner.getStore();
  if (!key) return setInterval(fn, ms, ...args);
  const token = { unref() { return this; } };
  intervals.set(token, { key, ms, tick: () => owner.run(key, fn, ...args) });
  return token;
};
globalThis.clearInterval = token => {
  if (!intervals.delete(token)) clearInterval(token);
};
const active = () => [...intervals.values()].map(t => t.key + ":" + t.ms).sort();

const bus = pi.createEventBus();
bus.on("pi:background-events", () => row.background++);
const trusted = trust !== "untrusted";
const settingsManager = pi.SettingsManager.create(cwd, agentDir, { projectTrusted: trust === "direct" });
const loader = new pi.DefaultResourceLoader({
  cwd, agentDir, settingsManager, eventBus: bus, noContextFiles: true,
  onPackageProgress(event) { row.errors.push({ packageProgress: event }); },
  extensionsOverride(result) {
    if (row.loaded !== undefined) {
      row.leftoverIntervals = active();
      begin("reload");
    }
    row.loaded = []; // Pi attaches package metadata after this hook.
    row.errors.push(...result.errors, ...(result.warnings ?? []));
    for (const ext of result.extensions) {
      const key = id(ext.path);
      for (const [event, handlers] of ext.handlers) {
        for (const [i, original] of handlers.entries()) {
          handlers[i] = (...args) => {
            count(row.calls[key] ??= {}, event);
            return owner.run(key, original, ...args);
          };
        }
      }
    }
    return result;
  },
});
const uiContext = {
  theme: { fg: (_, text) => text },
  notify: (value, level) => row.notices.push({ level, value }),
  setStatus() {}, setWidget() {}, getEditorText: () => "",
  setFooter() { row.footers++; },
};

// Use the actual pi-lark consumer with a local fake approval surface. The tap
// counts offers and calls without selecting, suppressing or adding providers.
async function commands(lark) {
  const { createJiti } = createRequire(sdk)("jiti");
  const { runFlow } = await createJiti(sdk).import(join(dirname(lark.path), "flow.ts"));
  row.flows = {};
  for (const action of ["example.pick", "codex.quota"]) {
    const record = row.flows[action] = { offers: 0, calls: 0, prompts: 0 };
    const tap = {
      emit(channel, request) {
        assert.equal(channel, "pi:command:v1");
        bus.emit(channel, { ...request, offer(handler, opts) {
          record.offers++;
          request.offer((...args) => { record.calls++; return handler(...args); }, opts);
        } });
      },
    };
    const approvals = { async run(_transport, _card, _signal, accept) { record.prompts++; await accept(0); } };
    record.reply = await runFlow(tap, action, undefined, {}, { chatId: "local", userId: "fixture" },
      approvals, "en", new AbortController().signal, async () => {}, () => {}, async () => undefined);
  }
  row.otherOffers = {};
  for (const name of ["example.source", "codex.credits", "codex.fast", "codex.reset"]) {
    row.otherOffers[name] = 0;
    bus.emit("pi:command:v1", { name, offer: () => row.otherOffers[name]++ });
  }
}

const saved = join(root, "saved.json");
const previous = start === "resume" && JSON.parse(readFileSync(saved, "utf8"));
const manager = previous ? pi.SessionManager.open(previous.file) : pi.SessionManager.create(cwd, join(root, "sessions"));
if (previous) {
  assert.equal(manager.getSessionId(), previous.id);
  assert(manager.getBranch().some(e => e.message?.content === "offline fixture"));
}
let session;
const deliveries = [];
function intercept() {
  loader.getExtensions().runtime.sendMessage = (message, options) => {
    row.sends.push({ type: message.customType, trigger: options?.triggerTurn, keys: message.details?.keys });
    deliveries.push(message);
  };
}

async function observe(reason) {
  const runner = session.extensionRunner;
  const extensions = loader.getExtensions().extensions;
  row.trusted = settingsManager.isProjectTrusted();
  for (const { resolvedPath, sourceInfo: { source, scope, origin } } of extensions) {
    row.loaded.push({ path: relative(root, resolvedPath), source, scope, origin });
  }
  row.errors.push(...loader.getSkills().diagnostics);
  row.registrations = {};
  for (const ext of extensions) {
    row.registrations[id(ext.path)] = {
      tools: [...ext.tools.keys()], commands: [...ext.commands.keys()], flags: [...ext.flags.keys()],
    };
  }
  row.tools = Object.fromEntries(runner.getAllRegisteredTools().map(tool =>
    [tool.definition.name, id(extensions.find(e => e.tools.get(tool.definition.name) === tool).path)]));
  row.commands = runner.getRegisteredCommands().map(c => c.invocationName);
  row.errors.push(...runner.getCommandDiagnostics());
  row.grants = 0;
  bus.emit("openai:platform-grants:v2", () => row.grants++);
  const lark = extensions.find(e => id(e.path).endsWith("/lark"));
  if (lark) await commands(lark);
  // Look up bare names separately. If Pi suffixes commands, try each exposed
  // peer list once (no naming or contact), to expose competing session locks.
  const names = new Set(extensions.flatMap(e => [...e.commands.keys()]));
  row.missingBare = [...names].filter(name => !runner.getCommand(name));
  row.beforePeerList = row.notices.length;
  row.peerLists = [];
  for (const name of row.commands) {
    const peer = runner.getCommand(name);
    if (peer?.name !== "peer") continue;
    const ext = extensions.find(e => e.commands.get("peer")?.handler === peer.handler);
    row.peerLists.push(name);
    await owner.run(id(ext.path), peer.handler, "", runner.createCommandContext());
  }
  const emit = (type, event) => runner.emit({ type, ...event });
  await emit("turn_end", { outcome: "completed", entries: [], toolResults: [] });
  await emit("ui_prompt_start", { kind: "confirm", reason: "ui_prompt" });
  const file = join(root, "wake/inbox", manager.getSessionId(), reason + ".json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ source: "fixture", kind: "ready", count: 1, time: 1234567890 }));
  row.ticks = {};
  const poll = async () => {
    for (const item of [...intervals.values()]) {
      if (item.ms !== 1000) continue;
      count(row.ticks, item.key);
      await item.tick();
    }
  };
  row.intervals = active();
  await poll();
  row.busySends = row.sends.length;
  await emit("ui_prompt_end", { kind: "confirm", reason: "ui_prompt" });
  await poll();
  for (const message of deliveries.splice(0)) {
    await emit("agent_start");
    await emit("message_end", { message: { ...message, role: "custom" } });
    await emit("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }] } });
    await emit("agent_settled", { aborted: false });
  }
  await poll();
  row.inboxRemaining = existsSync(file);
  await wait(20);
}

try {
  await loader.reload(trust === "direct" ? {} : {
    resolveProjectTrust({ extensionsResult }) {
      row.bootstrap = extensionsResult.extensions.map(e => relative(root, e.resolvedPath));
      row.bootstrapOffers = 0;
      bus.emit("pi:command:v1", { name: "example.pick", offer: () => row.bootstrapOffers++ });
      return trusted;
    },
  });
  ({ session } = await pi.createAgentSession({
    cwd, agentDir, settingsManager, resourceLoader: loader, sessionManager: manager,
    sessionStartEvent: { type: "session_start", reason: start },
  }));
  intercept();
  await session.bindExtensions({ mode: "tui", uiContext, onError: error => row.errors.push(error) });
  await observe(start);
  if (!previous) {
    manager.appendMessage({ role: "user", content: "offline fixture", timestamp: Date.now() });
    writeFileSync(saved, JSON.stringify({ id: manager.getSessionId(), file: manager.getSessionFile() }));
  } else {
    await session.reload({ beforeSessionStart: intercept });
    await observe("reload");
  }
  await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  session.dispose();
  row.leftoverIntervals = active();
  await wait(20);
} catch (error) {
  row.fatal = error.stack;
  process.exitCode = 1;
} finally {
  writeFileSync(join(root, start + ".json"), JSON.stringify(phases));
}
