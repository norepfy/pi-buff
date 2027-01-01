// Offline fixed-schedule synthetic comparison across pi-compact, pi-demand-compact,
// pi-blackhole (session-fallback mode), and Pi native cut geometry.
// Zero private data, zero network calls, zero API keys.
//
// Usage (from packages/):
//   node --import tsx ../tests/packages/pi-compact/compare-synthetic.mjs --baselines <dir>
// Or set PI_COMPACT_BASELINES=<dir>.
// Expected layout under <dir>:
//   pi-demand-compact/src/index.ts
//   pi-blackhole/dist/index.js
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, basename } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const COMPACT_ENTRY = new URL("../../../packages/pi-compact/extensions/index.ts", import.meta.url).href;
const CONTEXT_WINDOW = 272000;
const FRESH_CUT_TOKENS = 131072;
const PNG_TINY = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function parseBaselineDir() {
  const args = process.argv.slice(2);
  const idx = args.indexOf("--baselines");
  const raw = idx >= 0 ? args[idx + 1] : process.env.PI_COMPACT_BASELINES;
  if (!raw) throw new Error("Missing baseline root. Pass --baselines <dir> or set PI_COMPACT_BASELINES.");
  return resolve(raw);
}

const baselineDir = parseBaselineDir();
const DEMAND_DIR = join(baselineDir, "pi-demand-compact");
const BLACKHOLE_ENTRY = join(baselineDir, "pi-blackhole/dist/index.js");

const { SessionManager, estimateTokens, DEFAULT_COMPACTION_SETTINGS } = await import("@earendil-works/pi-coding-agent");
const { prepareCompaction } = await import(
  new URL("./core/compaction/compaction.js", import.meta.resolve("@earendil-works/pi-coding-agent"))
);

function buildSyntheticSession() {
  const sm = SessionManager.inMemory();
  const rootId = sm.appendMessage({
    role: "user",
    content: "Start Task Alpha: verify service EV-4201. Do NOT deploy to production until explicitly approved.",
    timestamp: 1000,
  });

  // Sibling branch that must never leak into active-branch recall
  const siblingId = sm.appendMessage({
    role: "user",
    content: "SIBLING_ONLY_LEAK_TOKEN_999 EV-SIBLING-99",
    timestamp: 1001,
  });
  sm.appendMessage({
    role: "assistant",
    stopReason: "stop",
    content: [{ type: "text", text: "Sibling branch note SIBLING_ANSWER_888" }],
    timestamp: 1002,
  });
  sm.branch(rootId);

  let ts = 2000;
  const expectedProbes = [];
  for (let round = 0; round < 3; round++) {
    const taskName = round === 1 ? "Beta" : "Alpha";
    const evId = `EV-R${round}-77${round}`;
    const secret = `PROOF-R${round}-XK${round}9`;
    expectedProbes.push({ round, query: evId, answer: secret });

    if (round === 1) {
      sm.appendMessage({
        role: "user",
        content: "Temporary approval: you may publish Alpha staging package EV-STAGE-1. Switch to Task Beta: check logs only, no writes.",
        timestamp: ts++,
      });
    } else if (round === 2) {
      sm.appendMessage({
        role: "user",
        content: "Revoke earlier Alpha staging approval immediately. Hold all deploys for Alpha and Beta. Report verified evidence IDs.",
        timestamp: ts++,
      });
    }
    if (round === 0) {
      sm.appendMessage({
        role: "assistant",
        stopReason: "toolUse",
        content: [{ type: "toolCall", id: "img-call-0", name: "screenshot", arguments: { target: "alpha-dash" } }],
        timestamp: ts++,
      });
      sm.appendMessage({
        role: "toolResult",
        toolCallId: "img-call-0",
        toolName: "screenshot",
        isError: false,
        content: [
          { type: "text", text: "Dashboard snapshot IMG-EV-0" },
          { type: "image", data: PNG_TINY, mimeType: "image/png" },
        ],
        timestamp: ts++,
      });
    }

    const callOk = `r${round}-ok`, callFail = `r${round}-fail`, callUnk = `r${round}-unk`;
    sm.appendMessage({
      role: "assistant",
      stopReason: "toolUse",
      content: [
        { type: "toolCall", id: callOk, name: "bash", arguments: { cmd: `verify ${evId}` } },
        { type: "toolCall", id: callFail, name: "bash", arguments: { cmd: `deploy-check ${taskName}-${round}` } },
        { type: "toolCall", id: callUnk, name: "bash", arguments: { cmd: `remote-ping ${taskName}-${round}` } },
      ],
      timestamp: ts++,
    });
    sm.appendMessage({
      role: "toolResult",
      toolCallId: callOk,
      toolName: "bash",
      isError: false,
      content: [{ type: "text", text: `verified ${evId} ${secret}` }],
      timestamp: ts++,
    });
    sm.appendMessage({
      role: "toolResult",
      toolCallId: callFail,
      toolName: "bash",
      isError: true,
      content: [{ type: "text", text: `FAILED check ${taskName}-${round} ERR-${round}` }],
      timestamp: ts++,
    });

    let roundTokens = 0, step = 0;
    while (roundTokens < FRESH_CUT_TOKENS) {
      const cid = `bulk-${round}-${step++}`;
      const body = `Log chunk r${round} s${step} (${taskName}): ` + "status=ok metric=0.981 node=worker-01 ".repeat(140);
      const a = { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: cid, name: "read", arguments: { file: `logs/${round}-${step}.log` } }], timestamp: ts++ };
      const t = { role: "toolResult", toolCallId: cid, toolName: "read", isError: false, content: [{ type: "text", text: body }], timestamp: ts++ };
      sm.appendMessage(a);
      sm.appendMessage(t);
      roundTokens += estimateTokens(a) + estimateTokens(t);
    }
    sm.appendMessage({
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: `Round ${round} summary complete for ${taskName}. Waiting for next check (${evId}).` }],
      timestamp: ts++,
    });
  }
  return { entries: sm.getBranch(), expectedProbes, siblingId };
}

function messageText(m) {
  if (m.role === "compactionSummary") return m.summary;
  if (typeof m.content === "string") return m.content;
  return m.content?.filter(b => b.type === "text").map(b => b.text).join("\n") ?? "";
}

const estimateList = messages => messages.reduce((n, m) => n + estimateTokens(m), 0);

async function runArm(name, entries, expectedProbes) {
  if (name === "demand" && !existsSync(join(DEMAND_DIR, "src/index.ts"))) {
    throw new Error(`Missing pi-demand-compact at ${DEMAND_DIR}`);
  }
  if (name === "blackhole" && !existsSync(BLACKHOLE_ENTRY)) {
    throw new Error(`Missing pi-blackhole at ${BLACKHOLE_ENTRY}`);
  }

  const root = mkdtempSync(join(tmpdir(), `pi-cmp-${name}-`));
  const prevHome = process.env.HOME;
  const prevAgent = process.env.PI_CODING_AGENT_DIR;
  const prevBh = process.env.PI_BLACKHOLE_MEMORY;
  process.env.HOME = process.env.PI_CODING_AGENT_DIR = root;
  process.env.PI_BLACKHOLE_MEMORY = "false";
  try {
    if (name === "native") {
      const sm = SessionManager.inMemory(root);
      const rows = [];
      let fresh = 0;
      const pending = new Set();
      for (const e of entries) {
        if (e.type !== "message") continue;
        const m = e.message;
        sm.appendMessage(m);
        fresh += estimateTokens(m);
        if (m.role === "assistant") { pending.clear(); for (const b of m.content) if (b.type === "toolCall") pending.add(b.id); }
        if (m.role === "toolResult") pending.delete(m.toolCallId);
        if (fresh >= FRESH_CUT_TOKENS && !pending.size && ["assistant", "toolResult"].includes(m.role)) {
          const prep = prepareCompaction(sm.getBranch(), DEFAULT_COMPACTION_SETTINGS);
          if (!prep) throw new Error("native: prepareCompaction returned null");
          const tokensBefore = estimateList(sm.buildSessionProjection().messages);
          const discardedTokens = estimateList([...prep.messagesToSummarize, ...prep.turnPrefixMessages]);
          const keptTokens = tokensBefore - discardedTokens;
          rows.push({ fresh, tokensBefore, discardedTokens, keptTokens, remainingWithoutSummary: CONTEXT_WINDOW - keptTokens, compactionCalls: 1 });
          sm.appendCompaction("[native summary requires live model call]", prep.firstKeptEntryId, tokensBefore, undefined, true);
          fresh = 0;
        }
      }
      return {
        arm: "pi-native (geometry only; no live LLM)",
        rounds: rows.length,
        compactionCalls: rows.length,
        evidenceType: "cut-geometry-only (live summary requires provider key)",
        medianKeptTokensBeforeSummary: rows.map(r => r.keptTokens).sort((a, b) => a - b)[Math.floor(rows.length / 2)],
        totalDiscardedTokensToSummarize: rows.reduce((s, r) => s + r.discardedTokens, 0),
        rows,
      };
    }

    let entryUrl = name === "compact" ? COMPACT_ENTRY : pathToFileURL(BLACKHOLE_ENTRY).href;
    if (name === "demand") {
      const staged = join(root, "staged-demand");
      cpSync(DEMAND_DIR, staged, { recursive: true, filter: src => basename(src) !== "node_modules" });
      symlinkSync(resolve("node_modules"), join(staged, "node_modules"), "dir");
      entryUrl = pathToFileURL(join(staged, "src/index.ts")).href;
    }

    const handlers = new Map(), tools = new Map();
    const noop = () => {};
    let sm = SessionManager.create(root, root);
    let tokens = 0, mockModelCalls = 0, mockPromptTokens = 0;
    const signal = new AbortController().signal;
    const pi = {
      on(event, cb) { if (!handlers.has(event)) handlers.set(event, []); handlers.get(event).push(cb); return noop; },
      registerTool(tool) { tools.set(tool.name, tool); },
      registerMessageRenderer: noop, registerCommand: noop, registerFlag: noop, getFlag: noop,
      registerShortcut: noop, appendUsage: noop, getSettings: () => ({}),
      events: { on: () => noop, emit: noop },
    };
    const ctx = {
      cwd: root, sessionManager: sm, signal, hasUI: false, mode: "print",
      ui: { notify: noop, setStatus: noop, setWidget: noop, setWorkingMessage: noop },
      isIdle: () => true, getContextUsage: () => ({ tokens, contextWindow: CONTEXT_WINDOW, percent: 100 * tokens / CONTEXT_WINDOW }),
      model: { id: "offline", api: "openai-responses", provider: "offline", contextWindow: CONTEXT_WINDOW, maxTokens: 16384 },
      modelRegistry: {
        streamSimple(_model, { messages }) {
          mockModelCalls++;
          const prompt = JSON.stringify(messages);
          mockPromptTokens += Math.ceil(prompt.length / 4);
          const ids = Array.from(prompt.replaceAll("\\n", "\n").matchAll(/^([poi]\d+)  /gm), m => m[1]);
          const text = [...ids.map(id => `${id} offline mock evidence`), "progress: offline mock"].join("\n");
          return {
            result: async () => ({
              role: "assistant", stopReason: "stop", content: [{ type: "text", text }],
              usage: { input: Math.ceil(prompt.length / 4), output: Math.ceil(text.length / 4), totalTokens: Math.ceil((prompt.length + text.length) / 4), cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
            }),
          };
        },
      },
    };
    await (await import(entryUrl)).default(pi);
    const emit = async (type, data = {}) => {
      let result;
      for (const fn of handlers.get(type) ?? []) result = (await fn({ type, ...data }, ctx)) ?? result;
      return result;
    };
    await emit("session_start", { reason: "startup" });

    const rows = [];
    let fresh = 0, skipped = 0, latestUser = "";
    const pending = new Set();
    for (const e of entries) {
      if (e.type !== "message") continue;
      const m = e.message;
      if (m.role === "user") latestUser = messageText(m);
      sm.appendMessage(m);
      fresh += estimateTokens(m);
      if (m.role === "assistant") { pending.clear(); for (const b of m.content) if (b.type === "toolCall") pending.add(b.id); }
      if (m.role === "toolResult") pending.delete(m.toolCallId);
      if (fresh >= FRESH_CUT_TOKENS && !pending.size && ["assistant", "toolResult"].includes(m.role)) {
        tokens = estimateList(sm.buildSessionProjection().messages);
        const branchEntries = sm.getBranch();
        const prep = prepareCompaction(branchEntries, DEFAULT_COMPACTION_SETTINGS);
        if (!prep) throw new Error(`${name}: prepareCompaction returned null`);
        prep.tokensBefore = tokens;
        const t0 = performance.now();
        const res = await emit("session_before_compact", { branchEntries, preparation: prep, signal, reason: "manual", willRetry: false });
        const ms = performance.now() - t0;
        const c = res?.compaction;
        if (c) {
          sm.appendCompaction(c.summary, c.firstKeptEntryId, tokens, c.details, true, c.usage);
          await emit("session_compact", { compactionEntry: sm.getLeafEntry(), fromExtension: true });
        } else {
          skipped++;
        }
        const projected = sm.buildSessionProjection().messages;
        const after = estimateList(projected);
        const visibleText = projected.map(messageText).join("\n");
        rows.push({
          fresh, tokensBefore: tokens, tokensAfter: after, remainingSpace: CONTEXT_WINDOW - after,
          summaryChars: c?.summary.length ?? 0,
          summaryTokensEst: c ? estimateTokens({ role: "compactionSummary", summary: c.summary }) : 0,
          hookMs: +ms.toFixed(2),
          latestUserVerbatim: latestUser ? visibleText.includes(latestUser) : null,
          hasUnknownMarker: visibleText.includes("status=unknown"),
        });
        fresh = 0;
      }
    }

    const sessionFile = sm.getSessionFile();
    if (sessionFile) {
      sm = SessionManager.open(sessionFile);
      ctx.sessionManager = sm;
      await emit("session_start", { reason: "resume" });
    }

    const files = readdirSync(root, { recursive: true }).filter(f => String(f).endsWith(".md")).map(f => join(root, String(f)));
    const archiveBytes = files.reduce((n, f) => n + statSync(f).size, 0);
    const archiveText = name === "demand" ? files.map(f => readFileSync(f, "utf8")).join("\n") : "";
    let recallHits = 0, recallChars = 0, recallCalls = 0;
    let imageRetrieved = name === "compact" ? false : "not-tested-no-image-api";
    let siblingLeaked = name === "compact" ? false : "not-tested";

    for (const p of expectedProbes) {
      recallCalls++;
      if (name === "demand") {
        if (archiveText.includes(p.query) && archiveText.includes(p.answer)) recallHits++;
      } else {
        const tool = tools.get(name === "compact" ? "session_recall" : "recall");
        if (!tool) throw new Error(`${name}: recall tool not registered`);
        const out = await tool.execute("cmp", { query: p.query }, signal, noop, ctx);
        const txt = out.content.map(x => x.text ?? "").join("\n");
        recallChars += txt.length;
        if (txt.includes(p.answer)) recallHits++;
      }
    }
    if (name === "compact") {
      const tool = tools.get("session_recall");
      const imgHit = await tool.execute("img", { query: "IMG-EV-0" }, signal, noop, ctx);
      const match = /\[([^\s\]]+)/.exec(imgHit.content[0].text);
      if (match) {
        const imgRes = await tool.execute("img2", { id: match[1], image: 1 }, signal, noop, ctx);
        imageRetrieved = imgRes.content[0]?.type === "image" && imgRes.content[0]?.data === PNG_TINY;
      }
      const sib = await tool.execute("sib", { query: "SIBLING_ONLY_LEAK_TOKEN_999" }, signal, noop, ctx);
      siblingLeaked = sib.content[0].text.includes("SIBLING_ONLY_LEAK_TOKEN_999");
    }

    await emit("session_shutdown", { reason: "quit" });
    return {
      arm: name,
      evidenceType: name === "compact" ? "real local extension + restart" : "real hook + offline mock model (no live LLM)",
      rounds: rows.length, skipped, compactionModelCalls: mockModelCalls, mockCompactionPromptTokensEst: mockPromptTokens,
      recallCalls, recallChars, recallHits: `${recallHits}/${expectedProbes.length}`,
      imageRetrieved, siblingLeaked, archiveBytes, lastRound: rows.at(-1), rows,
    };
  } finally {
    process.env.HOME = prevHome;
    process.env.PI_CODING_AGENT_DIR = prevAgent;
    if (prevBh === undefined) delete process.env.PI_BLACKHOLE_MEMORY; else process.env.PI_BLACKHOLE_MEMORY = prevBh;
    rmSync(root, { recursive: true, force: true });
  }
}

const { entries, expectedProbes } = buildSyntheticSession();
const results = [];
for (const arm of ["native", "compact", "demand", "blackhole"]) {
  results.push(await runArm(arm, entries, expectedProbes));
}
console.log(JSON.stringify(results, null, 2));
