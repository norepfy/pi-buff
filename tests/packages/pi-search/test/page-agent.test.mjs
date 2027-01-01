import test from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import https from "node:https";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { readPage } from "../../../../packages/pi-search/src/page.mjs";

test("direct keep-alive agent pins pool keys to validated IP and sends accept-encoding gzip", async (t) => {
  let currentIp = "93.184.216.34";
  const lookup = t.mock.method(dns, "lookup", async () => [{ address: currentIp, family: 4 }]);
  const seen = [];
  const get = t.mock.method(https, "get", (_url, opts, cb) => {
    seen.push({
      ip: opts.checkedAddress,
      poolKey: opts.agent.getName(opts),
      acceptEncoding: opts.headers["accept-encoding"],
    });
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = { "content-type": "text/plain; charset=utf-8" };
    res.destroy = () => {};
    res[Symbol.asyncIterator] = async function* () {
      yield Buffer.from("ok-" + opts.checkedAddress);
    };
    queueMicrotask(() => cb(res));
    return { on() {} };
  });
  syncBuiltinESMExports();
  t.after(() => {
    lookup.mock.restore();
    get.mock.restore();
    syncBuiltinESMExports();
  });

  const cfg = { read: ["http"], maxChars: 2000 };
  const first = await readPage({ url: "https://example.org/a" }, cfg);
  assert.match(first, /ok-93\.184\.216\.34/);
  assert.equal(seen[0].acceptEncoding, "gzip");

  // DNS changes to a different public IP -> pool key MUST change
  currentIp = "93.184.216.35";
  const second = await readPage({ url: "https://example.org/b" }, cfg);
  assert.match(second, /ok-93\.184\.216\.35/);
  assert.notEqual(seen[0].poolKey, seen[1].poolKey);

  // DNS rebinds to loopback -> MUST be blocked before https.get is called
  currentIp = "127.0.0.1";
  await assert.rejects(readPage({ url: "https://example.org/c" }, cfg), /Invalid or non-public/);
  assert.equal(seen.length, 2);
});

test("meta refresh delay=0 follows safe public targets and blocks private/loop redirects", async (t) => {
  const lookup = t.mock.method(dns, "lookup", async (host) => {
    if (host === "private.example") return [{ address: "127.0.0.1", family: 4 }];
    return [{ address: "93.184.216.34", family: 4 }];
  });
  const pages = new Map([
    ["https://example.org/start", '<html><noscript><meta http-equiv="refresh" content="0; url=https://example.org/dest"></noscript></html>'],
    ["https://example.org/dest", "<html><body><main>Final destination</main></body></html>"],
    ["https://example.org/params", '<meta http-equiv="refresh" content="0; url=/dest;v=2"><body>Old</body>'],
    ["https://example.org/dest;v=2", "<main>Version two</main>"],
    ["https://example.org/here", '<meta http-equiv="refresh" content="0; url=#section"><main id="section">Same document</main>'],
    ["https://example.org/priv", '<html><meta http-equiv="refresh" content="0; url=https://private.example/secret"></html>'],
    ["https://example.org/slow", '<html><meta http-equiv="refresh" content="5; url=https://example.org/dest"><body>Stay here</body></html>'],
    ["https://example.org/loop", '<html><meta http-equiv="refresh" content="0; url=https://example.org/loop2"></html>'],
    ["https://example.org/loop2", '<html><meta http-equiv="refresh" content="0; url=https://example.org/loop"></html>'],
  ]);
  const get = t.mock.method(https, "get", (u, _opts, cb) => {
    const body = pages.get(new URL(u).href) ?? "";
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = { "content-type": "text/html; charset=utf-8" };
    res.destroy = () => {};
    res[Symbol.asyncIterator] = async function* () { yield Buffer.from(body); };
    queueMicrotask(() => cb(res));
    return { on() {} };
  });
  syncBuiltinESMExports();
  t.after(() => { lookup.mock.restore(); get.mock.restore(); syncBuiltinESMExports(); });

  const cfg = { read: ["http"], maxChars: 2000 };
  assert.match(await readPage({ url: "https://example.org/start" }, cfg), /Final destination/);
  assert.match(await readPage({ url: "https://example.org/params" }, cfg), /Version two/);
  assert.match(await readPage({ url: "https://example.org/here" }, cfg), /Same document/);
  assert.match(await readPage({ url: "https://example.org/slow" }, cfg), /Stay here/);
  await assert.rejects(readPage({ url: "https://example.org/priv" }, cfg), /Invalid or non-public/);
  await assert.rejects(readPage({ url: "https://example.org/loop" }, cfg), /too many redirects/);
});
