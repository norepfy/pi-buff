// Run only inside a disposable worker, with an empty environment and Node permissions.
import { readFileSync } from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { createInterface } from "node:readline";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import dns from "node:dns/promises";
import https from "node:https";
import http from "node:http";
import { Value } from "typebox/value";
import { tasks, pages } from "./tasks.mjs";

const task = tasks.find(t => t.id === process.argv[2]);
const known = {
  "sqlite-search": ["www.sqlite.org", "sqlite.org"],
  postgres: ["www.postgresql.org"],
  languages: ["openjdk.org", "www.openjdk.org", "peps.python.org", "docs.oracle.com", "openjdk.java.net"],
};
const allowed = new Set(task.urls?.map(u => new URL(u).hostname) ?? known[task.id] ?? []);
const fixture = task.mode === "fixture";
// This is the same public article's observed canonical mobile redirect, not a new source.
if (task.id === "nar" && process.argv[3] !== "--legacy-redirect-guard") allowed.add("m.thepaper.cn");
let requests = [], replay = [];
const realGet = https.get.bind(https);
const realFetch = globalThis.fetch;
const realLookup = dns.lookup;
const endpoint = "https://api.keenable.ai/v1/search/public";
function checkUrl(url) {
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.search ||
      !allowed.has(url.hostname)) throw Error("Outside anonymous benchmark allowlist.");
}
dns.lookup = async (host, options) => {
  if (!allowed.has(host)) throw Error("Outside anonymous benchmark allowlist.");
  if (fixture) return [{address:"8.8.8.8", family:4}]; // Placeholder; replay opens no socket.
  return realLookup(host, options);
};
syncBuiltinESMExports();
https.get = (input, options, callback) => {
  const url = new URL(input);
  checkUrl(url);
  if (!fixture) {
    requests.push("read:" + url.hostname);
    return realGet(input, options, callback);
  }
  const page = pages[url.href];
  if (!page) throw Error("No such benchmark fixture.");
  replay.push(options.headers["user-agent"].includes("iPhone") ? "mobile" : "desktop");
  const res = Readable.from([Buffer.from(page)]);
  res.statusCode = 200;
  res.headers = {"content-type":"text/html; charset=utf-8", "cache-control":"public, max-age=60"};
  queueMicrotask(() => callback(res));
  return new EventEmitter();
};
http.get = () => { throw Error("Plain HTTP disabled in benchmark."); };
globalThis.fetch = async (input, options) => {
  if (fixture || !task.search || String(input) !== endpoint ||
      new Headers(options?.headers).has("authorization") ||
      new Headers(options?.headers).has("cookie") ||
      new Headers(options?.headers).has("x-api-key"))
    throw Error("Provider outside anonymous benchmark allowlist.");
  requests.push("search:keenable");
  return realFetch(input, options);
};

// Use the actual extension's definitions, execution and session lifecycle. No host UI or credentials.
const data = source => "data:text/javascript," + encodeURIComponent(source);
registerHooks({ resolve(specifier, context, next) {
  if (specifier === "@earendil-works/pi-coding-agent")
    return { shortCircuit:true, url:data(`export const DEFAULT_MAX_BYTES=50*1024, DEFAULT_MAX_LINES=2000;
      export const getAgentDir=()=>process.cwd(); export const readStoredCredential=()=>{throw Error("Credentials disabled");};`) };
  if (specifier === "@earendil-works/pi-tui")
    return { shortCircuit:true, url:data("export const Input=undefined, matchesKey=undefined, Key=undefined, truncateToWidth=undefined;") };
  return next(specifier, context);
}});
const tools = new Map(), events = new Map();
const send = obj => process.stdout.write(JSON.stringify(obj) + "\n");
const { default: register } = await import("./product/index.ts");
register({ registerTool: t => tools.set(t.name,t), registerCommand:()=>{}, on:(id,f)=>events.set(id,f) });
await events.get("session_start")?.();
send({ tools: [...tools.values()].filter(t => task.search || t.name !== "search")
    .map(({ name, description, parameters }) => ({ name,description,parameters })) });
const rl = createInterface({ input:process.stdin, crlfDelay:Infinity });
for await (const line of rl) {
  const {name, args} = JSON.parse(line);
  const tool = tools.get(name);
  requests = []; replay = [];
  let text, error = false;
  try {
    if (!tool || (name === "search" && !task.search) || !Value.Check(tool.parameters,args))
      throw Error("Invalid benchmark tool/arguments.");
    if (name === "read_page") {
      const url = new URL(args.url);
      checkUrl(url);
      if (task.urls && !task.urls.includes(url.href.split("#")[0])) throw Error("Only the specified source is enabled.");
      if (args.reader && args.reader !== "http") throw Error("Only the local HTTP reader is enabled.");
    }
    const result = await tool.execute("bench",args,AbortSignal.timeout(15000),undefined,{});
    text = result.content.map(c => c.text).join("\n");
  } catch (e) {
    text = String(e.message).slice(0,500);
    error = true;
  }
  send({ text, error, requests, replay });
}
await events.get("session_shutdown")?.();
