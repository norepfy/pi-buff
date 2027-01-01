import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import test from "node:test";
import { isolated, launch, prepare, until } from "../bench/chrome.mjs";
import { request } from "../../../../packages/pi-browse/native/client.mjs";
import register from "../../../../packages/pi-browse/src/index.ts";

test("open leaves existing drafts alone and suppresses duplicate navigations", async t => {
  const home = mkdtempSync(tmpdir() + "/open-");
  const env = isolated(home);
  process.env.PI_BROWSE_DIR = env.PI_BROWSE_DIR;
  const hits = [];
  let offline = true;
  const slow = Promise.withResolvers();
  const stream = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    if (req.url === "/favicon.ico") return res.writeHead(204).end();
    hits.push(req.url);
    if (offline && req.url === "/offline") return res.destroy();
    if (req.url === "/slow" || req.url === "/pending.png") await slow.promise;
    res.writeHead(200, {"Content-Type":"text/html", "Cache-Control":"no-store"});
    res.write('<title>Editor</title><label>Notes<input id="notes"></label>');
    if (req.url === "/stopped")
      res.write('<img src="/pending.png"><script>setTimeout(() => window.stop(), 150)</script>');
    if (req.url === "/stream") await stream.promise;
    res.end();
  }).listen(0, "127.0.0.1");
  let chrome;
  t.after(async () => {
    slow.resolve();
    stream.resolve();
    await chrome?.close();
    server.close();
    rmSync(home, {recursive:true, force:true, maxRetries:4});
  });
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const { extension } = await prepare("browse", env);
  chrome = await launch(env, extension);
  const path = "/editor?q=secret#private";
  const draft = await chrome.open(base + path);
  await chrome.evaluate(draft, 'notes.value = "unsaved"');
  const front = await chrome.open(base + "/front");
  await until(() => request({op:"status"}, undefined, false).catch(() => false), "native connection");
  let tool;
  const hooks = {};
  register({on:(name, fn) => hooks[name] = fn, events:{on:() => () => {}},
    registerCommand() {}, registerTool: value => tool = value});
  const ctx = {mode:"rpc", sessionManager:{getSessionId:() => "a"}};
  await hooks.session_start({}, ctx);
  const run = async (args, session = "a") => (await tool.execute("id", args, undefined, undefined,
    {sessionManager:{getSessionId:() => session}})).content[0].text;
  const open = (route, options = {}, session) => run({op:"open", value:base + route, ...options}, session);
  const handles = text => text.match(/\b\d+-[a-f0-9-]+/g) ?? [];
  const hint = await open(path, {active:true});
  assert.doesNotMatch(hint, /secret|private|unsaved|Notes|\[r\d+\]/);
  const [tab] = handles(hint);
  assert.ok(tab);
  assert.equal(await chrome.evaluate(front, "document.hidden"), false);
  await assert.rejects(run({op:"read", tab, fresh:false}));
  assert.match(await run({op:"see", tab}), /unsaved/);
  await assert.rejects(run({op:"close", tab}), /draft/);

  // Same title, distinct URLs. A name alone is ambiguous; a narrower
  // filter may identify one inspected tab but must not follow a reload.
  const route = "/report";
  const report = await chrome.open(base + route);
  const inspect = async route => {
    const [key] = handles(await run({op:"tabs", match:base + route}));
    assert.ok(key);
    await run({op:"see", tab:key});
    return key;
  };
  const original = await inspect(route);
  await assert.rejects(run({op:"close", tab:original, match:"Editor"}));
  await assert.rejects(run({op:"close", tab:original, match:base + "/front"}));
  await chrome.evaluate(report, "location.reload()").catch(() => {});
  await until(async () => hits.filter(p => p === route).length === 2 &&
    await chrome.evaluate(report, 'document.readyState === "complete"'), "same URL reload");
  await assert.rejects(run({op:"close", tab:original}));
  const current = await inspect(route);
  await chrome.evaluate(report, 'notes.value = "late edit"');
  await assert.rejects(run({op:"close", tab:current}), /draft/);
  assert.equal(await chrome.evaluate(report, "notes.value"), "late edit");
  await chrome.evaluate(report, 'notes.value = ""');
  const pages = async () => (await chrome.pages()).map(p => p.targetId).sort();
  const before = await pages();
  await run({op:"close", tab:current, match:base + route});
  assert.deepEqual(await pages(), before.filter(id => id !== report));

  await t.test("close preserves a JS-loaded textarea cleared by keyboard after see", async () => {
    const route = "/textarea";
    const targetId = await chrome.open(base + route);
    await chrome.evaluate(targetId, `
      document.body.innerHTML = '<textarea id="memo"></textarea>';
      memo.value = "Saved text";
      memo.oninput = event => window.trustedEdit = event.isTrusted;
      true`);
    const tab = await inspect(route);
    assert.deepEqual(await chrome.evaluate(targetId, "memo.focus(); memo.select(); [memo.value, memo.defaultValue]"),
      ["Saved text", ""]);
    const {sessionId} = await chrome.call("Target.attachToTarget", {targetId, flatten:true});
    try {
      for (const type of ["rawKeyDown", "keyUp"])
        await chrome.call("Input.dispatchKeyEvent", {type, key:"Backspace", code:"Backspace", windowsVirtualKeyCode:8}, sessionId);
    } finally {
      await chrome.call("Target.detachFromTarget", {sessionId});
    }
    assert.deepEqual(await chrome.evaluate(targetId, "[memo.value, window.trustedEdit]"), ["", true]);
    await assert.rejects(run({op:"close", tab, match:base + route}));
    assert.deepEqual(await chrome.evaluate(targetId, "[memo.value, window.trustedEdit]"), ["", true]);
  });

  for (const [route, attrs] of [["/range", "type=range"], ["/color", "type=color"], ["/readonly", "readonly value=123"]]) {
    await t.test("close allows an untouched input with " + attrs, async () => {
      const targetId = await chrome.open(base + route);
      await chrome.evaluate(targetId, `document.body.innerHTML = '<input ${attrs}>'`);
      const tab = await inspect(route);
      const before = await pages();
      await run({op:"close", tab, match:base + route});
      assert.deepEqual(await pages(), before.filter(id => id !== targetId));
    });
  }

  const created = await open(path, {fresh:true}, "b");
  assert.match(created, /\[r\d+\]/);
  const [own] = handles(created);
  const again = await open(path, {}, "b");
  assert.ok(handles(again).includes(own));
  assert.doesNotMatch(again, /unsaved|Notes|\[r\d+\]/);
  const keys = handles(await open(path));
  assert.equal(keys.length, 2);
  assert.ok(keys.includes(tab));
  const peer = keys.find(key => key !== tab);
  await run({op:"see", tab:peer});
  await assert.rejects(run({op:"close", tab:peer, match:base + path}));
  await run({op:"close", tab:own}, "b");
  assert.equal(await chrome.evaluate(draft, "notes.value"), "unsaved");
  assert.equal(hits.filter(p => p === "/editor?q=secret").length, 2);

  for (const route of ["/editor?q=secret#other", "/editor?q=other#private", "/editor"]) {
    assert.match(await open(route), /\[r\d+\]/);
    assert.equal((await chrome.pages()).filter(p => p.url === base + route).length, 1);
  }
  const worker = (await chrome.call("Target.getTargets")).targetInfos.find(
    t => t.type === "service_worker" && t.url.endsWith("/worker.js"));
  // Stopping a subresource can flag the main frame too, even with a live editor.
  const stopped = await chrome.open(base + "/stopped");
  await chrome.evaluate(stopped, 'notes.value = "unfinished"');
  await chrome.call("Target.activateTarget", {targetId:front});
  const [editor] = handles(await open("/stopped"));
  assert.ok(editor);
  assert.match(await run({op:"see", tab:editor}), /unfinished/);
  assert.equal(hits.filter(p => p === "/stopped").length, 1);

  const [sleep] = handles(await open("/sleep"));
  await chrome.evaluate(worker.targetId, `chrome.tabs.discard(${Number(sleep.split("-")[0])})`);
  const failed = await open("/offline");
  assert.deepEqual(handles(failed), []);
  const failures = hits.filter(p => p === "/offline").length;
  offline = false;
  for (const route of ["/sleep", "/offline"]) {
    const hint = await open(route, {active:true});
    assert.deepEqual(handles(hint), []);
    assert.match(hint, /fresh:true/);
    assert.deepEqual(handles(await run({op:"tabs", match:base + route})), []);
    await assert.rejects(run({op:"see", tab:base + route}));
    assert.equal(await chrome.evaluate(front, "document.hidden"), false);
    assert.equal(hits.filter(p => p === route).length, route === "/sleep" ? 1 : failures);
    const [copy] = handles(await open(route, {fresh:true}));
    assert.ok(copy);
    assert.deepEqual(handles(await open(route)), [copy]);
    assert.deepEqual(handles(await run({op:"tabs", match:base + route})), [copy]);
    assert.match(await run({op:"see", tab:copy}), /Notes/);
  }

  const pending = chrome.open(base + "/slow");
  await until(() => hits.includes("/slow"), "uncommitted navigation");
  try {
    assert.deepEqual(handles(await open("/slow")), []);
  } finally {
    slow.resolve();
    await pending;
  }
  // The main document commits but the HTTP response outlasts open's deadline.
  await assert.rejects(open("/stream"));
  const page = (await chrome.pages()).find(p => p.url === base + "/stream");
  assert.ok(page);
  assert.deepEqual(handles(await open("/stream")), []);
  stream.resolve();
  await until(() => chrome.evaluate(page.targetId, 'document.readyState === "complete"'), "stream finished");
  // A different session can inspect and close this settled work tab.
  const [settled] = handles(await open("/stream", {}, "b"));
  await run({op:"see", tab:settled}, "b");
  await run({op:"close", tab:settled}, "b");
  assert.equal(hits.filter(p => p === "/stream").length, 1);
  assert.ok(!(await chrome.pages()).some(p => p.targetId === page.targetId));

  const race = await Promise.all([open("/race"), open("/race", {}, "b")]);
  assert.equal(race.filter(text => /\[r\d+\]/.test(text)).length, 1);
  for (const route of ["/slow", "/race"]) {
    assert.equal(hits.filter(p => p === route).length, 1);
    assert.equal((await chrome.pages()).filter(p => p.url === base + route).length, 1);
  }

  const compose = (await chrome.pages()).find(p => p.url === base + "/editor");
  await chrome.evaluate(compose.targetId, 'notes.value = "unsent"');
  await hooks.session_shutdown({reason:"quit"}, ctx);
  assert.equal(await chrome.evaluate(compose.targetId, "notes.value"), "unsent");
});

test("real Chrome user takeover stops operations on an AI-opened background tab", async t => {
  const home = mkdtempSync(tmpdir() + "/takeover-");
  const env = isolated(home);
  process.env.PI_BROWSE_DIR = env.PI_BROWSE_DIR;
  const server = createServer((req, res) => {
    res.writeHead(200, {"Content-Type":"text/html", "Cache-Control":"no-store"});
    res.end(`<title>Page ${req.url}</title><label>Notes<input id="notes"></label>`);
  }).listen(0, "127.0.0.1");
  let chrome;
  t.after(async () => {
    await chrome?.close();
    server.close();
    rmSync(home, {recursive:true, force:true, maxRetries:4});
  });
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const { extension } = await prepare("browse", env);
  chrome = await launch(env, extension);
  const front = await chrome.open(base + "/front");
  await until(() => request({op:"status"}, undefined, false).catch(() => false), "native connection");
  let tool;
  const hooks = {};
  register({on:(name, fn) => hooks[name] = fn, events:{on:() => () => {}},
    registerCommand() {}, registerTool: value => tool = value});
  const ctx = {mode:"rpc", sessionManager:{getSessionId:() => "a"}};
  await hooks.session_start({}, ctx);
  const run = async args => (await tool.execute("id", args, undefined, undefined,
    {sessionManager:{getSessionId:() => "a"}})).content[0].text;
  const opened = await run({op:"open", value:base + "/bg"});
  const bgHandle = opened.match(/\b\d+-[a-f0-9-]+/)?.[0];
  assert.ok(bgHandle);
  const bgTarget = (await chrome.pages()).find(p => p.url === base + "/bg")?.targetId;
  assert.ok(bgTarget);
  assert.equal(await chrome.evaluate(front, "document.hidden"), false);
  assert.equal(await chrome.evaluate(bgTarget, "document.hidden"), true);
  // User takes over the background tab by bringing it to the foreground.
  await chrome.call("Target.activateTarget", {targetId: bgTarget});
  await until(() => chrome.evaluate(bgTarget, "!document.hidden"), "tab activated");
  // Existing AI handle must immediately stop working.
  await assert.rejects(run({op:"see", tab:bgHandle}), /changed|unavailable/);
  await assert.rejects(run({op:"close", tab:bgHandle}), /changed|unavailable/);
  await assert.rejects(run({op:"scroll", tab:bgHandle, value:"100"}), /changed|unavailable/);
  // Tab stays open and untouched; re-inspecting via tabs binds it as a regular tab.
  assert.ok((await chrome.pages()).some(p => p.targetId === bgTarget));
  const rebound = (await run({op:"tabs", match:base + "/bg"})).match(/\b\d+-[a-f0-9-]+/)?.[0];
  assert.ok(rebound);
  assert.notEqual(rebound, bgHandle);
  assert.match(await run({op:"see", tab:rebound}), /Notes/);
  await hooks.session_shutdown({reason:"quit"}, ctx);
});
