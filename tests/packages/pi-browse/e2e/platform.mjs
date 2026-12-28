import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import register from "../../../../packages/pi-browse/src/index.ts";
import { isolated, launch, prepare, until } from "../bench/chrome.mjs";
import { request } from "../../../../packages/pi-browse/native/client.mjs";

test("Chrome closes private checks but leaves handed-off and pre-existing tabs alone", async t => {
  const home = mkdtempSync(tmpdir()+"/browse-credits-");
  const env = isolated(home);
  process.env.PI_BROWSE_DIR = env.PI_BROWSE_DIR;
  let checks = 0, grants = 0, hold = false, failure = "";
  let paused;
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Content-Type","text/html");
    if (req.url === "/login" && failure === "redirect-error") return req.socket.destroy();
    if (req.url === "/general") {
      checks++;
      if (paused) {
        res.write("<input id=draft>");
        await paused.promise;
      }
      if (failure === "client" || failure === "redirect-error") return res.end('<script>location.replace("/login")</script>');
      if (failure === "route") return res.end('<script>history.replaceState({}, "", "/login")</script>');
      if (failure === "network") return req.socket.destroy();
      return res.end('<input readonly value="org-demo">');
    }
    if (req.url === "/billing/credit-grants") {
      grants++;
      if (hold) return res.end("<input id=draft>");
      return res.end("<table hidden><tr><th>Received<th>State<th>Balance<th>Expires<tr><td>hidden</table>" +
        "<table><thead><tr><th>Balance<th>Expires<th>Received<th>State</thead>" +
        "<tbody><tr><td>$" + checks + ".40<br> / $100.00<td>-<td>Dec 1, 2026<td>Available" +
        "<tr><td colspan=4>bad row</tbody></table><input id=draft>");
    }
    res.end("<title>Working tab</title>");
  }).listen(0,"127.0.0.1");
  let chrome;
  t.after(async () => {
    await chrome?.close();
    server.close();
    rmSync(home, {recursive:true, force:true, maxRetries:4});
  });
  await once(server,"listening");
  const base = "http://127.0.0.1:" + server.address().port + "/";
  const {extension} = await prepare("browse",env);
  // Redirect only the disposable extension to the local fixture.
  const source = extension + "/platform.js";
  const original = readFileSync(source,"utf8");
  const local = original.replace("https://platform.openai.com/settings/organization/",base);
  assert.notEqual(local,original);
  writeFileSync(source,local);
  chrome = await launch(env,extension);
  t.diagnostic(chrome.product);
  const working = await chrome.open(base);
  await until(async () => !!await request({op:"status"},undefined,false).catch(() => false),"native connection");
  const url = base + "billing/credit-grants";
  const pages = async () => (await chrome.pages()).filter(t => t.url === url).map(t => t.targetId);
  const browse = (op,tab) => request({session:"another",op,tab},undefined,false);
  const query = (org="org-demo") => request({op:"platformCredits",org},undefined,false);
  function verify(result, expected) {
    assert.equal(result.org,"org-demo");
    assert.equal(checks,expected);
    assert.deepEqual(result.tables, [[["Balance","Expires","Received","State"],
      ["$" + expected + ".40\n/ $100.00","-","Dec 1, 2026","Available"], []]]);
  }
  async function check(foreground = working) {
    const before = checks;
    verify(await query(),before+1);
    assert.equal(await chrome.evaluate(foreground,"document.visibilityState"),"visible");
  }
  async function activate(targetId) {
    await chrome.call("Target.activateTarget",{targetId});
    await until(() => chrome.evaluate(targetId,"!document.hidden"),"tab visible");
  }

  await check();
  await check();
  assert.deepEqual(await pages(),[]);
  await assert.rejects(query("org-other"),{code:"organization"});
  assert.ok(!(await chrome.pages()).some(t => t.url === base + "general"));

  // Browser redirects and error documents are not user handoffs.
  for (failure of ["client", "route", "network"]) {
    const before = checks;
    for (let n = 0; n < 2; n++) {
      await assert.rejects(query());
      const remaining = (await chrome.pages()).filter(t => t.url.startsWith(base));
      assert.deepEqual(remaining.map(t => t.targetId), [working], failure);
    }
    assert.ok(checks >= before + 2, "failure must not block the next check");
  }
  failure = "";
  await check();

  // A failed client redirect has no commit qualifier proving ownership.
  // It must not cause an unbounded sequence of replacement tabs.
  failure = "redirect-error";
  const beforeFailure = checks;
  for (let n = 0; n < 3; n++) await assert.rejects(query());
  const errors = (await chrome.pages()).filter(t => t.url === base + "login");
  assert.equal(errors.length, 1);
  assert.equal(checks, beforeFailure + 1);
  await chrome.call("Target.closeTarget",{targetId:errors[0].targetId});
  await until(async () => !(await chrome.pages()).some(t => t.targetId === errors[0].targetId),"closed error tab");
  failure = "";
  await check();

  async function privatePage() {
    await until(async () => (await pages()).length === 1,"private grants page");
    const [id] = await pages();
    await until(() => chrome.evaluate(id,"!!document.querySelector('#draft')"),"draft ready");
    assert.doesNotMatch(await browse("tabs"),/credit-grants/);
    await assert.rejects(browse("see",url),/exactly one/);
    return id;
  }

  // A background reload is not a visit. Don't replace the lost tab.
  hold = true;
  const beforeReload = checks;
  const pending = assert.rejects(query());
  const reloaded = await privatePage();
  await chrome.evaluate(reloaded,"window.previousDocument = true; location.reload()");
  await until(() => chrome.evaluate(reloaded,"!window.previousDocument && !!document.querySelector('#draft')"),"new grants document");
  await pending;
  hold = false;
  await assert.rejects(query());
  assert.equal(checks,beforeReload+1);
  assert.deepEqual(await pages(),[reloaded]);
  await chrome.call("Target.closeTarget",{targetId:reloaded});
  await until(async () => !(await pages()).includes(reloaded),"closed reloaded page");
  await check();

  // Only the first grants page lacks a table. The same request must start
  // over at /general exactly once, without switching away from the draft.
  hold = true;
  const beforeVisit = checks, beforeGrants = grants;
  async function visit() {
    const id = await privatePage();
    hold = false;
    await activate(id);
    await chrome.evaluate(id,`
      draft.focus();
      draft.value = 'unsaved';
      window.wasHidden = false;
      document.onvisibilitychange = () => { if (document.hidden) window.wasHidden = true };
      true`);
    return id;
  }
  const [result,visited] = await Promise.all([query(),visit()]);
  verify(result,beforeVisit+2);
  assert.equal(grants,beforeGrants+2);
  assert.deepEqual(await pages(),[visited]);
  await check(visited);
  assert.equal(grants,beforeGrants+3);
  assert.deepEqual(await pages(),[visited]);
  assert.deepEqual(await chrome.evaluate(visited,"[draft.value, document.activeElement === draft, document.hidden, wasHidden]"),
    ["unsaved",true,false,false]);
  assert.match(await browse("see",url),/unsaved/);
  await activate(working);
  await chrome.evaluate(visited,"history.pushState({},'', '/elsewhere');true");
  await check();
  assert.equal(await chrome.evaluate(visited,"draft.value"),"unsaved");

  const originalTab = await chrome.open(url);
  await chrome.evaluate(originalTab,"draft.value='original'");
  await activate(working);
  await check();
  assert.deepEqual(await pages(),[originalTab]);

  const events = createEventBus(), hooks = {};
  register({events, on:(event,fn) => hooks[event] = fn, registerCommand(){}, registerTool(){}});
  await hooks.session_start({}, {mode:"rpc"});
  t.after(() => hooks.session_shutdown());
  const targets = async () => (await chrome.pages()).map(t => t.targetId).sort();
  for (const takeover of [false,true]) {
    const before = await targets(), orgs = checks, bills = grants;
    const controller = new AbortController();
    paused = Promise.withResolvers();
    let read, id;
    events.emit("openai:platform-grants:v2", reader => read = reader);
    const cancelled = assert.rejects(read("org-demo",controller.signal),{name:"AbortError"});
    await until(async () => {
      id = (await chrome.pages()).find(t => t.url === base + "general" && !before.includes(t.targetId))?.targetId;
      return id && await chrome.evaluate(id,"!!document.querySelector('#draft')");
    }, "streaming organization check");
    if (takeover) await activate(id);
    controller.abort();
    await cancelled;
    if (takeover) await chrome.evaluate(id,"draft.value='mine'");
    paused.resolve();
    paused = undefined;

    // Losing the native reply doesn't mean Chrome stopped. A different org
    // can't join the old check and must finish its own verification.
    await assert.rejects(query("org-other"),{code:"organization"});
    assert.equal(checks,orgs+2,"no replacement after cancellation");
    assert.equal(grants,bills,"no billing after cancellation");
    if (takeover) before.push(id);
    assert.deepEqual(await targets(),before.sort());
    await check(takeover ? id : working);
    if (takeover) {
      assert.equal(await chrome.evaluate(id,"draft.value"),"mine");
      await activate(working);
    }
  }

  const workers = async () => (await chrome.call("Target.getTargets")).targetInfos
    .filter(t => t.type === "service_worker" && t.url.endsWith("/worker.js")).map(t => t.targetId);
  const [worker] = await workers();
  assert.ok(worker);
  const from = await request({op:"status"},undefined,false);
  await request({op:"reload",session:"installer",from},undefined,false).catch(() => {});
  await until(async () => !(await workers()).includes(worker),"old worker stopped");
  assert.equal(await chrome.evaluate(originalTab,"draft.value"),"original");
});
