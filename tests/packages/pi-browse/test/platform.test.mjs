import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createPlatformCredits } from "../../../../packages/pi-browse/chrome/platform.js";

function fixture(t) {
  t.mock.timers.enable({apis:["setTimeout","Date"]});
  const channel = () => {
    const listeners = new Set();
    return {
      addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
      send: (...args) => listeners.forEach(fn => fn(...args)), count: () => listeners.size,
    };
  };
  const calls = [];
  const pages = new Map();
  let next = 7;
  const tabs = {
    onHighlighted:channel(), onReplaced:channel(),
    onActivated:channel(), onDetached:channel(), onUpdated:channel(), onRemoved:channel(), onMoved:channel(),
    async create(options) {
      assert.equal(options.active, false);
      assert.equal(options.windowId, 3);
      assert.equal(options.url,"about:blank");
      const id = next++;
      const tab = {id, windowId:3, status:"complete", active:false, url:options.url};
      pages.set(id,tab);
      calls.push("open " + id);
      return tab;
    },
    async get(id) {
      if (!pages.has(id)) throw Error("closed");
      return {...pages.get(id)};
    },
    async update(id, options) {
      assert.deepEqual(Object.keys(options),["url"]);
      calls.push(options.url.split("/").pop() + " " + id);
      api.webNavigation.onBeforeNavigate.send({tabId:id,frameId:0,url:options.url});
      commit(id,options.url);
    },
    async remove(id) { calls.push("close " + id); pages.delete(id); tabs.onRemoved.send(id); },
  };
  function commit(id,url,transitionQualifiers=[]) {
    const documentId = "doc" + ++docs;
    Object.assign(pages.get(id),{url,documentId});
    tabs.onUpdated.send(id,{url,status:"loading"});
    api.webNavigation.onCommitted.send({tabId:id,frameId:0,url,documentId,transitionQualifiers});
  }
  const reads = [];
  let docs = 0, balance = 0;
  const api = {
    tabs, windows:{getLastFocused:async()=>({type:"normal",id:3})},
    webNavigation:{
      onCommitted:channel(), onBeforeNavigate:channel(), onErrorOccurred:channel(),
      getFrame:async ({tabId}) => pages.get(tabId),
    },
    scripting:{executeScript:async opts=>{
      assert.equal(opts.world,"ISOLATED");
      const tab = pages.get(opts.target.tabId);
      assert.ok(owner.owns(tab.id));
      assert.deepEqual(opts.args,[tab.url]);
      reads.push(tab.url);
      return [{documentId:tab.documentId,result:tab.url.endsWith("/general")?"org-demo":[[["table " + ++balance]]]}];
    }},
  };
  const owner = createPlatformCredits(api);
  const credits = owner.check;
  const tick = async ms => { t.mock.timers.tick(ms); await setImmediate(); };
  async function run(rounds = 2) {
    const result = credits("org-demo",Date.now()+3000);
    result.catch(() => {});
    await setImmediate();
    for (let n = 0; n < rounds; n++) await tick(300);
    return result;
  }
  return {pages, calls, api, run, tick, credits, owner, commit, reads};
}

test("each independent check closes its own private tab before returning", async t => {
  const {calls,run,api,owner,pages} = fixture(t);
  const remove = api.tabs.remove;
  api.tabs.remove = async id => {
    assert.ok(owner.owns(id));
    await remove(id);
  };
  const listeners = () => [api.tabs.onActivated.count(),api.webNavigation.onCommitted.count()];
  const idle = listeners();
  assert.deepEqual(await run(),{org:"org-demo",tables:[[["table 1"]]]});
  assert.equal(pages.size,0);
  assert.deepEqual(await run(),{org:"org-demo",tables:[[["table 2"]]]});
  assert.deepEqual(calls,["open 7","general 7","credit-grants 7","close 7","open 8","general 8","credit-grants 8","close 8"]);
  assert.deepEqual(listeners(),idle);
});

test("overlap shares same-org work but rechecks a different org before billing", async t => {
  const {calls,run,credits,tick} = fixture(t);
  const first = run();
  const second = credits("org-demo",Date.now()+3000);
  const other = assert.rejects(credits("org-other",Date.now()+3000),{code:"organization"});
  assert.deepEqual(await Promise.all([first,second]),Array(2).fill({org:"org-demo",tables:[[["table 1"]]]}));
  await tick(300);
  await other;
  assert.deepEqual(calls,["open 7","general 7","credit-grants 7","close 7","open 8","general 8","close 8"]);
});

for (const stage of ["queued","org","read","handoff","billing"]) {
  test("cancelling the last client stops before the next browser action: " + stage, async t => {
    const {api,calls,credits,reads,tick,pages} = fixture(t);
    const stop = new AbortController();
    if (stage === "read") {
      const execute = api.scripting.executeScript;
      api.scripting.executeScript = async opts => {
        const reply = await execute(opts);
        stop.abort();
        return reply;
      };
    }
    const rejected = assert.rejects(credits("org-demo",Date.now()+3000,stop.signal));
    if (stage !== "queued") await setImmediate();
    if (stage === "billing") await tick(300);
    if (stage === "handoff") api.tabs.onActivated.send({tabId:7});
    if (stage !== "read") stop.abort();
    await setImmediate();
    for (let i=0; i<3; i++) await tick(300);
    await rejected;
    const expected = stage === "queued" ? [] : ["open 7","general 7"];
    if (stage === "billing") expected.push("credit-grants 7");
    if (stage !== "queued" && stage !== "handoff") expected.push("close 7");
    assert.deepEqual(calls,expected);
    assert.deepEqual([...pages.keys()],stage === "handoff" ? [7] : []);
    assert.deepEqual(reads.map(u=>u.split("/").pop()),["read","billing"].includes(stage) ? ["general"] : []);
  });
}

test("only the cancelling caller loses a shared reading; a cancelled queued org never runs", async t => {
  const {credits,calls,tick} = fixture(t);
  const stop = new AbortController();
  const until = Date.now()+3000;
  const first = assert.rejects(credits("org-demo",until,stop.signal));
  const live = credits("org-demo",until,new AbortController().signal);
  const queued = assert.rejects(credits("org-other",until,stop.signal));
  await setImmediate();
  stop.abort();
  for (let i=0; i<3; i++) await tick(300);
  await Promise.all([first,queued]);
  assert.equal((await live).tables[0][0][0],"table 1");
  assert.deepEqual(calls,["open 7","general 7","credit-grants 7","close 7"]);
});

test("a new check waits for cancelled work to clean up instead of reviving it", async t => {
  const {credits,calls,tick} = fixture(t);
  const until = Date.now()+3000;
  const a = new AbortController(), b = new AbortController();
  const before = [a,b].map(client=>assert.rejects(credits("org-demo",until,client.signal)));
  await setImmediate();
  a.abort();
  b.abort();
  const after = credits("org-demo",until);
  after.catch(()=>{});
  for (let i=0; i<3; i++) await tick(300);
  await Promise.all(before);
  assert.equal((await after).tables[0][0][0],"table 1");
  assert.deepEqual(calls,["open 7","general 7","close 7","open 8","general 8","credit-grants 8","close 8"]);
});

test("taking the org tab gives it to the user and moves all waiters to one new check", async t => {
  const {calls,run,api,reads,pages,owner,credits,tick} = fixture(t);
  const first = credits("org-demo",Date.now()+3000);
  const second = credits("org-demo",Date.now()+3000);
  await setImmediate();
  assert.ok(owner.owns(7));
  api.tabs.onHighlighted.send({tabIds:[7]});
  api.tabs.onActivated.send({tabId:7});
  api.tabs.onActivated.send({tabId:1});
  assert.ok(!owner.owns(7));
  const results = Promise.all([first,second]);
  results.catch(() => {});
  for (let n = 0; n < 3; n++) await tick(300);
  assert.deepEqual(await results,Array(2).fill({org:"org-demo",tables:[[["table 1"]]]}));
  assert.deepEqual(reads.map(url=>url.split("/").pop()),["general","credit-grants"]);
  assert.deepEqual(calls,["open 7","general 7","open 8","general 8","credit-grants 8","close 8"]);
  assert.deepEqual([...pages.keys()],[7]);
  await run();
  assert.equal(calls.at(-1),"close 9");
  assert.deepEqual([...pages.keys()],[7]);
});

test("a foreground snapshot alone is enough to leave the tab to its user", async t => {
  const {api,run,calls,pages} = fixture(t);
  const get = api.tabs.get;
  api.tabs.get = async id => ({...await get(id),active:id === 7});
  assert.equal((await run()).tables[0][0][0],"table 1");
  assert.deepEqual(calls,["open 7","open 8","general 8","credit-grants 8","close 8"]);
  assert.equal(pages.get(7).url,"about:blank");
});

test("a replacement must verify the organization again before it can open billing", async t => {
  const {api,run,calls,pages} = fixture(t);
  const execute = api.scripting.executeScript;
  api.scripting.executeScript = async opts => {
    const reply = await execute(opts);
    if (opts.target.tabId === 7) api.tabs.onActivated.send({tabId:7});
    else reply[0].result = "org-other";
    return reply;
  };
  await assert.rejects(run(3),{code:"organization"});
  assert.deepEqual(calls,["open 7","general 7","open 8","general 8","close 8"]);
  assert.deepEqual([...pages.keys()],[7]);
});

test("a known organization mismatch is final even if the tab becomes active during cleanup", async t => {
  const {api,credits,calls,reads,tick} = fixture(t);
  const get = api.tabs.get;
  api.tabs.get = async id => {
    if (reads.length) api.tabs.onActivated.send({tabId:id});
    return get(id);
  };
  const denied = assert.rejects(credits("org-other",Date.now()+3000), {code:"organization"});
  await setImmediate();
  await tick(300);
  await denied;
  assert.deepEqual(calls,["open 7","general 7"]);
});

test("two consecutive activations cannot start a loop or block a future independent check", async t => {
  const {api,run,calls,pages} = fixture(t);
  const update = api.tabs.update;
  api.tabs.update = async (id,options) => {
    await update(id,options);
    if (id <= 8) api.tabs.onActivated.send({tabId:id});
  };
  await assert.rejects(run(4));
  assert.deepEqual(calls,["open 7","general 7","open 8","general 8"]);
  assert.deepEqual([...pages.keys()],[7,8]);
  await run();
  assert.equal(calls.at(-1),"close 9");
  assert.deepEqual([...pages.keys()],[7,8]);
});

for (const failure of ["navigation", "removal"]) {
  test("a replacement lost to " + failure + " still blocks further duplicates", async t => {
    const {api,run,calls,pages} = fixture(t);
    const update = api.tabs.update;
    api.tabs.update = async (id,options) => {
      await update(id,options);
      if (id === 7) api.tabs.onActivated.send({tabId:id});
      else if (failure === "navigation") pages.get(id).documentId = "unknown";
    };
    api.tabs.remove = async () => { throw Error("busy"); };
    if (failure === "navigation") await assert.rejects(run(3));
    else assert.equal((await run(3)).tables[0][0][0],"table 1");
    await assert.rejects(run());
    assert.deepEqual(calls.filter(call => call.startsWith("open ")),["open 7","open 8"]);
    assert.deepEqual([...pages.keys()],[7,8]);
  });
}

test("handoff does not renew the deadline or open a tab after it", async t => {
  const {calls,api,credits,tick} = fixture(t);
  const expired = assert.rejects(credits("org-demo",Date.now()+150));
  await setImmediate();
  api.tabs.onActivated.send({tabId:7});
  await tick(300);
  await expired;
  assert.deepEqual(calls,["open 7","general 7"]);
});

test("expiring during the first page never authorizes a late billing navigation", async t => {
  const {calls, credits, tick, reads} = fixture(t);
  const expired = assert.rejects(credits("org-demo", Date.now() + 150));
  await setImmediate();
  await tick(300);
  await expired;
  assert.deepEqual(calls, ["open 7", "general 7", "close 7"]);
  assert.deepEqual(reads, []);
});

test("a second navigation during loading isn't ours, even at the same address", async t => {
  const {api,run,calls,reads} = fixture(t);
  api.tabs.update = async (tabId,{url}) => {
    for (let i=0; i<2; i++) api.webNavigation.onBeforeNavigate.send({tabId,frameId:0,url});
  };
  await assert.rejects(run());
  assert.deepEqual(calls,["open 7"]);
  assert.deepEqual(reads,[]);
});

for (const [name,take] of Object.entries({
  move: tabs => tabs.onMoved.send(7),
  detach: tabs => tabs.onDetached.send(7),
  multiselect: tabs => { tabs.onHighlighted.send({tabIds:[7,1]}); tabs.onHighlighted.send({tabIds:[1]}); },
  group: tabs => tabs.onUpdated.send(7,{groupId:2}),
  split: (tabs,pages) => { pages.get(7).splitViewId = 23; },
  replace: (tabs,pages) => { pages.set(42,pages.get(7)); pages.delete(7); tabs.onReplaced.send(42,7); },
  commit: (tabs,pages,commit) => commit(7,pages.get(7).url),
  reload: (tabs,pages) => { pages.get(7).documentId = "user-reloaded"; },
  pin: tabs => tabs.onUpdated.send(7,{pinned:true}),
  pending: (tabs,pages) => { pages.get(7).pendingUrl = pages.get(7).url; },
})) {
  test("handoff after grants read, before close: " + name, async t => {
    const {calls,run,api,pages,owner,commit} = fixture(t);
    const execute = api.scripting.executeScript;
    api.scripting.executeScript = async opts => {
      const result = await execute(opts);
      if (opts.args[0].endsWith("/credit-grants")) {
        api.scripting.executeScript = execute;
        take(api.tabs,pages,commit);
      }
      return result;
    };
    await assert.rejects(run());
    assert.ok(!owner.owns(7));
    await assert.rejects(run());
    assert.deepEqual(calls,["open 7","general 7","credit-grants 7"]);
    const [[id,tab]] = pages;
    tab.url = new URL("/other",tab.url).href;
    delete tab.pendingUrl;
    // A redirect may complete after a handoff; a path change proves nothing.
    await assert.rejects(run());
    assert.deepEqual(calls,["open 7","general 7","credit-grants 7"]);
    pages.delete(id);
    api.tabs.onRemoved.send(id);
    await run();
    assert.equal(calls.at(-1),"close 8");
  });
}

test("activation while checking the final snapshot discards stale data and leaves that page open", async t => {
  const {api,run,calls,reads,pages} = fixture(t);
  const get = api.tabs.get;
  api.tabs.get = async id => {
    const tab = await get(id);
    if (id === 7 && reads.length === 2) api.tabs.onActivated.send({tabId:id});
    return tab;
  };
  assert.deepEqual(await run(4),{org:"org-demo",tables:[[["table 2"]]]});
  assert.deepEqual(calls,["open 7","general 7","credit-grants 7","open 8","general 8","credit-grants 8","close 8"]);
  assert.deepEqual([...pages.keys()],[7]);
});

test("same-document loading and child commits don't prevent cleanup", async t => {
  const {api,run,calls,pages} = fixture(t);
  const execute = api.scripting.executeScript;
  api.scripting.executeScript = opts => {
    api.tabs.onUpdated.send(7,{url:pages.get(7).url,status:"loading"});
    api.webNavigation.onCommitted.send({tabId:7,frameId:1,documentId:"child"});
    return execute(opts);
  };
  await run();
  assert.equal(calls.at(-1),"close 7");
});

test("a script failure closes only the document we navigated to", async t => {
  const {api,run,calls,pages} = fixture(t);
  api.scripting.executeScript = async () => { throw Error("injection failed"); };
  await assert.rejects(run(),/injection failed/);
  assert.equal(calls.at(-1),"close 7");
  api.scripting.executeScript = async () => {
    pages.get(8).documentId = "replacement";
    throw Error("injection failed");
  };
  await assert.rejects(run(),/injection failed/);
  assert.equal(calls.at(-1),"general 8");
});

test("the same URL with a new document cannot authorize billing or cleanup", async t => {
  const {api,run,calls,pages} = fixture(t);
  const execute = api.scripting.executeScript;
  api.scripting.executeScript = async opts => {
    const result = await execute(opts);
    pages.get(7).documentId = "replacement";
    return result;
  };
  await assert.rejects(run());
  await assert.rejects(run());
  assert.deepEqual(calls,["open 7","general 7"]);
});

test("failed removal never retries or opens a duplicate while the tab remains", async t => {
  const {api,run,calls,owner,pages} = fixture(t);
  api.tabs.remove = async id => { calls.push("attempt " + id); throw Error("busy"); };
  assert.equal((await run()).tables[0][0][0],"table 1");
  assert.ok(!owner.owns(7));
  pages.get(7).url += "?view=all#draft";
  await assert.rejects(run());
  pages.set(42, pages.get(7));
  pages.delete(7);
  api.tabs.onReplaced.send(42,7);
  await assert.rejects(run());
  assert.deepEqual(calls,["open 7","general 7","credit-grants 7","attempt 7"]);
  pages.delete(42);
  api.tabs.onRemoved.send(42);
  await run();
  assert.equal(calls.at(-1),"attempt 8");
});

test("a delayed removal event, not a close request, frees the previous tab", async t => {
  const {api,run,calls,pages} = fixture(t);
  api.tabs.remove = async () => {};
  await run();
  await assert.rejects(run());
  assert.deepEqual(calls,["open 7","general 7","credit-grants 7"]);
  pages.delete(7);
  api.tabs.onRemoved.send(7);
  await run();
  assert.equal(calls.at(-1),"credit-grants 8");
});

for (const replaced of [false, true]) test("closed before create resolves; replaced=" + replaced, async t => {
  const {api,run,calls,pages} = fixture(t);
  const create = api.tabs.create;
  api.tabs.create = async options => {
    const tab = await create(options);
    api.tabs.create = create;
    pages.delete(tab.id);
    if (replaced) api.tabs.onReplaced.send(42, tab.id);
    api.tabs.onRemoved.send(replaced ? 42 : tab.id);
    return tab;
  };
  await assert.rejects(run());
  await run();
  assert.deepEqual(calls,["open 7","open 8","general 8","credit-grants 8","close 8"]);
});

test("no normal window means no background task", async t => {
  const {calls,run,api} = fixture(t);
  api.windows.getLastFocused = async () => ({type:"normal",incognito:true,id:1});
  await assert.rejects(run(),/No regular/);
  assert.deepEqual(calls,[]);
});

test("takeover before create resolves leaves the tab blank and continues elsewhere", async t => {
  const {run,api,calls,pages} = fixture(t);
  const create = api.tabs.create;
  api.tabs.create = async options => {
    const tab = await create(options);
    if (tab.id === 7) api.tabs.onActivated.send({tabId:tab.id});
    return tab;
  };
  await run();
  assert.deepEqual(calls,["open 7","open 8","general 8","credit-grants 8","close 8"]);
  assert.equal(pages.get(7).url,"about:blank");
});

for (const [url,close] of [
  ["https://platform.openai.com/login?return=1",true],
  ["https://auth.openai.com/log-in",true],
  ["https://platform.openai.com.example.org/login",false],
  ["https://example.org/",false],
]) {
  test("failed navigation cleanup checks the exact origin: "+url, async t => {
    const {api,credits,tick,commit,calls} = fixture(t);
    api.tabs.update = async id => commit(id,url,["server_redirect"]);
    const failure = assert.rejects(credits("org-demo",Date.now()+300),
      url.startsWith("https://auth.") ? {code:"sign-in"} : Error);
    await setImmediate();
    await tick(300);
    await failure;
    assert.equal(calls.includes("close 7"),close);
  });
}

test("a stalled first navigation with no committed URL only closes for an expected destination", async t => {
  const {api,credits,tick,pages,calls} = fixture(t);
  for (const id of [7,8]) {
    api.tabs.update = async (tabId,{url}) => {
      Object.assign(pages.get(tabId),{url:"",pendingUrl:id === 7 ? url : "https://example.org/"});
    };
    const failure = assert.rejects(credits("org-demo",Date.now()+300),Error);
    await setImmediate();
    await tick(300);
    await failure;
  }
  assert.deepEqual(calls,["open 7","close 7","open 8"]);
});
