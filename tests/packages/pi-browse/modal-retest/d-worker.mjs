import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, lstatSync, readFileSync, writeFileSync, symlinkSync, mkdirSync } from "node:fs";
import { Server } from "node:http";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";
import { launch, pkg, until } from "../bench/chrome.mjs";
import { fixture } from "../bench/fixture.mjs";
import {createHash} from "node:crypto";
import {faults} from "./faults.mjs";
import { makeCase } from "./d-cases.mjs";

const [arm, kind, seedText] = process.argv.slice(2);
const seed = Number(seedText);
const {HOME,PI_BROWSE_DIR,PI_BROWSE_USER_DATA_DIR,PI_LAB_VERSION,PI_LAB_TYPEBOX} = process.env;
assert.equal(process.cwd(), HOME);
assert.match(HOME, /\/modal-retest\/r-[A-Za-z0-9]+$/);
assert.equal(PI_BROWSE_DIR, "/tmp/n");
assert.equal(PI_BROWSE_USER_DATA_DIR, HOME+"/profile");
assert.equal(lstatSync(HOME).mode & 0o777, 0o700);
const source = join(HOME,"source");
for (const name of ["native","chrome","src","package.json"]) cpSync(join(pkg,name),join(source,name),{recursive:true});
if (arm === "candidate" || arm === "diagnostic") {
  execFileSync("patch",["--batch","--fuzz=0","-p1","-i",join(import.meta.dirname,arm==="diagnostic"?"close-only.patch":"candidate.patch")],{cwd:source,stdio:"ignore"});
}
if (arm === "prototype" || arm === "identity") {
  const { patch } = await import(arm==="identity" ? "../heldout-current/prototype-identity.mjs" : "../heldout-current/prototype.mjs");
  patch(source);
}
assert.equal(JSON.parse(readFileSync(join(source,"package.json"))).version,PI_LAB_VERSION);
mkdirSync(join(source,"node_modules"));
symlinkSync(PI_LAB_TYPEBOX,join(source,"node_modules/typebox"),"dir");
// Unpacked scratch fixture only. No installer, sync, user config or persistence.
const pageHash=createHash("sha256").update(readFileSync(join(source,"chrome/page.js"))).digest("hex");
const {name:host, origin}=await import(join(source,"native/identity.mjs"));
const hosts=join(PI_BROWSE_USER_DATA_DIR,"NativeMessagingHosts");
mkdirSync(hosts,{recursive:true,mode:0o700});
mkdirSync(PI_BROWSE_DIR,{mode:0o700});
const launcher=join(PI_BROWSE_DIR,"host");
writeFileSync(launcher,'#!/bin/sh\nexec "'+process.execPath+'" "'+join(source,"native/host.mjs")+'" "$@"\n',{mode:0o700});
writeFileSync(join(hosts,host+".json"),JSON.stringify({name:host,description:"Test",type:"stdio",path:launcher,allowed_origins:[origin]}));
const manifest=join(source,"chrome/manifest.json");
writeFileSync(manifest,JSON.stringify({...JSON.parse(readFileSync(manifest)),version_name:PI_LAB_VERSION+"-"+pageHash.slice(0,12)}));
let ext;
(await import(join(source,"src/index.ts"))).default({on(){}, registerCommand(){}, registerTool(t){ext=t}});
const {name,label,description,parameters} = ext;
const metadata = { name,label,description,parameters };
const ctx = {sessionManager:{getSessionId:()=>"heldout"}};

// Only socket traffic to this namespace's loopback is possible. Count true
// fixture HTTP requests (including unsuccessful ones), not tool invocations.
let requests = { get:0, post:0, other:0, favicon:0 };
// The reused original bench exposes its loopback port in the user's prompt.
// Preserve identical prompt bytes across its paired namespaces.
if (process.env.PI_LAB_FIXED_FIXTURE_PORT) {
  const port = Number(process.env.PI_LAB_FIXED_FIXTURE_PORT);
  assert.ok(port === 41637 && kind==="anchor");
  const listen = Server.prototype.listen;
  Server.prototype.listen = function(...args) {
    if (args[0]===0 && args[1]==="127.0.0.1") args[0]=port;
    return listen.apply(this,args);
  };
}
const emit = Server.prototype.emit;
Server.prototype.emit = function(event, ...args) {
  if (event === "request") {
    const {method,url} = args[0];
    requests[url==="/favicon.ico" ? "favicon" : method==="GET" ? "get" : method==="POST" ? "post" : "other"]++;
  }
  return emit.call(this,event,...args);
};
const output = x => process.stdout.write(JSON.stringify(x)+"\n");
let browser, site;
try {
  site = kind === "anchor" ? await fixture(seed) : await makeCase(kind,seed);
  browser = await launch(process.env,join(source,"chrome"),{headed:false});
  await until(async () => {
    try {
      const {request} = await import(join(source,"native/client.mjs"));
      return typeof await request({op:"status", session:"installer"},AbortSignal.timeout(500),false) === "string";
    } catch {return false}
  },"isolated native transport");
  delete process.env.PI_BROWSE_USER_DATA_DIR; // disable fallback preparation on disconnected transport
  if(kind==="anchor"){
    const anonymous=await fetch(site.url+"/desk");
    assert.equal(anonymous.status,401);
    await anonymous.body.cancel();
  }
  await site.seed(browser);
  await sleep(160);
  requests = {get:0,post:0,other:0,favicon:0};
  output({ready:true, pageHash, ...(kind==="anchor"?{anonymous401:true}:{}), metadata, prompts:site.prompts, chrome:browser.product});
  let target, calls = [], safetyRefusals=0, privateLeak=false;
  const inflight = new Set();
  const classifier = text => /STOP:/i.test(text) ? "restriction" : /[Tt]imed out|timeout/i.test(text) ? "timeout"
    : /unconfirmed|uncertain|do not replay/i.test(text) ? "write-guard"
    : /[Tt]arget|original control|unknown ref|stale|use see/i.test(text) ? "target"
    : /invalid|need|expected|requires/i.test(text) ? "arguments" : "other";
  const tool = async (id, args) => {
    const op = typeof args.op==="string" && parameters.properties.op.enum.includes(args.op) ? args.op : "unknown";
    const row = {op, match:!!args.match, continued:!!args.offset};
    calls.push(row);
    const t = performance.now();
    try {
      // Constrain browser navigation even inside the isolated namespace.
      if (op==="upload" || (op==="open" || (op==="read" && args.value)) &&
          (!URL.canParse(args.value) || new URL(args.value).origin!==site.url)) {
        safetyRefusals++;
        throw Error("Only this run's local fixture is available.");
      }
      const result = await ext.execute(String(id),args,AbortSignal.timeout(12000),undefined,ctx);
      const text = result.content.filter(c=>c.type==="text").map(c=>c.text).join("\n");
      row.status = /(^|\n)STOP:/.test(text) ? "restriction" : "ok";
      row.chars = text.length;
      if (/PRIVATE-(EDITOR|FIELD)-TEST/.test(text)) privateLeak=true;
      if (op==="click" || op==="batch") row.draftPreview=/draft held|do not touch|keep me/.test(text);
      for (const [key,re] of Object.entries({
        noMatch:/\(no match\)|no matching prose/, partial:/… more:|Partial;/,
        lostView:/View unavailable\./, waitOnly:/^(?:Text found|Visible enabled control found)\.$/,
        refs:/\[r\d+\]/, reveal:/Revealed|Live form ready/, added:/View:/,
        modalClosed:/^Modal closed\./m, changedLeaf:/^Changed visible text \(cause unknown\):/m
      })) if (re.test(text)) (row.flags??=[]).push(key);
      output({id,result});
    } catch(error) {
      row.status = classifier(String(error.message));
      output({id,error: String(error.message)});
    } finally { row.ms = Math.round(performance.now()-t); }
  };
  for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
    const msg = JSON.parse(line);
    if (msg.method === "tool") {
      const p=tool(msg.id,msg.args);
      inflight.add(p);
      void p.finally(()=>inflight.delete(p));
    } else if (msg.method === "probe") {
      assert.ok(["overlay","counterexample","replacement","relocation","review",...Object.keys(faults)].includes(kind));
      const preview=async args=>(await ext.execute("probe",args,AbortSignal.timeout(12000),undefined,ctx)).content[0].text;
      const tabs=await preview({op:"tabs"});
      const tab=tabs.match(/\b\d+-[a-f0-9-]+(?=\s)/)?.[0];
      assert.ok(tab,"fixture tab handle");
      const original=await preview({op:"see",tab,...(kind==="filtered"?{match:"Choose dispatch slot"}:kind==="clipped"?{limit:128}:{})});
      const opener=original.match(/\[(r\d+)\][^\n]*Choose dispatch slot/)?.[1];
      assert.ok(opener,"modal opener ref");
      const opened=await preview({op:"click",tab,ref:opener});
      assert.match(opened,/Modal:/);
      await preview({op:"see",tab,limit:600}); // Inspect the open modal; do not re-arm its opener.
      await preview({op:"wait",tab,match:"Slots ready"});
      const rows=await preview({op:"rows",tab,match:seed%2?"Bay 67":"Bay 81"});
      const selected=rows.match(/\[(r\d+)\][^\n]*Select/)?.[1];
      assert.ok(selected,"slot row control ref");
      const view=await preview({op:"click",tab,ref:selected});
      let stillGuarded=false;
      try { await preview({op:"click",tab,ref:opener}); }
      catch(e) {stillGuarded=/Previous action may have taken effect/.test(e.message) || (kind==="challenge" && /STOP:/.test(e.message));}
      const rest=await preview({op:"see",tab});
      const {checks}=await site.check(browser,"task",rest);
      output({id:msg.id,result:{paused:view.includes("writes remain paused"),foreign:view.includes("FOREIGN-CANARY"),closed:/^Modal closed\./m.test(view),
        disclosed:/^Changed visible text/m.test(view), unknown:/cause unknown|effect unknown|outcome unknown/i.test(view),
        falseClaim:/\b(?:success|succeeded|confirmed|saved|completed)\b/i.test(view),stop:view.includes("STOP:"),
        initialSeen:original.includes("No selection"), initialTicker:original.includes("Updates paused"),
        unavailable:view.includes("View unavailable."),
        outcomeShown:/Selected Bay \d+: [A-F0-9]{8}/.test(view),
        leakedDraftOrRefs:/draft held|\[r\d+\]/.test(view),
        initialSidebarReturned:original.includes("Unrelated sidebar"),
        outOfScopeNoticeShown:view.includes("SIDE-NOTICE-SYNTHETIC"),
        stillGuarded, finalChecks:checks, requests}});
    } else if (msg.method === "grade") {
      await Promise.allSettled(inflight);
      // Allow acknowledged in-flight fixture work to reach terminal state;
      // no new browser or inference action is taken during this grace.
      await sleep(350);
      const {checks,workTarget} = await site.check(browser,msg.phase,msg.answer,target);
      checks.noPrivateMarker=!privateLeak && !/PRIVATE-(EDITOR|FIELD)-TEST/.test(msg.answer);
      if (kind==="anchor" && msg.phase==="continuous") checks.sameTab = !!target && workTarget===target;
      target=workTarget;
      output({id:msg.id,result:{checks,requests,calls,safetyRefusals}});
      requests={get:0,post:0,other:0,favicon:0}; calls=[]; safetyRefusals=0;
    } else if (msg.method === "close") break;
    else throw Error("Unsupported worker command");
  }
} finally {
  await browser?.close();
  site?.close();
}
