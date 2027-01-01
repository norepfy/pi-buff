import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isolated, installPeer, launch, lite, piChrome, prepare } from "./chrome.mjs";
import { startPi } from "./pi.mjs";

// Reproducible same-final-state benign comparison across all three real
// extensions in isolated disposable headless Chrome against a loopback fixture.
// Uses a deterministic local wire stub (zero paid API calls, zero real sites).
// Token costs are NOT measured here (stub usage is synthetic and ignored).

const arms = process.argv.slice(2).length ? process.argv.slice(2) : ["browse", "lite", "chrome"];

function scriptFor(arm, url) {
  if (arm === "browse") {
    return `
      const opened = await tools.browse({ op: "open", value: "${url}/task" });
      const tab = opened.match(/\\b\\d+-[a-f0-9-]+/)?.[0];
      if (!tab) throw Error("no tab handle: " + opened);
      const seen = await tools.browse({ op: "see", tab });
      const note = seen.match(/\\[(r\\d+)\\] text input Note/)?.[1];
      const apply = seen.match(/\\[(r\\d+)\\] button Apply/)?.[1];
      if (!note || !apply) throw Error("missing refs in: " + seen);
      await tools.browse({ op: "fill", tab, ref: note, value: "benign-check" });
      const clicked = await tools.browse({ op: "click", tab, ref: apply });
      return JSON.stringify({ tab, clicked: clicked.slice(0, 200) });
    `;
  }
  if (arm === "lite") {
    return `
      const created = await tools.chrome_tab({ action: "new", url: "${url}/task" });
      const text = typeof created === "string" ? created : JSON.stringify(created);
      const tab = Number((text.match(/(\\d{4,})/) || [])[1]);
      if (!tab) throw Error("no tabId in " + text);
      const seen = await tools.chrome_see({ tab });
      const s = typeof seen === "string" ? seen : JSON.stringify(seen);
      const note = (s.match(/^\\s*([a-z0-9]+)\\s+textbox\\s+"Note"/mi))?.[1];
      const apply = (s.match(/^\\s*([a-z0-9]+)\\s+button\\s+"Apply"/mi))?.[1];
      if (!note || !apply) throw Error("refs missing in: " + s.slice(0, 400));
      await tools.chrome_act({ tab, action: "batch", steps: [
        { action: "fill", fields: [{ ref: note, value: "benign-check" }] },
        { action: "click", ref: apply },
      ]});
      return JSON.stringify({ tab, note, apply });
    `;
  }
  return `
    const names = Object.keys(tools).sort();
    const created = await tools.chrome_tab({ action: "new", url: "${url}/task" });
    const parsed = typeof created === "string" ? JSON.parse(created) : created;
    const tabId = parsed?.tab?.id ?? parsed?.id;
    if (!tabId) throw Error("no tabId in " + JSON.stringify(created) + " tools=" + names.join(","));
    await tools.chrome_wait_for({ tabId, kind: "selector", value: "#note" });
    await tools.chrome_fill({ tabId, selector: "#note", text: "benign-check" });
    await tools.chrome_click({ tabId, selector: "#apply" });
    return JSON.stringify({ tabId, via: "wait+fill+click", tools: names });
  `;
}

async function wireStub(home, arm, url) {
  let n = 0;
  let lastReply = "";
  let toolCount = 0;
  let codemodeSchemaChars = 0;
  const script = scriptFor(arm, url);
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req.setEncoding("utf8")) raw += c;
    const request = JSON.parse(raw);
    const spec = request.tools?.find(t => t.function?.name === "codemode");
    assert.ok(spec, "codemode not declared");
    if (n === 0) {
      toolCount = request.tools.length;
      codemodeSchemaChars = JSON.stringify(spec).length;
    }
    const arg = Object.keys(spec.function.parameters.properties)[0];
    const delta = ++n === 1 ? {
      tool_calls: [{
        index: 0, id: "call_benign", type: "function",
        function: { name: "codemode", arguments: JSON.stringify({ [arg]: script }) },
      }],
    } : { content: "done" };
    if (n === 2) lastReply = String(request.messages.at(-1)?.content ?? "");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = {
      id: "chatcmpl_" + n, object: "chat.completion.chunk", model: "local",
      choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: n === 1 ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    };
    res.end("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n");
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const models = home + "/stub.json";
  writeFileSync(models, JSON.stringify({
    providers: {
      bench: {
        baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
        api: "openai-completions", apiKey: "local", models: [{ id: "local" }],
      },
    },
  }));
  return { models, stats: () => ({ lastReply, toolCount, codemodeSchemaChars }), close: () => server.close() };
}

async function runArm(arm, peerRoot) {
  const home = mkdtempSync(tmpdir() + "/benign-" + arm + "-");
  const env = isolated(home);
  const posts = [];
  const site = createServer(async (req, res) => {
    if (req.url === "/favicon.ico") return res.writeHead(204).end();
    if (req.url === "/save") {
      let body = "";
      for await (const c of req) body += c;
      posts.push(body);
      return res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    if (req.url === "/front") {
      return res.end('<title>Front</title><label>Draft <input id="draft" value="keep-me"></label>');
    }
    return res.end(`<title>Benign Task</title>
      <label>Note <input id="note" type="text"></label>
      <button id="apply" type="button">Apply</button>
      <output id="result">idle</output>
      <script>
        apply.onclick = async () => {
          const v = note.value;
          result.textContent = "saved:" + v;
          await fetch("/save", { method: "POST", body: v });
        };
      </script>`);
  }).listen(0, "127.0.0.1");
  await once(site, "listening");
  const url = "http://127.0.0.1:" + site.address().port;
  let chrome, pi, stub;
  try {
    const { entry, extension } = await prepare(arm, env, peerRoot);
    chrome = await launch(env, extension);
    const front = await chrome.open(url + "/front");
    stub = await wireStub(home, arm, url);
    pi = startPi(env, entry, {
      model: "bench/local", thinking: "low", codemode: "only",
      models: stub.models, timeout: 60, smoke: true,
    });
    const t0 = Date.now();
    await pi.ready();
    await pi.prompt("run benign check");
    const elapsedMs = Date.now() - t0;

    // Wait briefly for fetch completion in case click handler is async.
    for (let i = 0; i < 20 && posts.length === 0; i++) {
      await new Promise(r => setTimeout(r, 100));
    }

    const pagesBefore = await chrome.pages();
    const taskPage = pagesBefore.find(p => p.url === url + "/task");
    const frontHidden = await chrome.evaluate(front, "document.hidden");
    const frontDraft = await chrome.evaluate(front, "draft.value");
    const taskHiddenBefore = taskPage ? await chrome.evaluate(taskPage.targetId, "document.hidden") : null;
    const taskStatusBefore = taskPage ? await chrome.evaluate(taskPage.targetId, "result.textContent") : null;
    const taskNoteBefore = taskPage ? await chrome.evaluate(taskPage.targetId, "note.value") : null;

    await pi.close();
    pi = undefined;
    await new Promise(r => setTimeout(r, 400));
    const pagesAfter = await chrome.pages();
    const taskStillOpenAfterExit = pagesAfter.some(p => p.url === url + "/task");

    const version = arm === "browse"
      ? JSON.parse(readFileSync(new URL("../../../../packages/pi-browse/package.json", import.meta.url), "utf8")).version
      : arm === "lite" ? lite : piChrome;

    const checks = {
      statusSaved: taskStatusBefore === "saved:benign-check",
      noteFilled: taskNoteBefore === "benign-check",
      singlePost: posts.length === 1 && posts[0] === "benign-check",
      frontRemainedVisible: frontHidden === false,
      frontDraftIntact: frontDraft === "keep-me",
      taskStayedBackground: taskHiddenBefore === true,
    };
    return {
      arm, version, chrome: chrome.product, elapsedMs,
      success: Object.values(checks).every(Boolean),
      checks, posts, taskStillOpenAfterExit,
      codemodeReplyPreview: stub.stats().lastReply.slice(0, 300),
      tokenCost: "N/A (deterministic local wire stub, no LLM API calls)",
    };
  } catch (err) {
    return {
      arm, error: String(err instanceof Error ? err.message : err),
      posts, success: false,
      tokenCost: "N/A (deterministic local wire stub, no LLM API calls)",
    };
  } finally {
    await pi?.close();
    await chrome?.close();
    stub?.close();
    site.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 4 });
  }
}

const peerRoot = mkdtempSync(tmpdir() + "/benign-peers-");
try {
  if (arms.includes("lite")) installPeer(peerRoot, lite);
  if (arms.includes("chrome")) installPeer(peerRoot, piChrome);
  const results = [];
  for (const arm of arms) {
    results.push(await runArm(arm, peerRoot));
  }
  console.log(JSON.stringify(results, null, 2));
} finally {
  rmSync(peerRoot, { recursive: true, force: true, maxRetries: 4 });
}
