import test from "node:test";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import assert from "node:assert/strict";
import { pageCache, readPage } from "../../../../packages/pi-search/src/page.mjs";

const url = "https://93.184.216.34/";
const config = { read: ["http", "jina", "keenable"], maxChars: 6000 };
const shell = async () => ({ html: '<html><body><nav><a href="/">Title</a></nav><script>render()</script></body></html>' });

test("an empty JS shell falls through in order; a short static page does not", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (endpoint) => {
    calls.push(endpoint);
    if (endpoint.startsWith("https://r.jina.ai/")) return new Response("", { status: 429 });
    return Response.json({ results: [{ content: "Rendered page" }] });
  });
  const direct = await readPage({ url }, config, null, async () => ({
    html: "<html><body><main>42</main></body></html>",
  }));
  assert.match(direct, /42/);
  assert.equal(calls.length, 0);
  assert.match(await readPage({ url }, config, null, shell), /Rendered page/);
  assert.deepEqual(calls, ["https://r.jina.ai/" + url, "https://api.keenable.ai/v1/fetch/public"]);
  await assert.rejects(readPage({ url }, { ...config, read: ["http"] }, null, shell), /no readable content/);
  assert.equal(calls.length, 2);
});

test("link text is readable locally regardless of length, scripts, and main markup", async (t) => {
  const remote = t.mock.method(globalThis, "fetch", async () => new Response("Unrelated remote copy"));
  for (const n of [1, 199, 200, 201, 2048]) {
    const label = "x".repeat(n);
    for (const tag of ["main", "section"]) {
      const html = `<html><body><${tag}><a href="/index">${label}</a></${tag}><script src="/app"></script></body></html>`;
      const read = pageCache(async () => ({ html }));
      for (let i = 0; i < 2; i++) {
        const text = await readPage({ url }, config, null, read);
        assert.ok(text.startsWith("[http]") && text.includes(label), text.slice(0, 80));
      }
    }
  }
  assert.equal(remote.mock.callCount(), 0);
});

test("GitHub, query strings and disabled readers cannot reach hosted extractors", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected");
  });
  for (const target of ["https://github.com/a/b", "https://raw.githubusercontent.com/a/b", url + "?token=x"]) {
    await assert.rejects(
      readPage({ url: target }, { ...config, read: ["exa-mcp", "keenable", "jina"] }),
      /No applicable/,
    );
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("public exceptions apply to the exact URL, never a host, another query, or a disabled reader", async (t) => {
  const lookup = t.mock.method(dns, "lookup", async () => [{address:"93.184.216.34", family:4}]);
  syncBuiltinESMExports();
  t.after(() => { lookup.mock.restore(); syncBuiltinESMExports(); });
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("Public article"));
  const publicUrls = [url + "?page=2", "https://github.com/a/b"];
  const settings = { read: ["jina"], publicUrls };
  for (const target of publicUrls) {
    assert.match(await readPage({url:target + "#intro"}, settings), /Public article/);
    await assert.rejects(readPage({url:target, reader:"keenable"}, settings), /not enabled/);
    await assert.rejects(readPage({url:target}, {...settings, read:[]}), /No applicable/);
  }
  for (const target of [url + "?page=2&token=private", "https://github.com/a/private"]) {
    await assert.rejects(readPage({url:target, reader:"jina", publicUrls:[target]}, settings), /No applicable/);
  }
  assert.deepEqual(fetch.mock.calls.map(c => c.arguments[0]), publicUrls.map(u => "https://r.jina.ai/" + u));
});

test("response wording does not decide whether to show, reuse, or forward a page", async (t) => {
  const remote = t.mock.method(globalThis, "fetch", async () => new Response("Unrelated fallback"));
  for (const prose of ["Just a moment...", "Just a moment: a guide to clock synchronization.", "Loading…",
    "Please enable JavaScript to preview this example.", "请稍候…", "42"]) {
    for (const page of [prose, {
      html: `<html><head><title>${prose}</title></head><body><main>${prose}</main><script src="/app"></script></body></html>`,
    }]) {
      const request = t.mock.fn(async () => page);
      const cache = pageCache(request);
      for (let i = 0; i < 2; ++i) {
        const body = await readPage({ url }, config, null, cache);
        assert.ok(body.startsWith("[http]") && body.includes(prose), body);
      }
      assert.equal(request.mock.callCount(), 1, prose);
    }
  }
  assert.equal(remote.mock.callCount(), 0);
});

test("a cached waiting page does not prevent an explicit switch to an enabled reader", async (t) => {
  const remote = t.mock.method(globalThis, "fetch", async () => new Response("Article from chosen reader"));
  const cache = pageCache(async () => "Just a moment...");
  assert.match(await readPage({ url }, config, null, cache), /Just a moment/);
  assert.equal(remote.mock.callCount(), 0);
  assert.match(await readPage({ url, reader: "jina" }, config, null, cache), /Article from chosen reader/);
  assert.deepEqual(remote.mock.calls.map(c => c.arguments[0]), ["https://r.jina.ai/" + url]);
});

test("an empty response falls through, but the next reader's nonempty text is evidence", async (t) => {
  const remote = t.mock.method(globalThis, "fetch", async () => new Response("Just a moment..."));
  const empty = async () => "  \n";
  assert.match(await readPage({ url }, config, null, empty), /^\[jina\].*\nJust a moment\.\.\./);
  assert.equal(remote.mock.callCount(), 1);
  await assert.rejects(readPage({ url }, { read: ["http"] }, null, empty), /no readable content/);
});

test("Exa fetch uses anonymous MCP, not Exa API credentials", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ result: { content: [{ text: "Parsed body" }] } }),
  );
  const text = await readPage({ url }, { ...config, read: ["exa-mcp"], apiKeys: { exa: "SECRET" } });
  assert.match(text, /Parsed body/);
  const [endpoint, options] = fetch.mock.calls[0].arguments;
  assert.equal(endpoint, "https://mcp.exa.ai/mcp");
  assert.equal(JSON.parse(options.body).params.name, "web_fetch_exa");
  assert.doesNotMatch(JSON.stringify(options), /SECRET/);
});

test("deposit links and fragment credentials are direct-only even on fallback, opt-in and cache hits", async t => {
  const lookup = t.mock.method(dns, "lookup", async () => [{ address:"93.184.216.34", family:4 }]);
  syncBuiltinESMExports();
  t.after(() => { lookup.mock.restore(); syncBuiltinESMExports(); });
  const remote = t.mock.method(globalThis, "fetch", async () => new Response("Wrong destination"));
  const files = { save: t.mock.fn() };
  const secret = "Ab9".repeat(8);
  const invite = "https://test.trycloudflare.com/" + secret;
  for (const link of [invite, invite + "/message", url + "#access_token=" + secret, url + "?pwd=" + secret]) {
    const origin = link.split("#")[0];
    const options = { ...config, publicUrls: [origin] };
    const load = t.mock.fn(async u => { assert.equal(u.href, origin); return "Article " + secret; });
    const cache = pageCache(load);
    if (link.includes("#")) await cache(new URL(origin)); // an existing fragmentless hit must not be reused
    const before = load.mock.callCount();
    for (const params of [{}, { limit: 3 }, { match: ["Article", secret] }]) {
      const result = await readPage({ url: link, ...params }, options, null, cache, files);
      assert.doesNotMatch(result, new RegExp(secret));
    }
    assert.equal(load.mock.callCount(), before + 3);
    await assert.rejects(readPage({url:link}, options, null, pageCache(async () => { throw Error(); })));
    await assert.rejects(readPage({url:link,reader:"jina"}, options), /No applicable/);
  }
  const text = await readPage({url,links:true}, config, null, async () => ({
    html: '<body><a href="' + invite + '">Inbox</a> ' + invite + '</body>', url,
  }));
  assert.match(text, /Inbox/);
  assert.ok(!text.includes(secret));
  assert.equal(files.save.mock.callCount(), 0);
  assert.equal(remote.mock.callCount(), 0);
});
