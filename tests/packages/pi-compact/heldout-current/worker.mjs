// Adapted from ../replay.mjs: shared Pi preparation, paired hooks, archive
// lookup, round-trip persistence. Never import or contact the inference host.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, statSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { SessionManager, estimateTokens, convertToLlm, DEFAULT_COMPACTION_SETTINGS } from "@earendil-works/pi-coding-agent";
const [arm, op] = process.argv.slice(2);
const source = JSON.parse(readFileSync("/input.json","utf8"));
const request = op==="lookup" ? JSON.parse(readFileSync(0,"utf8")) : null;
const state="/state";
globalThis.fetch=()=>{throw Error("Offline worker");};
const pathOf = {
  compact: "/bench/pi-buff-compact/extensions/index.ts",
  demand: "/bench/pi-demand-compact/src/index.ts",
};
const keepRecentTokens=source.keepRecentTokens??512;
assert.ok([512,4096].includes(keepRecentTokens));
const noop=()=>{};
const tokens = ms=>ms.reduce((t,m)=>t+estimateTokens(m),0);
const notices=[];
function mock(sm) {
  const handlers=new Map(), specs=new Map();
  const pi={on(e,fn){if(!handlers.has(e))handlers.set(e,[]);handlers.get(e).push(fn);return noop;},
    registerTool(t){specs.set(t.name,t);},getSettings(){return {compaction:{enabled:true}};},
    registerCommand:noop,registerMessageRenderer:noop,appendUsage:noop};
  const signal=new AbortController().signal;
  const ctx={cwd:state,sessionManager:sm,signal,hasUI:false,mode:"print",
    model:{id:"gpt-6.2-sol",provider:"openai-codex",contextWindow:500000,maxTokens:900},
    ui:{notify(_msg,level){notices.push(level??"notice");},setWorkingMessage:noop},
    getContextUsage:()=>({tokens:tokens(sm.buildSessionProjection().messages),contextWindow:500000}),
    modelRegistry:{streamSimple(){throw Error("Model access forbidden in worker");}},
  };
  async function emit(e,props={}) {
    let out;
    for(const fn of handlers.get(e)??[])out=(await fn({type:e,...props},ctx))??out;
    return out;
  }
  return {pi,specs,ctx,signal,emit};
}
const usage0={input:0,cacheRead:0,cacheWrite:0,output:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}};
const words=["field","sample","value","row","masked","item","column","redacted","record","unused","entry","data"];
function padding(i,n) {
  // Length-based, generated irrelevant text only; no source vocabulary.
  let s="", x=i+1;
  while(s.length<n) {
    x=(Math.imul(x,1664525)+1013904223)>>>0;
    s+=words[x%words.length]+" ";
  }
  return ("[Unrelated content masked] "+s.slice(0,n)).trimEnd();
}
function message(row) {
  const {role,i,text,call,error,calls}=row;
  const timestamp=new Date(1700000000000+i*1000).toISOString();
  const content=[{type:"text",text:text??padding(i,row.padding)}];
  if(role==="assistant"){
    for(const c of calls)content.push({type:"toolCall",id:c.id,name:"historical_operation",arguments:{task:c.task}});
    return {role,content,timestamp:Date.parse(timestamp),usage:usage0,stopReason:calls.length?"toolUse":"stop",
      provider:"openai-codex",api:"openai-codex-responses",model:"gpt-6.2-sol"};
  }
  if(role==="toolResult")return {role,content,timestamp:Date.parse(timestamp),toolName:"historical_operation",toolCallId:call,isError:error};
  return {role,content,timestamp:Date.parse(timestamp)};
}
function archiveTool(sm, req) {
  const leaf=sm.getBranch().findLast(e=>e.type==="compaction");
  const file=leaf?.details?.archivePath;
  assert.ok(file?.startsWith("/state/pi-demand-compact/")&&file.endsWith("/archive.md"));
  const lines=readFileSync(file,"utf8").split("\n");
  assert.equal(req.path,file,"Not the archive identified by the checkpoint");
  if(req.name==="read") {
    assert.ok(Number.isSafeInteger(req.line)&&req.line>=1&&req.line<=lines.length);
    const count=Math.min(35,Math.max(1,Number.isSafeInteger(req.count)?req.count:20));
    return lines.slice(req.line-1,req.line-1+count).map((s,i)=>(req.line+i)+": "+s.slice(0,450)).join("\n").slice(0,4000);
  }
  assert.equal(req.name,"grep");
  assert.ok(typeof req.query==="string"&&req.query.trim()&&req.query.length<=256);
  const term=req.query.trim().toLowerCase();
  // Literal-only grep and contextual lines, excluding the sandbox directory.
  return lines.flatMap((s,i)=>s.toLowerCase().includes(term)?
    [lines.slice(Math.max(0,i-2),i+2).map((v,k)=>(Math.max(0,i-2)+k+1)+": "+v.slice(0,450)).join("\n")]:[])
    .slice(0,8).join("\n--\n").slice(0,4000)||"No matching archive lines.";
}
async function run() {
  assert.ok(arm in pathOf);
  if(op==="probe"){
    assert.equal(existsSync("/home"),false);
    assert.equal(existsSync("/tmp"),false);
    assert.equal(existsSync("/run"),false);
    assert.equal(process.env.PI_CODING_AGENT_DIR,"/state");
    const sock=await import("node:net");
    await new Promise((ok,bad)=>{
      const s=sock.createConnection({host:"1.1.1.1",port:443,timeout:250});
      s.once("connect",()=>{s.destroy();bad(Error("Unexpected external connection"));});
      s.once("error",ok);s.once("timeout",()=>{s.destroy();ok();});
    });
    return {pass:true};
  }
  const location=join(state,"session-location");
  const sm=op==="cut"?SessionManager.create(state,state):SessionManager.open(readFileSync(location,"utf8"),state,state);
  const {pi,emit,ctx,signal,specs}=mock(sm);
  await (await import(pathOf[arm])).default(pi);
  await emit("session_start",{reason:op==="cut"?"startup":"resume"});
  if(op==="cut"){
    assert.ok(!existsSync(location),"Run directory is not empty");
    const {prepareCompaction}=await import(new URL("core/compaction/compaction.js",import.meta.resolve("@earendil-works/pi-coding-agent")));
    const ord=new Map();
    for(const r of source.rows)ord.set(sm.appendMessage(message(r)),r.i);
    const branch=sm.getBranch();
    const prep=prepareCompaction(branch,{...DEFAULT_COMPACTION_SETTINGS,keepRecentTokens});
    assert.ok(prep,"Pi could not prepare the requested cut");
    const before=tokens(sm.buildSessionProjection().messages);
    const start=performance.now();
    const cut=(await emit("session_before_compact",{preparation:prep,branchEntries:branch,signal,reason:"manual",willRetry:false}))?.compaction;
    const cutMs=performance.now()-start;
    assert.ok(cut,"Compaction was cancelled or unavailable");
    assert.equal(cut.firstKeptEntryId,prep.firstKeptEntryId);
    assert.equal(cut.usage,undefined);
    sm.appendCompaction(cut.summary,cut.firstKeptEntryId,prep.tokensBefore,cut.details,true);
    await emit("session_compact",{compactionEntry:sm.getLeafEntry(),fromExtension:true});
    const storage=sm.getSessionFile();
    writeFileSync(location,storage,{flag:"wx"});
    const archive=cut.details?.archivePath;
    return {before,after:tokens(sm.buildSessionProjection().messages),firstKept:ord.get(cut.firstKeptEntryId),
      split:prep.isSplitTurn,keepRecentTokens,cutMs,sessionBytes:statSync(storage).size,archiveBytes:archive?statSync(archive).size:0,
      summaryChars:cut.summary.length,notices};
  }
  if(op==="open"){
    const {question}=source;
    const start=performance.now();
    sm.appendMessage({role:"user",content:question,timestamp:1700990000000});
    const projection=sm.buildSessionProjection();
    const event = await emit("context",{messages:projection.messages});
    const canonical=event?.messages??projection.messages;
    const live=convertToLlm(canonical);
    assert.equal(live.at(-1)?.role,"user");
    // Use the post-question topic for dispatch, but send the question only once.
    const spec=specs.get("session_recall");
    return {history:live.slice(0,-1),estimatedWithQuestion:tokens(canonical),projectionMs:performance.now()-start,
      tools:spec?[{name:spec.name,description:spec.description,parameters:spec.parameters}]:[],
      archivePath:sm.getBranch().findLast(e=>e.type==="compaction")?.details?.archivePath};
  }
  if(op==="inspect"){
    const branch=sm.getBranch(), cut=branch.findLast(e=>e.type==="compaction");
    const archive=cut.details?.archivePath;
    const raw=archive?readFileSync(archive,"utf8"):null;
    const canonical=sm.buildSessionProjection().messages;
    const event=await emit("context",{messages:canonical});
    const messages=event?.messages??canonical;
    const checkpoint=messages.filter(m=>m.role==="compactionSummary").map(m=>m.summary).join("\n");
    const retained=JSON.stringify(messages.filter(m=>m.role!=="compactionSummary"));
    const entries=branch.filter(e=>e.type==="message");
    const ids=source.rows.filter(r=>/^[UR]\d{3} /.test(r.text??"")).map(r=>[r.i,r.text.slice(0,4)]);
    const firstIndex=branch.findIndex(e=>e.id===cut.firstKeptEntryId);
    const facts=[];
    for(const [i,id] of ids){
      const entry=entries.find(e=>(typeof e.message.content==="string"?e.message.content:e.message.content[0]?.text)?.startsWith(id+" "));
      const archived=Boolean(entry&&branch.indexOf(entry)<firstIndex);
      const restored=archived&&arm==="compact"?await specs.get("session_recall").execute(
        "audit", {query:id}, signal, noop, ctx):undefined;
      facts.push({i,id,archived,checkpoint:checkpoint.includes(id),tail:retained.includes(id),
        stored:arm==="demand"?(archived?raw.includes(id):!!entry):(archived?Boolean(restored?.content.some(b=>b.text?.includes(id))):!!entry)});
    }
    return {facts};
  }
  assert.equal(op,"lookup");
  try {
    if(arm==="compact") {
      assert.equal(request.name,"session_recall");
      const hit=await specs.get(request.name).execute("replay-lookup",request.args,signal,noop,ctx);
      return {text:hit.content.filter(b=>b.type==="text").map(b=>b.text).join("\n").slice(0,4000),error:!!hit.isError};
    }
    return {text:archiveTool(sm,{...request.args,name:request.name}),error:false};
  } catch {
    return {text:"Archive lookup rejected or unavailable.",error:true};
  }
}
const start=performance.now();
try{
  const result=await run();
  console.log(JSON.stringify({...result,workerMs:performance.now()-start}));
}catch(e){
  // Synthetic-only worker diagnostics; never print a raw message or argument.
  console.log(JSON.stringify({failure:e.code??"WorkerFailure",kind:e.name,workerMs:performance.now()-start}));
  process.exitCode=1;
}
