// Real Pi sessions with direct local socket delivery. Only model responses are scripted.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createFauxCore, fauxAssistantMessage as reply } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import peer from "../../../packages/pi-peer/extensions/index.ts";

export async function lab(t, tools = ["peer", "write"]) {
  const root = mkdtempSync(join(tmpdir(), "peer-session-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  const sessions = [];
  t.after(async () => {
    for (const s of sessions) {
      await s.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      s.dispose();
    }
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(root, { force: true, recursive: true });
  });
  return async (name, script, extensions = [peer], file) => {
    const dir = mkdtempSync(join(root, "client-"));
    const manager = file ? SessionManager.open(file) : SessionManager.create(dir, dir);
    const fake = createFauxCore({});
    let notice, alias;
    const editor = { text: "" };
    const calls = [], warnings = [];
    fake.setResponses(script.map(step => ctx => {
      calls.push({ messages: ctx.messages });
      return typeof step === "function" ? step(ctx) : reply(step);
    }));
    const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
    const resourceLoader = new DefaultResourceLoader({
      cwd: dir, agentDir: dir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true,
      noThemes: true, noContextFiles: true, extensionFactories: extensions,
    });
    await resourceLoader.reload();
    assert.deepEqual(resourceLoader.getExtensions().errors, []);
    const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
    await modelRuntime.setRuntimeApiKey("openai", "test");
    modelRuntime.streamSimple = fake.streamSimple;
    const { session } = await createAgentSession({
      cwd: dir, modelRuntime, model: modelRuntime.getModel("openai", "gpt-4o"), thinkingLevel: "low",
      resourceLoader, settingsManager, sessionManager: manager, tools,
    });
    sessions.push(session);
    const send = async text => { await session.prompt(text); await session.waitForIdle(); };
    const polls = [];
    const clock = t.mock.method(globalThis, "setInterval", fn => { polls.push(fn); return { unref() {} }; });
    try {
      await session.bindExtensions({ mode: "tui",
        uiContext: {
          getEditorText: () => editor.text, notify(v, level) { notice = v; if (level === "warning") warnings.push(v); },
          setStatus(k, v) { if (k === "pi-peer") alias = v; },
        },
      });
      if (name) await send("/peer name " + name);
      else if (extensions.length > 1 && process.env.PI_SESSION_ENTRY === "managed") await send("/peer");
    } finally { clock.mock.restore(); }
    const receive = async () => {
      await new Promise(resolve => setTimeout(resolve, 25));
      await session.waitForIdle();
    };
    return { session, send, calls, dir, warnings, editor, alias: () => alias, notice: () => notice,
      polls, poll: () => {}, receive };
  };
}
