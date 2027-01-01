import test from "node:test";
import assert from "node:assert/strict";
import { createBrowser } from "../../../../packages/pi-browse/chrome/browser.js";

function fixture(debuggerApi, reserved) {
  const events = {};
  const on = name => ({ addListener(fn) { events[name] = fn; } });
  const tab = { id: 41, status: "complete", title: "Inbox", windowId: 2, url: "https://example.org/inbox" };
  const frame = { documentId: "doc1", documentLifecycle: "active", url: tab.url };
  const calls = [];
  const api = {
    debugger: debuggerApi,
    tabs: {
      query: async () => [tab], get: async () => tab,
      onRemoved: on("closed"), onReplaced: on("replaced"),
    },
    webNavigation: {
      getFrame: async () => frame, onBeforeNavigate: on("before"),
      onCommitted: on("commit"), onHistoryStateUpdated: on("route"), onReferenceFragmentUpdated: on("hash"),
    },
    webRequest: { onBeforeRequest: on("start"), onCompleted: on("done"), onErrorOccurred: on("failed") },
    scripting: {
      executeScript: async options => {
        calls.push(options);
        const text = options.args?.[0]?.op === "shot" ? '{"hidden":false}' : "ok";
        return [{ documentId: frame.documentId, result: { text } }];
      },
    },
  };
  const run = createBrowser(api, reserved);
  const call = (op, tab, session = "a") => run({ session, op, tab, ref: "r1", value: "value" });
  const key = async session => (await call("tabs", undefined, session)).split(" ")[0];
  return { api, run, call, calls, key, events, frame };
}

test("open creates a background tab unless explicitly asked to activate it", async () => {
  const { api, run } = fixture();
  const tab = await api.tabs.get();
  tab.status = "complete";
  api.tabs.query = async () => [];
  const created = [];
  api.tabs.create = async options => { created.push(options); return tab; };
  for (const options of [{}, { active: true }, { active: false }]) {
    await run({ session: "a", op: "open", value: tab.url, ...options });
  }
  assert.deepEqual(created, [false, true, false].map(active => ({ url: tab.url, active })));
});

test("open offers only settled, visible, exact documents without reading or authorizing writes", async () => {
  const { api, frame, calls } = fixture();
  const tab = await api.tabs.get();
  tab.status = "complete";
  tab.url = frame.url = "https://example.org/inbox?q=secret#private";
  const hidden = { ...tab, id: 43, pendingUrl: tab.url };
  api.tabs.query = async () => [hidden, tab];
  const run = createBrowser(api, id => id === hidden.id);
  const cmd = { op: "open", session: "a", value: "HTTPS://EXAMPLE.org:443/a/../inbox?q=secret#private", active: true, fresh: false };
  const hint = await run(cmd);
  assert.doesNotMatch(hint, /secret|private|Inbox|\b43-|\br\d+\b/);
  const key = hint.match(/\b41-[a-f0-9-]+/)?.[0];
  assert.ok(key);
  assert.equal(calls.length, 0);
  await assert.rejects(run({ op: "click", session: "a", tab: key, ref: "r1" }));
  await assert.rejects(run({ op: "close", session: "a", tab: key }));
  await run({ op: "see", session: "a", tab: key });
  await assert.rejects(run({ ...cmd, value: "https://user:pass@example.org/" }), e => !/user|pass/.test(e.message));
  frame.url = "https://example.org/changed";
  await assert.rejects(run(cmd));
  frame.url = tab.url;
  api.tabs.query = async () => [hidden];
  let created = 0;
  api.tabs.create = async () => { created++; return tab; };
  await run(cmd);
  assert.equal(created, 1);
});

test("unloaded and failed documents offer recovery, never a handle or automatic navigation", async () => {
  const { api, frame, run, call, calls, key } = fixture();
  const tab = await api.tabs.get();
  const open = () => run({ op:"open", session:"a", value:tab.url, active:true });
  const original = await key();
  api.scripting.executeScript = async () => { throw Error("No script access to an error page"); };
  const replies = [];
  for (const state of [{status:"loading"}, {status:"unloaded"}, {status:"complete", discarded:true},
    {status:"complete", discarded:false}]) {
    Object.assign(tab, state);
    frame.errorOccurred = state.discarded === false;
    const reply = await open();
    replies.push(reply);
    assert.doesNotMatch(reply, /\b41-/);
    if (state.status === "loading") continue;
    assert.match(reply, /fresh:true/);
    assert.doesNotMatch(await call("tabs"), /\b41-/);
    await assert.rejects(call("see", tab.url));
    await assert.rejects(call("see", original));
  }
  assert.notEqual(replies[0], replies[1]);
  assert.notEqual(replies[0], replies[2]);
  assert.notEqual(replies[2], replies[3]);
  assert.equal(calls.length, 0);

  // Unusable matches must not consume the candidate limit.
  const broken = Array.from({length:11}, (_, i) => ({...tab, id:100+i}));
  api.tabs.query = async () => [...broken, tab];
  api.webNavigation.getFrame = async ({tabId}) => ({...frame, errorOccurred:tabId !== tab.id});
  assert.deepEqual((await open()).match(/\b\d+-[a-f0-9-]+/g), [original]);
  assert.equal(calls.length, 0);
});

test("disconnect during lookup cannot dispatch a late open", async () => {
  const { api, run } = fixture();
  const tab = await api.tabs.get();
  tab.status = "complete";
  const lookup = Promise.withResolvers();
  api.tabs.query = () => lookup.promise;
  let created = 0;
  api.tabs.create = async () => { created++; return tab; };
  const result = run({ op: "open", session: "a", value: tab.url });
  run.disconnect();
  lookup.resolve([]);
  await assert.rejects(result);
  assert.equal(created, 0);
});

test("open does not duplicate loading, pending or concurrently opening URLs", async () => {
  const { api, run } = fixture();
  const tab = await api.tabs.get();
  const cmd = { op: "open", session: "a", value: tab.url };
  for (const partial of [{ status: "loading" }, { url: "", pendingUrl: tab.url }, { pendingUrl: "https://other.test/" }]) {
    api.tabs.query = async () => [{ ...tab, status: "complete", ...partial }];
    assert.doesNotMatch(await run(cmd), /\d+-[a-f0-9-]+/);
  }
  tab.status = "complete";
  api.tabs.query = async () => [];
  let created = 0;
  api.tabs.create = async () => { created++; return tab; };
  const results = await Promise.all([run(cmd), run({ ...cmd, session: "b", value: "https://EXAMPLE.org:443/inbox" })]);
  assert.equal(created, 1);
  assert.equal(results.filter(result => /^41-/.test(result)).length, 1);
});

for (const scenario of [
  "direct", "302", "takeover", "takeover then 302", "unexplained URL", "reload",
  "address bar 302", "route", "missing start", "unreported replacement", "disconnect",
  "slow", "slow reload", "late commit",
]) {
  test("scroll may wake only the original open: " + scenario, async t => {
    let woke = false;
    const { api, run, call, events, frame } = fixture({
      onDetach: { addListener() {} }, onEvent: { addListener() {} },
      async attach() {}, async detach() {},
      async sendCommand(_, method, args) {
        if (method === "Emulation.setFocusEmulationEnabled" && args.enabled) woke = true;
      },
    });
    const live = await api.tabs.get();
    const original = live.url, destination = "https://other.test/done";
    const main = { tabId: live.id, frameId: 0 };
    const start = url => events.before({ ...main, url });
    const commit = (url, ...transitionQualifiers) => {
      live.url = frame.url = url;
      events.commit({ ...main, url, documentId: frame.documentId, transitionQualifiers });
    };
    api.tabs.query = async () => [];
    api.tabs.create = async () => {
      // The initial navigation can start before Chrome returns the new tab ID.
      live.status = "loading";
      if (scenario !== "missing start") start(original);
      if (scenario.startsWith("slow")) commit(original);
      return { ...live, status: "loading", pendingUrl: original };
    };
    api.tabs.get = async () => {
      if (live.status === "complete") return live;
      switch (scenario) {
        case "302": commit(destination, "server_redirect"); break;
        case "takeover": start(destination); commit(destination); break;
        case "takeover then 302": start("https://other.test/start"); commit(destination, "server_redirect"); break;
        case "address bar 302": commit(destination, "from_address_bar", "server_redirect"); break;
        case "unexplained URL": commit(destination); break;
        case "reload": commit(original); start(original); frame.documentId = "doc2"; commit(original); break;
        case "route": commit(original); events.route(main); break;
        case "unreported replacement": commit(original); frame.documentId = "doc2"; break;
        case "disconnect": commit(original); run.disconnect(); break;
        default: commit(original);
      }
      live.status = "complete";
      return live;
    };
    api.scripting.executeScript = async () => [{documentId:frame.documentId, result:{text:"hidden"}}];
    const open = () => run({ session: "a", op: "open", value: original });
    let tab;
    if (scenario.startsWith("slow") || scenario === "late commit") {
      t.mock.method(globalThis, "setTimeout", fn => queueMicrotask(fn));
      api.tabs.get = async () => live;
      await assert.rejects(open());
      api.tabs.query = async () => [live];
      if (scenario === "late commit") commit(original);
      if (scenario === "slow reload") {
        start(original);
        frame.documentId = "doc2";
        commit(original);
      }
      live.status = "complete";
      tab = (await call("tabs")).split(" ")[0];
    } else {
      const [key, url] = (await open()).split(" ");
      assert.equal(url, live.url);
      tab = key;
    }
    await call("see", tab);
    await run({ session:"a", op:"scroll", tab, value:"100" });
    assert.equal(woke, ["direct","302","slow"].includes(scenario));
  });
}

test("close rechecks the inspected document and reports only confirmed removal", async () => {
  for (const fault of ["none", "unseen", "reserved", "reload", "pending", "loading", "route", "replaced", "disconnect",
    "draft", "missing guard", "wrong document", "other submission", "still open", "query failed"]) {
    let reserved = false;
    const {api, events, frame, run, key, call} = fixture(undefined, () => reserved);
    const live = await api.tabs.get();
    const tab = await key();
    const removed = [];
    api.tabs.remove = async id => {
      removed.push(id);
      if (fault === "query failed") api.tabs.query = async () => { throw Error("disconnected"); };
      else if (fault !== "still open") api.tabs.query = async () => [];
    };
    if (fault === "other submission") {
      const other = await key("b");
      await call("see", other, "b");
      await call("click", other, "b");
    }
    if (fault !== "unseen") await call("see", tab);
    api.scripting.executeScript = async options => {
      assert.deepEqual(options.target, {tabId:live.id, documentIds:["doc1"]});
      if (fault === "reserved") reserved = true;
      if (fault === "reload") frame.documentId = "doc2";
      if (fault === "pending") live.pendingUrl = live.url;
      if (fault === "loading") live.status = "loading";
      if (fault === "route") events.route({tabId:live.id, frameId:0});
      if (fault === "replaced") events.replaced(42, live.id);
      if (fault === "disconnect") run.disconnect();
      const result = fault === "missing guard" ? {text:""} : {text:"", safeToClose:fault !== "draft"};
      return [{documentId:fault === "wrong document" ? "doc2" : "doc1", result}];
    };
    if (fault === "none") {
      await assert.rejects(call("close", tab, "b"));
      await call("close", tab);
    } else await assert.rejects(call("close", tab), fault);
    assert.deepEqual(removed, ["none","still open","query failed"].includes(fault) ? [live.id] : [], fault);
  }
});

test("handle pressure cannot evict an unverified action",async()=>{
  const {key,call}=fixture();
  const first=await key();
  await call("see",first);
  await call("click",first);
  for(let i=0;i<2049;i++) await key("other-"+i);
  assert.equal(await key(),first);
  await assert.rejects(call("click",first),/Previous action/);
});

test("only a live document handle from the calling session may dispatch", async () => {
  const { api, call, calls, key, frame } = fixture();
  const tab = await key();
  await assert.rejects(call("see"));
  await assert.rejects(call("click", tab));
  await assert.rejects(call("see", tab, "b"));
  await call("see", tab);
  assert.deepEqual(calls[0].target, { tabId: 41, documentIds: ["doc1"] });
  const live = await api.tabs.get();
  live.pendingUrl = "https://example.org/new";
  await assert.rejects(call("click", tab));
  delete live.pendingUrl;
  frame.documentId = "doc2"; // reload before Chrome notifies us
  await assert.rejects(call("click", tab));
  assert.notEqual(await key(), tab);
  assert.equal(calls.length, 1);
});

test("discard missing, mismatched, late and invalidated execution results; never replay", async () => {
  for (const failure of ["missing", "changed", "closed", "replaced", "route", "disconnect"]) {
    const { api, call, events, key } = fixture();
    const tab = await key();
    await call("see", tab);
    let attempts = 0;
    api.scripting.executeScript = async () => {
      attempts++;
      if (failure === "disconnect") throw Error("disconnected");
      if (failure === "missing") return [];
      if (failure === "closed") events.closed(41);
      if (failure === "replaced") events.replaced(42, 41);
      if (failure === "route") events.route({ frameId: 0, tabId: 41 });
      return [{ documentId: failure === "changed" ? "doc2" : "doc1", result: { text: "ok" } }];
    };
    await assert.rejects(call("click", tab), /Verify state/);
    assert.equal(attempts, 1);
  }
});

test("a click with same-document route change can only hand off to a fresh read", async () => {
  for (const fault of ["ok","restricted","pending","replaced","lost","error","disconnect","routeThenDisconnect","disconnectDuringCheck"]) {
    const {api,key,call,frame,events,run}=fixture();
    const tab=await key();
    await call("see",tab);
    const live=await api.tabs.get();
    const exec=api.scripting.executeScript;
    let attempts=0;
    api.scripting.executeScript=async()=>{
      attempts++;
      live.url=frame.url="https://example.org/done?token=secret#private";
      if (fault==="disconnect") run.disconnect();
      else events.route({frameId:0,tabId:41});
      if (fault==="routeThenDisconnect") run.disconnect();
      if (fault==="disconnectDuringCheck") api.tabs.get=async()=>{
        run.disconnect();
        return live;
      };
      if (fault==="pending") live.pendingUrl="https://example.org/wait";
      if (fault==="replaced") frame.documentId="other";
      if (fault==="lost") return [];
      if (fault==="restricted") return [{documentId:"doc1",result:{text:"Click dispatched.\nSTOP: verification"}}];
      return [{documentId:"doc1",result:fault==="error"?{error:"lost"}:{text:"Click dispatched; verify with see."}}];
    };
    if (fault==="restricted") {
      assert.match(await call("click",tab), /\nSTOP: verification/);
    } else if (fault==="ok") {
      const reply=await call("click",tab);
      const next=await key();
      assert.ok(reply.includes(next));
      assert.doesNotMatch(reply,/secret|private/);
      assert.notEqual(next,tab);
      await assert.rejects(call("click",tab),/Verify state/);
      await assert.rejects(call("click",next),/see again/);
      await assert.rejects(call("see",next,"b"),/Verify state/);
      api.scripting.executeScript=exec;
      await call("see",next);
    } else await assert.rejects(call("click",tab));
    assert.equal(attempts,1);
  }
});

test("a concurrent write is rejected, and other sessions must read again", async () => {
  const { api, call, key } = fixture();
  const a = await key(), b = await key("b");
  await Promise.all([call("see", a), call("see", b, "b")]);
  const { promise, resolve } = Promise.withResolvers();
  const exec = api.scripting.executeScript;
  api.scripting.executeScript = async opts => { await promise; return exec(opts); };
  const first = call("fill", a);
  await assert.rejects(call("click", a), /busy/);
  await assert.rejects(call("see", a), /busy/);
  await assert.rejects(call("see", b, "b"), /busy/);
  resolve();
  await first;
  await assert.rejects(call("click", b, "b"), /see again/);
  await call("see", b, "b");
  assert.equal(await call("click", b, "b"), "ok");
});

test("a same-handle write fails immediately until all snapshots settle, even on error", async () => {
  const { api, call, calls, key } = fixture();
  const tab = await key();
  await call("see", tab);
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const exec = api.scripting.executeScript;
  api.scripting.executeScript = async opts => {
    api.scripting.executeScript = exec;
    started.resolve();
    await finish.promise;
    return exec(opts);
  };
  const snapshot = call("see", tab);
  await started.promise;
  assert.equal(await call("see", tab), "ok");
  await assert.rejects(call("fill", tab), /busy/);
  assert.equal(calls.length, 2);
  finish.reject(Error("disconnected"));
  await assert.rejects(snapshot, /Verify state/);
  assert.equal(await call("click", tab), "ok");
});

test("a late snapshot cannot re-enable another session after a write", async () => {
  const { api, call, key } = fixture();
  const a = await key(), b = await key("b");
  await call("see", a);
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const exec = api.scripting.executeScript;
  api.scripting.executeScript = async opts => {
    if (opts.args[0].op === "see") {
      started.resolve();
      await finish.promise;
    }
    return exec(opts);
  };
  const snapshot = call("see", b, "b");
  await started.promise;
  await call("fill", a);
  finish.resolve();
  await assert.rejects(snapshot, /changed while reading/);
  await assert.rejects(call("click", b, "b"), /see again/);
});

test("network windows are per session and use start order, not completion order", async () => {
  const { call, key, events } = fixture();
  const a = await key(), b = await key("b");
  const request = id => ({ tabId: 41, documentId: "doc1", method: "POST",
    url: "https://example.org/save", requestId: id });
  await call("see", a);
  events.start(request("old"));
  await assert.rejects(call("net", b, "b"), /see first/);
  await call("see", b, "b");
  events.done({ ...request("old"), statusCode: 200 });
  assert.doesNotMatch(await call("net", b, "b"), /200/);
  events.start(request("previous"));
  await call("click", a);
  events.done({ ...request("previous"), statusCode: 204 });
  events.start(request("fresh"));
  events.done({ ...request("fresh"), statusCode: 422 });
  const log = await call("net", a);
  assert.match(log, /^#previous POST 204/m);
  assert.match(log, /^\+ #fresh POST 422/m);
  await assert.rejects(call("net", b, "b"), /see first/);
  await call("see", b, "b");
  assert.doesNotMatch(await call("net", b, "b"), /200|204|422/);
});

test("a slow failure resurfaces in default net without changing its observation or action window", async () => {
  const { call, key, events, run } = fixture();
  const a = await key(), b = await key("b");
  const request = id => ({ tabId: 41, documentId: "doc1", method: "POST",
    url: "https://example.org/save", requestId: String(id) });
  await call("see", a);
  events.start(request(1));
  await call("click", a);
  for (let i = 2; i <= 41; i++) {
    events.start(request(i));
    events.done({ ...request(i), statusCode: 200 });
  }
  await call("see", b, "b");
  events.done({ ...request(1), statusCode: 500 });
  const log = await call("net", a);
  assert.match(log, /^#1 POST 500/m);
  assert.match(log, /^\+ #41 POST 200/m);
  assert.match(log, /truncated/i);
  assert.equal(await call("net", b, "b"), "No matching fetch/XHR observed.");
  const full = await run({ op: "net", session: "a", tab: a, limit: 40 });
  assert.equal(full.match(/#\d+ POST/g).length, 40);
  assert.match(await run({ op: "net", session: "a", tab: a, match: "missing" }), /truncated/i);
});

test("network evidence is bounded and belongs to the observed document only", async () => {
  const { call, key, events } = fixture();
  const tab = await key();
  const e = { tabId: 41, documentId: "doc1", method: "POST", url: "https://example.org/save?q=private" };
  events.start({ ...e, requestId: 1 });
  await call("see", tab);
  events.done({ ...e, requestId: 1, statusCode: 200 });
  events.failed({ ...e, requestId: 2, error: "blocked", documentId: "subframe" });
  events.done({ ...e, tabId: 42, requestId: 3, statusCode: 404 });
  events.start({ ...e, requestId: 4 });
  assert.match(await call("net", tab), /pending/);
  events.done({ ...e, requestId: 4, statusCode: 409 });
  assert.equal(await call("net", tab), "#4 POST 409 https://example.org/save");
  for (let i = 5; i <= 50; i++) {
    events.start({ ...e, requestId: i });
    events.failed({ ...e, requestId: i, error: "blocked" });
  }
  const log = await call("net", tab);
  assert.equal(log.match(/^#\d+ POST blocked/gm).length, 12);
  assert.match(log, /truncated/i);
  assert.match(log, /last 12 of 40/);
});

test("prose does not start traffic collection or clear a pending action", async () => {
  const {run,call,key,api}=fixture();
  const tab=await key();
  const read=()=>run({op:"see",session:"a",tab,prose:true});
  await assert.rejects(run({op:"rows",session:"a",tab,match:"x",prose:true}),/read-only/);
  await assert.rejects(run({op:"see",session:"a",tab,prose:"yes"}),/read-only/);
  await read();
  await assert.rejects(call("net",tab),/see first/);
  await assert.rejects(call("click",tab),/see again/);
  await call("see",tab);
  await call("click",tab);
  api.scripting.executeScript=async()=>[{documentId:"doc1",result:{text:"prose",complete:true,checked:false}}];
  await read();
  await assert.rejects(call("click",tab),/Previous action/);
});

test("URL shorthand only reads a unique document; disconnect invalidates all handles",async()=>{
  const {api,run,call,calls}=fixture();
  const live=await api.tabs.get();
  const snapshot=await call("see",live.url);
  const key=snapshot.split("\n")[0];
  assert.match(key,/^41-/);
  await assert.rejects(call("click",live.url));
  api.tabs.query=async()=>[live,{...live,id:42,url:live.url+"?other"}];
  await assert.rejects(call("see",live.url),/exactly one/);
  await assert.rejects(call("close",live.url));
  run.disconnect();
  await assert.rejects(call("click",key));
  assert.equal(calls.length,1);
});

test("tab URLs omit secrets, writes stop on main document access failures across sessions",async()=>{
  for (const code of [403,429]) {
    const {api,call,key,events,frame,calls,run}=fixture();
    const live=await api.tabs.get();
    live.url=frame.url="https://example.org/inbox?ticket=private#secret";
    assert.doesNotMatch(await call("tabs"),/private|secret/);
    const a=await key();
    await call("see",a);
    events.done({tabId:41,documentId:"doc1",type:"main_frame",requestId:"nav",
      method:"GET",url:frame.url,statusCode:code});
    assert.throws(run.assertReloadable,/restriction/);
    const b=await key("b");
    assert.match(await call("see",b,"b"),/STOP/);
    const before=calls.length;
    await assert.rejects(call("click",a),/STOP/);
    await assert.rejects(call("fill",b,"b"),/STOP/);
    assert.equal(calls.length,before);
    events.route({frameId:0,tabId:41});
    assert.match(await call("see",await key()),/STOP/);
    frame.documentId="doc2";
    events.commit({frameId:0,tabId:41,documentId:"doc2"});
    const fresh=await key();
    run.assertReloadable();
    await call("see",fresh);
    await call("fill",fresh);
  }
});

test("after a click on a partial page, unrelated actions work without replaying the click", async () => {
  const {api,run,key,call}=fixture();
  const tab=await key(), actions=[];
  api.scripting.executeScript=async ({args:[cmd]})=>{
    if (["click","scroll","fill"].includes(cmd.op)) actions.push([cmd.op,cmd.ref]);
    return [{documentId:"doc1",result:{text:"partial",checked:false,complete:false}}];
  };
  await call("see",tab);
  await call("click",tab);
  await call("see",tab);
  await run({op:"fill",session:"a",tab,ref:"r2",value:"next"});
  await run({op:"scroll",session:"a",tab,value:"100"});
  assert.deepEqual(actions, [["click","r1"], ["fill","r2"], ["scroll",undefined]]);
});

test("distant updates after a click omit unchanged middle rows",async()=>{
  const {api,call,key}=fixture();
  const tab=await key();
  let text="before\nunchanged\nold";
  api.scripting.executeScript=async()=>[{documentId:"doc1",result:{text}}];
  await call("see",tab);
  await call("click",tab);
  text="after\nunchanged\nnew";
  const diff=await call("diff",tab);
  assert.match(diff,/after.*new/s);
  assert.doesNotMatch(diff,/unchanged/);
});

test("an unrelated read does not authorize a duplicate action on the same target",async()=>{
  const {api,run,key}=fixture();
  const tab=await key();
  const cmd={session:"a",tab,ref:"r8"};
  api.scripting.executeScript=async ({args:[c]})=>[{
    documentId:"doc1",result:{text:c.match==="other"?"other":"send",checked:c.match==="send" && c.checkRef==="r8",complete:true}
  }];
  await run({...cmd,op:"see"});
  await run({...cmd,op:"click"});
  assert.match(await run({...cmd,op:"see",match:"other"}),/other/);
  await assert.rejects(run({...cmd,op:"click"}),/Previous/);
  await run({...cmd,op:"see",match:"send"});
  await run({...cmd,op:"fill",value:"a"});
});

test("background request failures remain visible without locking either session", async () => {
  for (const [type, method] of [["ping","POST"], ["xmlhttprequest","POST"], ["xmlhttprequest","GET"]]) {
    for (const [statusCode, origin] of [[403, "https://example.org"], [429, "https://example.org"],
        [403, "https://other.test"], [429, "https://other.test"]]) {
      const {key, call, events, run} = fixture();
      const tab = await key();
      await call("see", tab);
      const e = {tabId:41, documentId:"doc1", type, requestId:"one",
        method, url:origin + "/metrics"};
      events.start(e);
      events.done({...e, statusCode});
      assert.match(await call("net", tab), new RegExp(method + " " + statusCode));
      await call("fill", tab);
      const other = await key("b");
      await call("see", other, "b");
      await call("scroll", other, "b");
      run.assertReloadable();
    }
  }
});

test("background traffic cannot veto a first click even across transports", async () => {
  for (const type of ["ping", "xmlhttprequest"]) {
    for (const statusCode of [403, 429]) {
      const { events, key, call, calls } = fixture();
      const tab = await key();
      await call("see", tab);
      const e = {tabId:41, documentId:"doc1", requestId:"q", type, method:"POST", url:"https://other.test/metrics"};
      events.start(e);
      events.done({...e, statusCode});
      assert.equal(await call("click", tab), "ok");
      assert.equal(calls.filter(c => c.args[0].op === "click").length, 1);
    }
  }
});

test("a main document restriction stops writes even without observing its request", async()=>{
  for (const statusCode of [403,429]) {
    const {events,key,call}=fixture();
    const tab=await key();
    await call("see",tab);
    events.done({tabId:41,documentId:"doc1",requestId:"q",type:"main_frame",
      method:"GET",url:"https://example.org/inbox",statusCode});
    await assert.rejects(call("click",tab),/STOP/);
  }
});

test("a fresh paged view can acknowledge an API denial when no submission is outstanding", async()=>{
  const {api, key, call, events}=fixture();
  const tab=await key();
  api.scripting.executeScript=async()=>[{documentId:"doc1",result:{text:"page 1",complete:false,checked:false}}];
  await call("see",tab);
  const e={tabId:41,documentId:"doc1",requestId:"x",type:"xmlhttprequest",
    method:"POST",url:"https://other.test/metrics"};
  events.start(e);
  events.done({...e,statusCode:429});
  assert.match(await call("net",tab),/429/);
  assert.equal(await call("see",tab),"page 1");
  assert.equal(await call("click",tab),"page 1");
});

test("inspect a denied API submission before continuing, without a permanent document lock",async()=>{
  const {api, key, call, events, run}=fixture();
  const tab=await key();
  api.scripting.executeScript=async()=>[{documentId:"doc1",result:{text:"review",complete:true,checked:false}}];
  await call("see",tab);
  await call("click",tab);
  const e={tabId:41,documentId:"doc1",requestId:"x",type:"xmlhttprequest",
    method:"POST",url:"https://example.org/orders"};
  events.start(e);
  events.done({...e,statusCode:403});
  await assert.rejects(call("click",tab),/STOP|Previous action/);
  assert.throws(run.assertReloadable);
  assert.match(await call("see",tab),/403/);
  await call("fill",tab);
  assert.doesNotMatch(await call("see",tab),/403/);
  run.assertReloadable();
});

test("drag requires inspection after release, even if its acknowledgement is lost", async () => {
  for (const lost of [false, true]) {
    let releases = 0;
    const { api, run, key, call } = fixture({
      onEvent: { addListener() {} }, onDetach: { addListener() {} },
      attach: async () => {}, detach: async () => {},
      async sendCommand(_, method, params) {
        if (method === "Input.dispatchMouseEvent" && params.type === "mouseReleased") {
          releases++;
          if (lost) throw Error("lost release");
        }
      },
    });
    const tab = await key();
    await call("see", tab);
    api.scripting.executeScript = async ({ args: [cmd] }) => {
      const result = cmd.op === "drag"
        ? { text: JSON.stringify({ x: 1, y: 2, toX: 9, toY: 10 }) }
        : { text: "ok", checked: cmd.checkRef === "r1" && !cmd.match };
      return [{ documentId: "doc1", result }];
    };
    const drag = () => run({ session: "a", op: "drag", tab, ref: "r1", value: "r2" });
    if (lost) await assert.rejects(drag());
    else assert.match(await drag(), /effect unknown/);
    assert.throws(run.assertReloadable, /Unverified action/);
    await assert.rejects(drag(), /Previous action/);
    assert.equal(releases, 1);
    await run({ session: "a", op: "see", tab, match: "unrelated" });
    await assert.rejects(call("click", tab), /Previous action/);
    await call("see", tab);
    assert.equal(await call("click", tab), "ok");
  }
});

test("failed debugger detach blocks writes across handles, never readback; Chrome detach clears the guard", async () => {
  let detach;
  const {api,run,key,call}=fixture({
    onEvent:{addListener(){}},onDetach:{addListener(fn){detach=fn;}},
    attach:async()=>{},detach:async()=>{throw Error("not confirmed");},
    sendCommand:async()=>({data:"image"})
  });
  const a=await key(), b=await key("b");
  await assert.rejects(run({op:"shot",tab:a,session:"a"}),/cleanup unresolved/);
  for(const [tab,session] of [[a,"a"],[b,"b"]]){
    assert.equal(await call("see",tab,session),"ok");
    await assert.rejects(call("click",tab,session),/writes paused/);
  }
  detach({tabId:(await api.tabs.get()).id});
  assert.equal(await call("click",a),"ok");
});

test("diff cannot substitute for a fresh row inspection after paging", async()=>{
  const {api,run,key,call}=fixture();
  const tab=await key();
  const query=op=>run({op,session:"a",tab,match:"record"});
  api.scripting.executeScript=async ({args:[c]})=>[{
    documentId:"doc1",result:{text:"record",complete:true,checked:c.op==="rows" && c.checkRef==="r1"}
  }];
  await query("rows");
  await call("click",tab);
  await query("diff");
  await assert.rejects(call("click",tab),/Previous action/);
  assert.equal(await query("rows"),"record");
  await call("click",tab);
});

test("near preserves the diff baseline, reports new HTTP failures without URLs, and requires the original target", async()=>{
  const {api,run,key,events}=fixture();
  const tab=await key();
  const command=(op,ref="r4")=>run({op,session:"a",tab,ref});
  let view="before\nunchanged";
  api.scripting.executeScript=async ({args:[c]})=>[{
    documentId:"doc1", result:{text:c.op==="near"?"local":view,complete:true,checked:c.checkRef===c.ref}
  }];
  await command("see");
  const fail=(requestId,statusCode)=>{
    const e={tabId:41,documentId:"doc1",method:"POST",url:"https://example.org/private?key=secret",requestId};
    events.start(e);events.done({...e,statusCode});
  };
  fail("early",500);
  await command("click");
  fail("later",409);
  assert.match(await command("near","r5"),/local/);
  await assert.rejects(command("click"),/Previous action/);
  const after=await command("near");
  assert.match(after,/HTTP 409.*cause unknown.*net/);
  assert.doesNotMatch(after,/500|private|secret/);
  view="now\nunchanged";
  const diff=await command("diff");
  assert.match(diff,/before.*now/s);
  assert.doesNotMatch(diff,/local|unchanged/);
});

function takeoverFixture(extra = {}) {
  const events = {};
  const on = name => ({ addListener(fn) { events[name] = fn; } });
  const tab = { id: 41, status: "complete", title: "Inbox", windowId: 2, url: "https://example.org/inbox", active: false };
  const frame = { documentId: "doc1", documentLifecycle: "active", url: tab.url };
  let woke = 0, detached = 0;
  const api = {
    debugger: {
      onDetach: on("detach"), onEvent: on("event"),
      async attach() {}, async detach() { detached++; },
      async sendCommand(_, method, args) {
        if (method === "Emulation.setFocusEmulationEnabled" && args.enabled) woke++;
      },
    },
    tabs: {
      query: async () => [], get: async () => tab,
      create: async opts => {
        tab.active = !!opts.active;
        tab.status = "loading";
        events.before({ tabId: tab.id, frameId: 0, url: tab.url });
        events.commit({ tabId: tab.id, frameId: 0, url: tab.url, documentId: frame.documentId, transitionQualifiers: [] });
        tab.status = "complete";
        return { ...tab };
      },
      update: async (_id, opts) => {
        Object.assign(tab, opts);
        if (opts.active) {
          events.activated({ tabId: tab.id });
          events.highlighted({ tabIds: [tab.id] });
        }
        return { ...tab };
      },
      onRemoved: on("closed"), onReplaced: on("replaced"),
      onActivated: on("activated"), onHighlighted: on("highlighted"),
      onDetached: on("detached"), onMoved: on("moved"), onUpdated: on("updated"),
    },
    webNavigation: {
      getFrame: async () => frame, onBeforeNavigate: on("before"),
      onCommitted: on("commit"), onHistoryStateUpdated: on("route"), onReferenceFragmentUpdated: on("hash"),
    },
    webRequest: { onBeforeRequest: on("start"), onCompleted: on("done"), onErrorOccurred: on("failed") },
    scripting: {
      executeScript: async () => [{ documentId: frame.documentId, result: { text: "hidden" } }],
    },
    ...extra,
  };
  const run = createBrowser(api);
  return { api, run, events, tab, frame, stats: () => ({ woke, detached }) };
}

for (const [label, trigger] of [
  ["activated", e => e.activated({ tabId: 41 })],
  ["highlighted", e => e.highlighted({ tabIds: [41] })],
  ["detached", e => e.detached(41)],
  ["moved", e => e.moved(41)],
  ["pinned", e => e.updated(41, { pinned: true })],
  ["grouped", e => e.updated(41, { groupId: 7 })],
  ["split", e => e.updated(41, { splitViewId: 3 })],
]) {
  test("user takeover stops operations and retires background ownership: " + label, async () => {
    const { api, run, events, tab, stats } = takeoverFixture();
    const [key] = (await run({ session: "a", op: "open", value: tab.url })).split(" ");
    await run({ session: "a", op: "see", tab: key });
    trigger(events);
    await assert.rejects(run({ session: "a", op: "see", tab: key }), /changed|unavailable/);
    await assert.rejects(run({ session: "a", op: "close", tab: key }), /changed|unavailable/);
    await assert.rejects(run({ session: "a", op: "scroll", tab: key, value: "100" }), /changed|unavailable/);
    // Even if later explicitly re-inspected via tabs, background ownership stays retired.
    api.tabs.query = async () => [tab];
    const [rebound] = (await run({ session: "a", op: "tabs" })).split(" ");
    await run({ session: "a", op: "see", tab: rebound });
    await run({ session: "a", op: "scroll", tab: rebound, value: "100" });
    assert.equal(stats().woke, 0);
  });
}

test("explicit open(active:true) never claims background ownership", async () => {
  const { run, tab, stats } = takeoverFixture();
  const [key] = (await run({ session: "a", op: "open", value: tab.url, active: true })).split(" ");
  await run({ session: "a", op: "see", tab: key });
  await run({ session: "a", op: "scroll", tab: key, value: "100" });
  assert.equal(stats().woke, 0);
});

test("explicit activate retires background ownership without invalidating the handle", async () => {
  const { run, tab, stats } = takeoverFixture();
  const [key] = (await run({ session: "a", op: "open", value: tab.url })).split(" ");
  await run({ session: "a", op: "see", tab: key });
  assert.match(await run({ session: "a", op: "activate", tab: key }), /Active/);
  await run({ session: "a", op: "see", tab: key });
  await run({ session: "a", op: "scroll", tab: key, value: "100" });
  assert.equal(stats().woke, 0);
});

test("takeover during open(active:false) stops open and issues no handle", async () => {
  const { api, run, events, tab, frame, stats } = takeoverFixture();
  let gets = 0, scripts = 0;
  api.tabs.get = async () => { gets++; return tab; };
  api.scripting.executeScript = async () => { scripts++; return [{ documentId: frame.documentId, result: { text: "hidden" } }]; };
  api.tabs.create = async () => {
    tab.status = "loading";
    events.before({ tabId: tab.id, frameId: 0, url: tab.url });
    events.activated({ tabId: tab.id });
    events.commit({ tabId: tab.id, frameId: 0, url: tab.url, documentId: frame.documentId, transitionQualifiers: [] });
    tab.status = "complete";
    return { ...tab };
  };
  await assert.rejects(run({ session: "a", op: "open", value: tab.url }), /taken over by user/);
  assert.equal(gets, 0);
  assert.equal(scripts, 0);
  // Even if the user later explicitly asks to inspect it via tabs, background ownership stays retired.
  api.tabs.query = async () => [tab];
  const [rebound] = (await run({ session: "a", op: "tabs" })).split(" ");
  await run({ session: "a", op: "see", tab: rebound });
  await run({ session: "a", op: "scroll", tab: rebound, value: "100" });
  assert.equal(stats().woke, 0);
});

test("takeover during waitForOpen stops open and issues no handle", async () => {
  const { api, run, events, tab, frame, stats } = takeoverFixture();
  let fired = false;
  api.tabs.create = async () => {
    tab.status = "loading";
    events.before({ tabId: tab.id, frameId: 0, url: tab.url });
    return { ...tab };
  };
  api.tabs.get = async () => {
    if (!fired) {
      fired = true;
      events.activated({ tabId: tab.id });
      events.commit({ tabId: tab.id, frameId: 0, url: tab.url, documentId: frame.documentId, transitionQualifiers: [] });
      tab.status = "complete";
    }
    return tab;
  };
  await assert.rejects(run({ session: "a", op: "open", value: tab.url }), /taken over by user/);
  api.tabs.query = async () => [tab];
  const [rebound] = (await run({ session: "a", op: "tabs" })).split(" ");
  await run({ session: "a", op: "see", tab: rebound });
  await run({ session: "a", op: "scroll", tab: rebound, value: "100" });
  assert.equal(stats().woke, 0);
});

test("unrelated tab activation during open(active:false) does not abort open", async () => {
  const { api, run, events, tab, frame, stats } = takeoverFixture();
  api.tabs.create = async () => {
    tab.status = "loading";
    events.before({ tabId: tab.id, frameId: 0, url: tab.url });
    events.activated({ tabId: 999 });
    events.commit({ tabId: tab.id, frameId: 0, url: tab.url, documentId: frame.documentId, transitionQualifiers: [] });
    tab.status = "complete";
    return { ...tab };
  };
  const [key] = (await run({ session: "a", op: "open", value: tab.url })).split(" ");
  await run({ session: "a", op: "see", tab: key });
  await run({ session: "a", op: "scroll", tab: key, value: "100" });
  assert.equal(stats().woke, 1);
});

test("user takeover stops operations on reused work tab and preserves reinspection", async () => {
  const { api, run, events, tab, stats } = takeoverFixture();
  api.tabs.query = async () => [tab];
  const [key] = (await run({ session: "a", op: "tabs" })).split(" ");
  await run({ session: "a", op: "see", tab: key });
  // Unrelated tab takeover must not touch our handle or release debugger.
  events.activated({ tabId: 999 });
  assert.equal(stats().detached, 0);
  // Takeover of the reused work tab revokes its handle immediately.
  events.activated({ tabId: tab.id });
  await assert.rejects(run({ session: "a", op: "scroll", tab: key, value: "100" }), /changed|unavailable/);
  await assert.rejects(run({ session: "a", op: "see", tab: key }), /changed|unavailable/);
  // Explicit reinspection via tabs + see works again without claiming background ownership.
  const [rebound] = (await run({ session: "a", op: "tabs" })).split(" ");
  assert.notEqual(rebound, key);
  await run({ session: "a", op: "see", tab: rebound });
  await run({ session: "a", op: "scroll", tab: rebound, value: "100" });
  assert.equal(stats().woke, 0);
});

test("takeover during open reuse await issues no handle", async () => {
  const { api, run, events, tab, frame } = takeoverFixture();
  api.tabs.query = async () => [tab];
  api.webNavigation.getFrame = async () => {
    events.activated({ tabId: tab.id });
    return frame;
  };
  await assert.rejects(run({ session: "a", op: "open", value: tab.url }), /taken over by user/);
});
