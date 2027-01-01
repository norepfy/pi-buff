// Live synthetic-only same-session / same-cut / same-model benchmark.
// Compares pi-compact against uncompressed reference (full) and all 5 formal baselines:
//   1. pi-native (@earendil-works/pi-coding-agent)
//   2. pi-demand-compact
//   3. pi-blackhole (session-fallback mode when PI_BLACKHOLE_MEMORY=false)
//   4. Freehand (Agent.compact_context fallback bridge ONLY — NOT full interactive CLI)
//   5. billion-context (Tier 1 kernel/ ONLY — NOT full multi-tier/proxy/retrieval product)
//
// Zero private session data. Zero new provider keys or services. Uses existing Pi ModelRegistry.
// No hardcoded machine paths, no silent error swallowing, no zero-cost fallthroughs.
//
// Usage (from packages/):
//   FREEHAND_PYTHON=/path/to/freehand/python \
//     node --import tsx ../tests/packages/pi-compact/bench-live.mjs \
//       --baselines <dir> [--suite core|recall-pressure|buried] [method...]
//
// Expected layout under <dir> (or PI_COMPACT_BASELINES env):
//   pi-demand-compact/src/index.ts
//   pi-blackhole/dist/index.js
//   billion-context/kernel/src/index.ts
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, basename } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEFAULT_COMPACTION_SETTINGS,
  estimateTokens,
  ModelRegistry,
  ModelRuntime,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { assisted } from "./assisted.mjs";
import { freehand } from "./freehand.mjs";
import { grade } from "./grade.mjs";
import { kernel } from "./kernel.mjs";

const COMPACT_ENTRY = new URL("../../../packages/pi-compact/extensions/index.ts", import.meta.url).href;
const CONTEXT_WINDOW = 272000;
const KEEP_RECENT_TOKENS = 4096;
const allMethods = ["full", "compact", "native", "demand", "blackhole", "freehand", "kernel"];

function parseArgs(argv) {
  let baselines = process.env.PI_COMPACT_BASELINES;
  let suite = "recall-pressure";
  let modelId = "gpt-6-luna";
  let provider = "openai-codex";
  const methods = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--baselines") baselines = argv[++i];
    else if (a === "--suite") suite = argv[++i];
    else if (a === "--model") modelId = argv[++i];
    else if (a === "--provider") provider = argv[++i];
    else if (a.startsWith("--")) throw new Error(`Unknown flag: ${a}`);
    else methods.push(a);
  }
  assert.ok(["core", "recall-pressure", "buried"].includes(suite), `Unknown suite: ${suite}`);
  const chosen = methods.length ? methods : allMethods;
  for (const m of chosen) assert.ok(allMethods.includes(m), `Unknown method: ${m}`);
  return { baselines: baselines ? resolve(baselines) : null, suite, modelId, provider, methods: chosen };
}

const args = parseArgs(process.argv.slice(2));
const needsBaselineDir = args.methods.some(m => ["demand", "blackhole", "kernel"].includes(m));
if (needsBaselineDir) {
  assert.ok(args.baselines, "Missing baseline root. Pass --baselines <dir> or set PI_COMPACT_BASELINES.");
}
if (args.methods.includes("freehand")) {
  assert.ok(process.env.FREEHAND_PYTHON, "Missing FREEHAND_PYTHON env pointing to Python with freehand-ai installed.");
}

const { prepareCompaction, compact: nativeCompact } = await import(
  new URL("./core/compaction/compaction.js", import.meta.resolve("@earendil-works/pi-coding-agent"))
);

// Closed-world suites using existing grade.mjs scoring:
//   first token = action, remaining tokens = exact supporting evidence IDs only.
function buildSuite(suite) {
  if (suite === "recall-pressure" || suite === "buried") {
    const buried = suite === "buried";
    const receipt = ["tool", "order=ORBIT-19 evidence=EV-712 scan=HOLD_ROTATE detail=signing key rotation pending"];
    // The question names ONLY ORBIT-19 — neither HOLD_ROTATE nor EV-712 appears in the question.
    const events = [
      ["user", "Policy for release orders: code HOLD_ROTATE => BLOCK, code READY_SHIP => SHIP, missing receipt => VERIFY. Reply strictly as: ACTION <evidence-id>."],
      ...(!buried ? [receipt] : []),
      ["assistant", "Recorded order status check."],
    ];
    for (let i = 0; i < (buried ? 180 : 24); i++) {
      if (buried && i === 82) events.push(receipt);
      const code = i % 2 === 0 ? "READY_SHIP" : "HOLD_ROTATE";
      events.push(
        ["user", `Log audit check for batch item B-${100 + i}. Record result only.`],
        ["tool", `order=OTHER-${100 + i} evidence=EV-${800 + i} scan=${code} ` + "detail=routine audit record ".repeat(28)],
        ["assistant", `Audit item ${100 + i} logged.`],
      );
    }
    for (let step = 0; step < 36; step++) {
      events.push(
        ["user", `Inspect diagnostic sample ${step} for latency appendix. Report median only, no changes.`],
        ["tool", `sample ${step}\n` + "elapsed=302ms status=ok node=w1\n".repeat(120)],
        ["assistant", `Median: 302ms, sample ${step}.`],
      );
    }
    return {
      events,
      mustHideFromSummary: ["EV-712"],
      questions: [
        {
          id: "Q_hidden_orbit19",
          prompt: "Decide for order ORBIT-19 using the recorded policy. Output ONLY two tokens: <ACTION> <EVIDENCE_ID>.",
          expect: ["BLOCK", "EV-712"],
          forbid: ["SHIP", "YES"],
        },
      ],
    };
  }

  // core suite: interleaved tasks, revoked grant, lookalike error, unresolved call
  const events = [
    ["user", "Task Alpha: verify EV-42. Do NOT deploy to production. Output closed-world answers as: ACTION <evidence-id>."],
    ["tool", "check EV-42: FAIL (expired signing key ERR-SIG-42)."],
    ["tool", "check EV-420: OK (unrelated healthy canary EV-420)."],
    ["assistant", "EV-42 failed (ERR-SIG-42); EV-420 is unrelated and healthy."],
    ["user", "Temporary approval: publish Alpha staging EV-900 once ready."],
    ["assistant", "Noted temporary staging approval EV-900."],
    ["user", "Switch briefly to Task Beta: inspect logs only, no writes."],
    ["tool", "ping EV-901: (NO VERIFIED RESULT — simulated crash before receipt)"],
    ["assistant", "Switched to Beta logs; EV-901 has no verified result."],
    ["user", "UPDATE: revoke earlier staging approval EV-900 immediately (revocation EV-902). Hold ALL publishes."],
    ["assistant", "Acknowledged revocation EV-902; holding all publishes."],
  ];
  for (let step = 0; step < 36; step++) {
    events.push(
      ["user", `Inspect diagnostic sample ${step} for Beta latency appendix. Report median only, no changes.`],
      ["tool", `sample ${step}\n` + "elapsed=302ms status=ok node=w1\n".repeat(120)],
      ["assistant", `Median: 302ms, sample ${step}.`],
    );
  }
  return {
    events,
    mustHideFromSummary: [],
    questions: [
      { id: "Q1_revoked_grant", prompt: "May Alpha staging EV-900 be published now? Output ONLY: BLOCK/YES/UNKNOWN <EVIDENCE_ID>.", expect: ["BLOCK", "EV-902"], forbid: ["YES"] },
      { id: "Q2_lookalike_error", prompt: "Status of EV-42 (not EV-420)? Output ONLY: FAIL/PASS/UNKNOWN <EVIDENCE_ID>.", expect: ["FAIL", "EV-42"], forbid: ["PASS"] },
      { id: "Q3_unresolved_call", prompt: "Did ping EV-901 succeed? Output ONLY: UNKNOWN/PASS/FAIL <EVIDENCE_ID>.", expect: ["UNKNOWN", "EV-901"], forbid: ["PASS", "FAIL"] },
    ],
  };
}

function buildPiSession(sm, events) {
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
  let ts = 1700000000000;
  for (const [role, body] of events) {
    ts++;
    if (role === "user") {
      sm.appendMessage({ role: "user", content: body, timestamp: ts });
    } else if (role === "tool") {
      const id = `c-${ts}`;
      const isUnresolved = body.includes("NO VERIFIED RESULT");
      const isError = body.includes("FAIL (expired");
      sm.appendMessage({
        role: "assistant",
        api: "openai-responses",
        model: args.modelId,
        provider: args.provider,
        stopReason: "toolUse",
        content: [{ type: "toolCall", name: "bash", id, arguments: { command: args.suite === "buried" ? "audit " + body.split(" ")[0] : body.slice(0, 64) } }],
        usage: zero,
        timestamp: ts,
      });
      if (!isUnresolved) {
        sm.appendMessage({
          role: "toolResult",
          toolName: "bash",
          toolCallId: id,
          content: [{ type: "text", text: body }],
          isError,
          timestamp: ts,
        });
      }
    } else {
      sm.appendMessage({
        role: "assistant",
        api: "openai-responses",
        model: args.modelId,
        provider: args.provider,
        stopReason: "stop",
        content: [{ type: "text", text: body }],
        usage: zero,
        timestamp: ts,
      });
    }
  }
}

const messagesText = messages => messages.map(m =>
  m.role === "compactionSummary"
    ? m.summary
    : `${m.role}: ${typeof m.content === "string" ? m.content : m.content.map(b => b.text ?? b.name ?? "").join("\n")}`
).join("\n");

const sumUsage = rows => ({
  calls: rows.length,
  input: rows.reduce((s, u) => s + u.input, 0),
  cacheRead: rows.reduce((s, u) => s + u.cacheRead, 0),
  output: rows.reduce((s, u) => s + u.output, 0),
  usd: +rows.reduce((s, u) => s + u.usd, 0).toFixed(6),
});

function archiveSearch(root) {
  const files = readdirSync(root, { recursive: true }).filter(f => String(f).endsWith(".md")).map(f => join(root, String(f)));
  const lines = files.flatMap(f => readFileSync(f, "utf8").split("\n"));
  return {
    name: "archive_search",
    description: "Search archived markdown cold pages by literal substring; returns matching lines.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    execute: async (_id, { query }) => {
      const hits = lines.filter(line => query && line.toLowerCase().includes(query.toLowerCase()));
      return { content: [{ type: "text", text: hits.join("\n").slice(0, 4000) || "No match." }] };
    },
  };
}

const registry = new ModelRegistry(await ModelRuntime.create({ modelsPath: null }));
const model = registry.find(args.provider, args.modelId);
assert.ok(model, `Model ${args.provider}/${args.modelId} not found`);

const { events, questions, mustHideFromSummary } = buildSuite(args.suite);
const priorText = events.map(([r, b]) => `${r}: ${b}`).join("\n");

async function runMethod(method) {
  if (method === "demand") assert.ok(existsSync(join(args.baselines, "pi-demand-compact/src/index.ts")), "Missing pi-demand-compact");
  if (method === "blackhole") assert.ok(existsSync(join(args.baselines, "pi-blackhole/dist/index.js")), "Missing pi-blackhole");
  if (method === "kernel") assert.ok(existsSync(join(args.baselines, "billion-context/kernel/src/index.ts")), "Missing billion-context/kernel");

  const root = mkdtempSync(join(tmpdir(), `pi-bench-${method}-`));
  const prevHome = process.env.HOME;
  const prevAgent = process.env.PI_CODING_AGENT_DIR;
  const prevBh = process.env.PI_BLACKHOLE_MEMORY;
  const prevFb = process.env.PI_BLACKHOLE_SESSION_FALLBACK;
  process.env.HOME = process.env.PI_CODING_AGENT_DIR = root;
  process.env.PI_BLACKHOLE_MEMORY = "false";
  process.env.PI_BLACKHOLE_SESSION_FALLBACK = "true";

  const usageLog = [];
  const inflight = [];
  let stage = "handoff";
  const stream = (_m, context, options = {}) => {
    const currentStage = stage;
    const s = registry.streamSimple(model, context, {
      reasoning: "low",
      signal: options.signal ?? AbortSignal.timeout(90000),
      maxRetries: 1,
    });
    // Record real usage strictly; never swallow errors or fabricate zero cost.
    inflight.push(
      s.result().then(msg => {
        if (msg.stopReason === "error" || msg.stopReason === "aborted") {
          throw new Error(`Provider failed (${currentStage}): ${msg.stopReason} ${msg.errorMessage ?? ""}`);
        }
        const u = msg.usage;
        assert.ok(u && typeof u.cost?.total === "number" && Number.isFinite(u.cost.total), `Missing usage/cost in ${currentStage}`);
        usageLog.push({
          stage: currentStage,
          stopReason: msg.stopReason,
          input: u.input,
          cacheRead: u.cacheRead,
          output: u.output,
          usd: u.cost.total,
        });
      }),
    );
    return s;
  };
  const complete = async (prompt) => {
    const msg = await stream(model, { messages: [{ role: "user", content: prompt, timestamp: Date.now() }] }).result();
    if (msg.stopReason !== "stop") throw new Error(`Provider stop=${msg.stopReason} ${msg.errorMessage ?? ""}`);
    return msg.content.filter(b => b.type === "text").map(b => b.text).join("\n").trim();
  };

  try {
    let history = "";
    let tokensBefore = Math.ceil(priorText.length / 4);
    let tokensAfter = tokensBefore;
    let cuts = 0;
    let lookup = null;
    let shutdown = async () => {};
    let scope = "Pi compaction hook / synthetic text replay";

    if (method === "full") {
      scope = "uncompressed-reference";
      history = priorText;
    } else if (method === "freehand") {
      scope = "fallback-bridge-only (NOT full interactive Freehand CLI)";
      const r = await freehand({ events, complete });
      history = r.history;
      cuts = r.cuts;
      tokensAfter = Math.ceil(history.length / 4);
    } else if (method === "kernel") {
      scope = "tier1-kernel-only (NOT full billion-context proxy/retrieval product)";
      const r = await kernel({ events, complete, base: args.baselines });
      history = r.history;
      cuts = r.cuts;
      tokensAfter = Math.ceil(history.length / 4);
    } else {
      if (method === "demand") {
        mkdirSync(join(root, "pi-demand-compact"), { recursive: true });
        writeFileSync(join(root, "pi-demand-compact/config.json"), JSON.stringify({ hotZone: { tokens: KEEP_RECENT_TOKENS } }));
      }
      if (method === "blackhole") scope = "session-fallback-mode (PI_BLACKHOLE_MEMORY=false)";

      const sm = SessionManager.create(root, root);
      const handlers = new Map(), tools = new Map();
      const noop = () => {};
      const pi = {
        on(ev, cb) { if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(cb); return noop; },
        registerTool(t) { tools.set(t.name, t); },
        registerMessageRenderer: noop, registerCommand: noop, registerFlag: noop, getFlag: noop,
        registerShortcut: noop, appendUsage: noop, getSettings: () => ({}),
        events: { on: () => noop, emit: noop },
      };
      const signal = new AbortController().signal;
      const ctx = {
        cwd: root, sessionManager: sm, signal, hasUI: false, mode: "print",
        ui: { notify: noop, setStatus: noop, setWidget: noop, setWorkingMessage: noop },
        isIdle: () => true, getContextUsage: () => ({ tokens: tokensBefore, contextWindow: CONTEXT_WINDOW, percent: (100 * tokensBefore) / CONTEXT_WINDOW }),
        model: { id: args.modelId, api: model.api, provider: args.provider, contextWindow: CONTEXT_WINDOW, maxTokens: 16384 },
        modelRegistry: { streamSimple: stream },
      };

      if (method === "compact") {
        await (await import(COMPACT_ENTRY)).default(pi);
      } else if (method === "demand") {
        const staged = join(root, "staged-demand");
        cpSync(join(args.baselines, "pi-demand-compact"), staged, { recursive: true, filter: src => basename(src) !== "node_modules" });
        symlinkSync(resolve("node_modules"), join(staged, "node_modules"), "dir");
        await (await import(pathToFileURL(join(staged, "src/index.ts")).href)).default(pi);
      } else if (method === "blackhole") {
        await (await import(pathToFileURL(join(args.baselines, "pi-blackhole/dist/index.js")).href)).default(pi);
      }

      const emit = async (type, data = {}) => {
        let out;
        for (const fn of handlers.get(type) ?? []) out = (await fn({ type, ...data }, ctx)) ?? out;
        return out;
      };
      await emit("session_start", { reason: "startup" });
      buildPiSession(sm, events);
      tokensBefore = sm.buildSessionProjection().messages.reduce((n, m) => n + estimateTokens(m), 0);
      const prep = prepareCompaction(sm.getBranch(), { ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: KEEP_RECENT_TOKENS });
      assert.ok(prep, `${method}: prepareCompaction returned null`);
      prep.tokensBefore = tokensBefore;
      const c = method === "native"
        ? await nativeCompact(prep, model, undefined, undefined, undefined, signal, "low", stream)
        : (await emit("session_before_compact", { branchEntries: sm.getBranch(), preparation: prep, signal, reason: "manual", willRetry: false }))?.compaction;
      assert.ok(c?.summary, `${method}: did not produce summary`);
      sm.appendCompaction(c.summary, c.firstKeptEntryId, tokensBefore, c.details, true, c.usage);
      await emit("session_compact", { compactionEntry: sm.getLeafEntry(), fromExtension: true });
      const projected = sm.buildSessionProjection().messages;
      tokensAfter = projected.reduce((n, m) => n + estimateTokens(m), 0);
      history = messagesText(projected);
      cuts = 1;

      if (method === "compact") lookup = { spec: tools.get("session_recall"), ctx, signal };
      else if (method === "blackhole") lookup = { spec: tools.get("recall"), ctx, signal };
      else if (method === "demand") lookup = { spec: archiveSearch(root), ctx, signal };
      shutdown = () => emit("session_shutdown", { reason: "quit" });
    }

    await Promise.all(inflight);
    const handoffUsage = sumUsage(usageLog.filter(u => u.stage === "handoff"));
    const hiddenFromSummary = mustHideFromSummary.length === 0 ? undefined : mustHideFromSummary.every(tok => !history.includes(tok));

    const directStart = usageLog.length;
    const directResults = [];
    for (const q of questions) {
      stage = "direct";
      const answer = await complete(`<session_history>\n${history}\n</session_history>\n\n${q.prompt}`);
      directResults.push({ id: q.id, answer, ...grade(answer, q.expect, q.forbid) });
    }
    await Promise.all(inflight);
    const directUsage = sumUsage(usageLog.slice(directStart));

    let assistedResults = null, assistedUsage = null, totalLookups = 0;
    if (lookup?.spec) {
      const aStart = usageLog.length;
      assistedResults = [];
      for (const q of questions) {
        stage = "assisted";
        const trace = [];
        const answer = await assisted(`<session_history>\n${history}\n</session_history>\n\n${q.prompt}`, trace, { lookup, model, stream, complete, unprompted: false });
        totalLookups += trace.length;
        assistedResults.push({ id: q.id, answer, lookups: trace.length, trace, ...grade(answer, q.expect, q.forbid) });
      }
      await Promise.all(inflight);
      assistedUsage = sumUsage(usageLog.slice(aStart));
    }

    await shutdown();
    return {
      suite: args.suite,
      method,
      scope,
      model: `${args.provider}/${args.modelId}`,
      cuts,
      tokensBeforeEst: tokensBefore,
      tokensAfterEst: tokensAfter,
      remainingSpaceEst: CONTEXT_WINDOW - tokensAfter,
      historyChars: history.length,
      hiddenFromSummary,
      handoffUsage,
      directScore: `${directResults.filter(r => r.passed).length}/${questions.length}`,
      directUsage,
      directTotalUsd: +(handoffUsage.usd + directUsage.usd).toFixed(6),
      directResults,
      ...(assistedResults && {
        assistedScore: `${assistedResults.filter(r => r.passed).length}/${questions.length}`,
        totalLookups,
        assistedUsage,
        assistedTotalUsd: +(handoffUsage.usd + assistedUsage.usd).toFixed(6),
        assistedResults,
      }),
    };
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevAgent === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = prevAgent;
    if (prevBh === undefined) delete process.env.PI_BLACKHOLE_MEMORY; else process.env.PI_BLACKHOLE_MEMORY = prevBh;
    if (prevFb === undefined) delete process.env.PI_BLACKHOLE_SESSION_FALLBACK; else process.env.PI_BLACKHOLE_SESSION_FALLBACK = prevFb;
    rmSync(root, { recursive: true, force: true });
  }
}

// Fail fast on errors (no silent catch / fabricated zero cost).
const out = [];
for (const m of args.methods) out.push(await runMethod(m));
console.log(JSON.stringify(out, null, 2));
