import assert from "node:assert/strict";
import https from "node:https";
import { Readable } from "node:stream";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { pageCache, readPage } from "../../../../packages/pi-search/src/page.mjs";

const url = "https://93.184.216.34/article";
const direct = { read: ["http"] };

function serve(t, contentEncoding, bytes) {
  return t.mock.method(https, "get", (_, options, respond) => {
    const res = Readable.from([bytes.subarray(0, 9), bytes.subarray(9)]);
    res.statusCode = 200;
    res.headers = { "content-type": "text/html", "content-encoding": contentEncoding };
    respond(res);
    return res;
  });
}

test("direct HTTP decodes gzip before HTML charset detection and caches the decoded response", async (t) => {
  const raw = Buffer.concat([
    Buffer.from('<html><head><meta charset="gbk"></head><body><main>'),
    Buffer.from("d6d0cec4b2e2cad4", "hex"),
    Buffer.from("</main><footer>Extra evidence</footer></body></html>"),
  ]);
  const get = serve(t, "GZip", gzipSync(raw));
  const remote = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected"); });
  const cache = pageCache();
  const read = (params = {}) => readPage({ url, ...params }, { read: ["http", "jina"] }, null, cache);
  assert.equal(await read(), "[http] " + url + "\n中文测试");
  assert.match(await read({ body: true, match: "Extra evidence" }), /Extra evidence/);
  assert.equal(get.mock.callCount(), 1);
  assert.equal(remote.mock.callCount(), 0);
});

test("gzip does not bypass redaction or storage restrictions", async (t) => {
  const get = serve(t, "gzip", gzipSync("<main>Evidence dummy/token dummy%2Ftoken</main>"));
  const files = { save: t.mock.fn() };
  const result = await readPage({ url: url + "?access_token=dummy%2Ftoken", limit: 22 },
    direct, null, pageCache(), files);
  assert.match(result, /Evidence \[redacted\][^]*offset=/);
  assert.doesNotMatch(result, /access_token|dummy/i);
  assert.equal(files.save.mock.callCount(), 0);
  assert.equal(get.mock.callCount(), 1);
});

test("identity responses still read as ordinary text", async (t) => {
  const get = serve(t, "identity", Buffer.from("<main>Short article</main>"));
  assert.equal(await readPage({ url }, direct), "[http] " + url + "\nShort article");
  assert.equal(get.mock.callCount(), 1);
});

const valid = gzipSync("partial evidence must not escape a truncated response");
for (const [label, coding, bytes, reason] of [
  ["truncated gzip", "gzip", valid.subarray(0, -4), /invalid HTTP gzip response/],
  ["oversized expanded content", "gzip", gzipSync("x".repeat(3000001)), /page exceeds 3 MB/],
  ["oversized wire response", "gzip", Buffer.alloc(3000001), /page exceeds 3 MB/],
  ["unsupported coding", "unsupported-private-marker", Buffer.from("<main>Not evidence</main>"), /unsupported HTTP content encoding/],
]) {
  test(label + " fails safely without caching or exposing response values", async (t) => {
    const get = serve(t, coding, bytes);
    const cache = pageCache();
    const files = { save: t.mock.fn() };
    for (let i = 0; i < 2; i++) {
      await assert.rejects(readPage({ url }, direct, null, cache, files), error => {
        assert.match(error.message, reason);
        assert.doesNotMatch(error.message, /partial evidence|private-marker|Not evidence/);
        return true;
      });
    }
    assert.equal(files.save.mock.callCount(), 0);
    assert.equal(get.mock.callCount(), 2);
  });
}

test("gzip failure follows the existing fallback order without forwarding credentials", async (t) => {
  const get = serve(t, "gzip", Buffer.from("not gzip"));
  const remote = t.mock.method(globalThis, "fetch", async () => new Response("Fallback article"));
  const config = { read: ["http", "jina"] };
  assert.match(await readPage({ url }, config), /^\[jina\][^]*Fallback article/);
  await assert.rejects(readPage({ url: url + "?access_token=redact-me" }, config), error => {
    assert.match(error.message, /invalid HTTP gzip response/);
    assert.doesNotMatch(error.message, /redact-me|access_token/);
    return true;
  });
  assert.equal(get.mock.callCount(), 2);
  assert.equal(remote.mock.callCount(), 1);
});
