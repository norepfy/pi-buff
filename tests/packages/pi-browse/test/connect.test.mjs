import assert from "node:assert/strict";
import test from "node:test";
import { connect } from "../../../../packages/pi-browse/chrome/connect.js";

function event() {
  return { addListener(fn) { this.fire = fn; } };
}

test("MV3 reconnects without reusing the old port's responses or actions", async t => {
  const ports = [];
  const calls = [];
  const waiting = Promise.withResolvers();
  const connected = Promise.withResolvers();
  const reads = [];
  const old = globalThis.chrome;
  t.after(() => { globalThis.chrome = old; });
  globalThis.chrome = {
    runtime: {
      onStartup: event(),
      onInstalled: event(),
      connectNative(name) {
        assert.equal(name, "dev.pi_browse");
        const port = {
          onMessage: event(), onDisconnect: event(), replies: [],
          postMessage(reply) { this.replies.push(reply); },
        };
        ports.push(port);
        if (ports.length === 2) connected.resolve(port);
        return port;
      },
    },
    alarms: {
      onAlarm: event(),
      create(name) { this.name = name; },
    },
  };
  connect(async payload => {
    calls.push(payload);
    if (payload === "old") return waiting.promise;
    if (payload === "fail") throw Error("failure");
    return payload;
  }, {check(org, deadline, signal) {
    const read = Promise.withResolvers();
    reads.push({...read, signal});
    return read.promise;
  }});
  chrome.runtime.onStartup.fire();
  chrome.runtime.onInstalled.fire();
  assert.equal(ports.length, 1);
  const send = (port, id, payload) => port.onMessage.fire({ id, payload, deadline: Date.now() + 5000 });
  const first = ports[0];
  const slow = send(first, 1, "old");
  await send(first, 2, null);
  await send(first, 3, "fail");
  await first.onMessage.fire({ id: 4, payload: "expired", deadline: 0 });
  const payload = {op:"platformCredits",org:"org-demo"};
  const lost = send(first, 5, payload);
  first.onDisconnect.fire();
  assert.ok(reads[0].signal.aborted);
  const second = await connected.promise;
  await send(second, 1, "new");
  const cancelled = send(second, 5, payload);
  const live = send(second, 6, payload);
  reads[0].resolve("stale");
  await lost;
  await first.onMessage.fire({cancel:5});
  await send(second, 7, {cancel:5});
  assert.ok(!reads[1].signal.aborted);
  await second.onMessage.fire({cancel:5});
  assert.ok(reads[1].signal.aborted);
  assert.ok(!reads[2].signal.aborted);
  reads[1].reject(Error("late"));
  reads[2].resolve("current");
  await Promise.all([cancelled, live]);
  await second.onMessage.fire({cancel:6});
  assert.ok(!reads[2].signal.aborted);
  waiting.resolve("too late");
  await slow;
  assert.deepEqual(first.replies, [{ id: 2, value: null }, { id: 3, error: "failure" }]);
  assert.deepEqual(second.replies, [
    { id: 1, value: "new" }, { id: 7, value: {cancel:5} }, { id: 6, value: "current" },
  ]);
  assert.deepEqual(calls, ["old", null, "fail", "new", {cancel:5}]);

  second.onDisconnect.fire();
  chrome.alarms.onAlarm.fire({ name: chrome.alarms.name });
  assert.equal(ports.length, 3);
});

test("private grants dispatch needs only the operation and organization, never a tool session", async t => {
  const old = globalThis.chrome;
  t.after(() => { globalThis.chrome = old; });
  const replies = [];
  const port = {onMessage:event(), onDisconnect:event(), postMessage:reply=>replies.push(reply)};
  globalThis.chrome = {
    runtime:{onStartup:event(), onInstalled:event(), connectNative:()=>port},
    alarms:{onAlarm:event(), create(){}},
  };
  const reads = [];
  connect(async () => { throw Error("not a tool operation"); }, {
    async check(org) {
      reads.push(org);
      if (org === "org-other") throw Object.assign(Error("private"), {code:"organization"});
      return {org, tables:[[["rendered"]]]};
    },
  });
  const payload = {op:"platformCredits",org:"org-example"};
  const send = (id,data) => port.onMessage.fire({id,payload:data,deadline:Date.now()+5000});
  await send(1,payload);
  assert.deepEqual(replies[0],{id:1,value:{org:payload.org,tables:[[["rendered"]]]}});
  for (const key of ["session","tab","url","script"]) {
    await send(2,{...payload,[key]:"extra"});
    assert.ok(replies.at(-1).error);
  }
  assert.deepEqual(reads,[payload.org]);
  await send(3,{...payload,org:"org-other"});
  assert.equal(replies.at(-1).code,"organization");
});

test("reload is local, conditional, idle-only and rejects new work until replacement", async t => {
  const old = globalThis.chrome;
  t.after(() => { globalThis.chrome = old; });
  const port = {
    onMessage:event(), onDisconnect:event(), replies:[],
    postMessage(reply) { this.replies.push(reply); },
  };
  let reloads = 0, calls = 0;
  const wait = Promise.withResolvers();
  const from = "0.2.1-123456789abc";
  const manifest = {};
  globalThis.chrome = {
    runtime: {
      onStartup:event(), onInstalled:event(), connectNative:()=>port,
      getManifest:()=>manifest, reload:()=>reloads++,
    },
    alarms:{onAlarm:event(), create(){}},
  };
  const cleanup = Promise.withResolvers();
  connect(Object.assign(async () => { calls++; return wait.promise; }, {assertReloadable(){}}),
    {check:() => cleanup.promise});
  const reload = {op:"reload",session:"installer",from};
  const send = (id,payload) => port.onMessage.fire({id,payload,deadline:Date.now()+5000});
  await send(0,{op:"status"});
  assert.match(port.replies.at(-1).error,/managed Pi Browse/);
  manifest.version_name = from;
  const pending = send(1,{op:"click"});
  await send(2,reload);
  assert.match(port.replies.at(-1).error,/busy/);
  wait.resolve("done");
  await pending;
  await send(3,{...reload,from:"older"});
  await send(4,{...reload,session:"agent"});
  assert.equal(reloads,0);
  const reading = send(5,{op:"platformCredits",org:"org-demo"});
  await send(6,reload);
  assert.match(port.replies.at(-1).error,/busy/);
  await port.onMessage.fire({cancel:5});
  await send(9,reload);
  assert.match(port.replies.at(-1).error,/busy/);
  assert.equal(reloads,0);
  cleanup.resolve({org:"org-demo",tables:[[["data"]]]});
  await reading;
  assert.ok(!port.replies.some(reply => reply.id === 5));
  await send(8,reload);
  await send(7,{op:"click"});
  assert.equal(reloads,1);
  assert.equal(calls,1);
  assert.match(port.replies.at(-1).error,/in progress/);
});
