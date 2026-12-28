import test from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import { Readable } from "node:stream";
import { pageCache, readPage } from "../../../../packages/pi-search/src/page.mjs";
import { search } from "../../../../packages/pi-search/src/search.mjs";

const url = "https://93.184.216.34/post";
const config = { read: ["http", "jina"] };
const reply = { id: "b", content: "第二条回复", user: { nickname: "林", private: "SECRET" } };
const state = { route: { id: "a" }, data: { comments: [
  { id: "a", text: "第一条回复", author: "李", subComments: [reply] },
] } };
const html = `<html><head><title>Not body</title>
  <script>window.__DATA__=${JSON.stringify(state)};</script></head>
  <body><main><section id="part">Original post</section></main>
  <div>李：第一条回复</div><aside>林：第二条回复</aside>
  <span hidden>SECRET</span><template>SECRET</template><style>SECRET</style></body></html>`;

function origin(t, route) {
  return t.mock.method(https, "get", (url, options, respond) => {
    const { status = 200, body = "", headers = {} } = route(url, options.headers);
    const res = Readable.from([Buffer.from(body)]);
    res.statusCode = status;
    res.headers = { "content-type": "text/html", ...headers };
    respond(res);
    return res;
  });
}

test("one fetch per presentation, not per extraction; ordinary pages keep their scope", async (t) => {
  const get = origin(t, (_, headers) => ({
    body: headers["user-agent"].includes("Mobile") ? html : "<main>Desktop</main>",
  }));
  const remote = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected"); });
  const cache = pageCache();
  const read = params => readPage({ url: url + "#part", ...params }, config, null, cache);
  const [regular, mobile] = await Promise.all([read({}), read({ mobile: true })]);
  assert.match(regular, /Desktop/);
  assert.match(mobile, /mobile.*\nOriginal post/);
  assert.doesNotMatch(mobile, /回复/);
  const broad = await read({ mobile: true, body: true });
  assert.match(broad, /Original post[^]*林：第二条回复/);
  assert.doesNotMatch(broad, /SECRET|Not body|__DATA__/);
  assert.equal(await read({ mobile: true }), mobile);
  assert.equal(await read({}), regular);
  const target = await read({ mobile: true, recordId: "b" });
  assert.match(target, /embedded record[^]*林:\n第二条回复/);
  assert.doesNotMatch(target, /第一条|SECRET|Original post/);
  const filter = await read({ mobile: true, body: true, match: "第二条" });
  assert.match(filter, /第二条/);
  const first = await read({ mobile: true, body: true, limit: 5 });
  assert.match(first, /offset=5/);
  assert.match(await read({ mobile: true, body: true, offset: 5 }), /第二条/);
  assert.equal(get.mock.callCount(), 2);
  assert.equal(remote.mock.callCount(), 0);
});

const alternate = '<link rel="alternate" media="only screen and (max-width: 640px)" ' +
  'href="https://alternate.example.org/view?access_token=DO_NOT_ECHO">';
const mobileHint = /advertises.*screen alternate.*try mobile: true on the same URL/i;

test("a page's screen alternate makes an explicit mobile read discoverable after partial evidence", async (t) => {
  const get = origin(t, (target, headers) => {
    assert.equal(target.href, url);
    const article = headers["user-agent"].includes("Mobile")
      ? "<main><p>Published by Riverside Court</p><p>Case 304: loan 700,000</p></main>"
      : `<main><p>Source: Community Desk</p><p>Case 304: loan 700,000</p></main>
         <script type="application/json">{"related":{"author":"Different Court"}}</script>`;
    return { body: "<html><head>" + alternate + "</head><body>" + article + "</body></html>" };
  });
  const remote = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected"); });
  const cache = pageCache();
  const read = (params = {}) => readPage({ url, ...params }, config, null, cache);
  const regular = await read();
  assert.match(regular, /Source: Community Desk\nCase 304: loan 700,000/);
  for (const text of [regular, await read({ body: true })]) {
    assert.match(text, mobileHint);
    assert.doesNotMatch(text, /Riverside|Different Court|alternate\.example|DO_NOT_ECHO|access_token/);
  }
  assert.equal(await read(), regular);
  assert.equal(get.mock.callCount(), 1);
  const mobile = await read({ mobile: true });
  assert.match(mobile, /Published by Riverside Court\nCase 304: loan 700,000/);
  assert.doesNotMatch(mobile, mobileHint);
  assert.equal(get.mock.callCount(), 2);
  assert.equal(remote.mock.callCount(), 0);
});

test("alternate screen cues stay separate from matched, paged and saved evidence", async (t) => {
  const article = '<body><main><section id="case"><p>Case 304: loan 700,000</p></section>' +
    '<p>Outside the requested section</p></main></body>';
  const get = origin(t, (target) => ({
    body: '<html><head>' + (target.pathname === "/post" ? alternate : "") + '</head>' + article + '</html>',
  }));
  const cache = pageCache();
  const files = { save: t.mock.fn(async () => "/tmp/extraction.txt") };
  const read = (path, params) => readPage({ url: url + path + "#case", ...params }, config, null, cache, files);
  const first = await read("", { limit: 9 });
  assert.match(first, /#case\nCase 304:\n… offset=9/);
  assert.match(first, mobileHint);
  assert.match(first, /Extracted section:/);
  assert.equal(files.save.mock.calls[0].arguments[0], "Case 304: loan 700,000");
  const next = await read("", { offset: 9 });
  const ordinary = await read("/control", { offset: 9 });
  assert.equal(next.split("\n").slice(1).join("\n"), ordinary.split("\n").slice(1).join("\n"));
  assert.doesNotMatch(next, /Outside|offset=|screen alternate/);
  const miss = await read("", { match: "DO_NOT_ECHO" });
  assert.match(miss, /No match in extracted text/);
  assert.match(miss, mobileHint);
  assert.doesNotMatch(miss, /DO_NOT_ECHO|Outside/);
  assert.equal(get.mock.callCount(), 2); // One per original URL, shared across anchors and views.
});

test("ordinary metadata and inert lookalikes do not prompt a mobile read", async () => {
  for (const head of [
    "",
    '<meta name="viewport" content="width=device-width">',
    alternate.replace('rel="alternate"', 'rel="canonical"'),
    alternate.replace('rel="alternate"', 'rel="alternate stylesheet"'),
    alternate.replace('only screen', 'print'),
    alternate.replace('only screen', 'not screen'),
    alternate.replace('max-width: 640px', 'prefers-color-scheme: dark'),
    '<link rel="alternate" hreflang="es" href="/es">',
    alternate.replace('href=', 'type="application/rss+xml" href='),
    alternate.replace(/href="[^"]+"/, 'href=" "'),
    "<!--" + alternate + "-->",
    "<script>const markup = " + JSON.stringify(alternate) + "</script>",
    "<template>" + alternate + "</template>",
  ]) {
    const page = async () => ({ html: "<html><head>" + head + "</head><body><main>42</main></body></html>" });
    assert.equal(await readPage({ url }, config, null, page), "[http] " + url + "\n42", head);
  }
  const page = async () => ({ html: "<html><body>" + alternate + "<main>42</main></body></html>" });
  assert.equal(await readPage({ url }, config, null, page), "[http] " + url + "\n42");
});

test("HTML with omitted or misplaced head and body tags is read locally", async (t) => {
  let body;
  const get = origin(t, () => ({ body }));
  const remote = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected"); });
  for (body of [
    "<!doctype html><title>Notes</title><p>First fact<p>Second fact",
    "<!doctype html><html lang=en><meta charset=utf-8><title>Notes</title><body><p>First fact<p>Second fact",
    "<html><meta name=x><head><title>Notes</title><script>const decoy = 1;</script></head><body><p>First fact</p><p>Second fact</p></body></html>",
    "<html><head><title>Notes</title></head><p>First fact</p><p>Second fact</p></html>",
    "<body><p>First fact</p><p>Second fact</p></body>",
    "<p>First fact</p><p>Second fact</p>",
  ]) for (const mobile of [false, true]) {
    const text = await readPage({ url, mobile }, config, null, pageCache());
    assert.match(text, /First fact\s+Second fact/, body);
    assert.doesNotMatch(text, /decoy|NotesFirst/);
  }
  body = "<html><body><p hidden>Secret</p><template>Unpublished</template><script>render()</script></body></html>";
  await assert.rejects(readPage({ url, mobile: true }, config, null, pageCache()), error => {
    assert.match(error.message, /no readable content/);
    assert.doesNotMatch(error.message, /Secret|Unpublished/);
    return true;
  });
  assert.equal(get.mock.callCount(), 13);
  assert.equal(remote.mock.callCount(), 0);
});

test("links resolve against the final page or its base and reuse the same response", async (t) => {
  const get = origin(t, u => u.pathname === "/post" ? { status: 302, headers: { location: "/docs/index" } } : {
    body: (u.pathname === "/based" ? '<base href="/v2/">' : "") + `<main><a href="guide?a=1&amp;b=2#top">Guide</a>
      <a href="https://other.example/x">Other</a> <a href="javascript:run()">Run</a>
      <a href="mailto:a@b.example">Mail</a> <a href="http://[bad">Broken</a>
      <a href="/file?access_token=PRIVATE">Signed</a></main><footer><a href="/about">About</a></footer>`,
  });
  const cache = pageCache();
  const read = params => readPage({ url, ...params }, config, null, cache);
  assert.doesNotMatch(await read(), /guide\?a|other\.example/);
  const text = await read({ links: true });
  assert.ok(text.includes("Guide <https://93.184.216.34/docs/guide?a=1&b=2#top>"), text);
  assert.ok(text.includes("Other <https://other.example/x>") && text.includes("About <https://93.184.216.34/about>"));
  assert.match(text, /Run[^<]*Mail[^<]*Broken[^<]*Signed/);
  assert.doesNotMatch(text, /PRIVATE|javascript:|mailto:/);
  assert.doesNotMatch(await read({ body: true }), /other\.example/);
  assert.equal(get.mock.callCount(), 2); // Redirect and page, shared across views.
  assert.match(await read({ url: "https://93.184.216.34/based", links: true }), /Guide <https:\/\/93\.184\.216\.34\/v2\/guide/);
  await assert.rejects(read({ links: true, reader: "jina" }), /direct HTTP/);
  await assert.rejects(read({ links: true, recordId: "b" }), /not both/);
});

test("a redirect loop is reported as one and stops", async (t) => {
  const get = origin(t, () => ({ status: 302, headers: { location: "/again" } }));
  await assert.rejects(readPage({ url }, { read: ["http"] }, null, pageCache()), /too many redirects/);
  assert.equal(get.mock.callCount(), 5);
});

test("the registered tool can recover a reply with a share URL without disclosing the token", async (t) => {
  const { default: register } = await import("../../../../packages/pi-search/index.ts");
  let tool;
  const events = {};
  register({
    on(name, fn) { events[name] = fn; },
    registerTool(definition) { if (definition.name === "read_page") tool = definition; },
    registerCommand() {},
  });
  t.after(() => events.session_shutdown());
  for (const option of ["mobile", "body", "recordId"]) assert.ok(tool.parameters.properties[option]);
  const target = url + "?xsec_token=p%2bQ%3d&reply=b";
  const get = origin(t, (u, headers) => {
    assert.equal(u.href, target);
    return { body: headers["user-agent"].includes("Mobile")
      ? html.replace("Original post", "Original post p%2bQ%3d p+Q=")
      : "<html><body><button>Sign in</button></body></html>" };
  });
  const call = async params => (await tool.execute("", { url: target, ...params })).content[0].text;
  assert.match(await call({}), /Sign in/);
  const broad = await call({ mobile: true, body: true });
  assert.match(broad, /Original post[^]*第二条回复/);
  assert.doesNotMatch(broad, /xsec_token|p%2bQ|p\+Q|SECRET/);
  const exact = await call({ mobile: true, recordId: "b" });
  assert.match(exact, /林:\n第二条回复/);
  assert.doesNotMatch(exact, /第一条|SECRET|xsec_token/);
  assert.equal(get.mock.callCount(), 3);
});

test("a record needs one exact ID, text and attribution, not a route or a neighboring reply", async () => {
  const read = (script, recordId = "b", visible = "林：第二条回复 李：第一条回复") =>
    readPage({ url, recordId }, config, null, async () => ({ html: script + "<main>" + visible + "</main>" }));
  const json = data => '<script type="application/json">' + JSON.stringify(data) + "</script>";
  const forum = { id: 77, author: { name: "Kai" }, articleBody: "A public post", token: "SECRET" };
  assert.match(await read(json([forum]), "77", "Kai A public post"), /Kai:\nA public post$/);
  const assignment = '<script>const posts = {"missing":undefined,"list":[' + JSON.stringify(reply) + ']};</script>';
  assert.match(await read(assignment), /第二条回复/);
  for (const script of [
    json({ route: { id: "b" }, targetComment: "b", comments: [{ ...reply, id: "B" }] }),
    json({ id: "b", user: reply.user, child: { content: reply.content } }),
    json([reply, { id: "b", author: "李", text: "第一条回复" }]),
    json({ ...reply, content: "SECRET" }),
    json({ ...reply, user: { nickname: "SECRET" } }),
    "<template>" + json(reply) + "</template>",
    json(reply).replace("<script ", "<script hidden "),
    "<script>window.data=" + JSON.stringify(reply) + ";globalThis.ran = true</script>",
    "<script>const data={id:'b',text:run()};</script>",
  ]) {
    await assert.rejects(read(script), /no unique attributed record/);
  }
  assert.equal(globalThis.ran, undefined);
});

test("local options never invoke hosted readers or bypass denial, even on empty content", async (t) => {
  const remote = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected"); });
  const get = origin(t, () => ({ status: 403 }));
  for (const option of [{ body: true }, { mobile: true }, { recordId: "b" }]) {
    await assert.rejects(readPage({ url, ...option }, { read: ["jina"] }), /not enabled/);
    await assert.rejects(readPage({ url, ...option, reader: "jina" }, config), /direct HTTP/);
    await assert.rejects(readPage({ url, ...option }, config, null, async () => ({ html: "<body></body>" })), /Read failed/);
    await assert.rejects(readPage({ url, ...option }, config), /Access denied/);
  }
  assert.equal(get.mock.callCount(), 3);
  assert.equal(remote.mock.callCount(), 0);
});

test("keep the exact query at the origin but withhold credentials from results, files, search and readers", async (t) => {
  const target = url + "?page=1&xsec_token=secret%2Fvalue&shareRedId=otherSECRET";
  const settings = { ...config, publicUrls: [target], search: ["keenable"] };
  const get = origin(t, u => {
    assert.equal(u.href, target);
    return { body: "<main>Real text secret/value secret%2Fvalue otherSECRET</main>" };
  });
  const remote = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected"); });
  const files = { save: t.mock.fn() };
  const cache = pageCache();
  for (const params of [{}, { mobile: true, body: true }, { match: ["Real", "secret/value"] }, { limit: 5 }]) {
    const result = await readPage({ url: target, ...params }, settings, null, cache, files);
    assert.match(result, /Real/);
    assert.doesNotMatch(result, /secret|xsec_token|shareRedId/i);
  }
  assert.equal(get.mock.callCount(), 4);
  assert.equal(files.save.mock.callCount(), 0);
  await assert.rejects(readPage({ url: target, reader: "jina" }, settings), /No applicable/);
  const run = t.mock.fn();
  await assert.rejects(search({ query: ["unrelated", "see " + target] }, settings, null, null, run), /credential/);
  assert.equal(run.mock.callCount(), 0);
  assert.equal(remote.mock.callCount(), 0);
});

test("a credential introduced by a redirect stays local on failure and is masked on success", async (t) => {
  const remote = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected"); });
  let fail = true;
  const get = origin(t, (u, headers) => {
    if (u.href === url) return { status: 302, headers: { location: "/item?access_token=privateToken" } };
    if (fail) return { status: 500 };
    assert.match(headers["user-agent"], /Mobile/);
    return { body: "<main>Article privateToken</main>" };
  });
  const cache = pageCache();
  await assert.rejects(readPage({ url }, config, null, cache), /HTTP 500/);
  fail = false;
  const result = await readPage({ url, mobile: true }, config, null, cache);
  assert.match(result, /Article/);
  assert.doesNotMatch(result, /privateToken/);
  assert.equal(get.mock.callCount(), 4);
  assert.equal(remote.mock.callCount(), 0);
});
