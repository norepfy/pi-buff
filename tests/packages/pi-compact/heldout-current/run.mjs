// Trusted orchestration. SDK inference only; extensions never share this process.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { system, questions, recovery, finish, validActions, validStates } from "./protocol.mjs";
import { score, totals } from "./score.mjs";

const [mode,runName,keepArg="512",source]=process.argv.slice(2);
const workspace=source==="--workspace-only";
if(source&&!workspace)throw Error("Expected --workspace-only or no extra switch");
if(!["--offline","--live","--autonomous"].includes(mode)||!/^[a-zA-Z0-9_-]{1,40}$/.test(runName??"")||!["512","4096"].includes(keepArg)||process.argv.length>6)
 throw Error("Use --offline, --live, or --autonomous, a new run name, and optional 512 or 4096.");
const keepRecentTokens=Number(keepArg);
const here=dirname(fileURLToPath(import.meta.url));
process.umask(0o077);
const log=join(here,runName+".jsonl");
function record(row){appendFileSync(log,JSON.stringify(row)+"\n",{mode:0o600});}
const root=join(here,".run");
const sample=JSON.parse(readFileSync(join(here,"samples.json"),"utf8"));
writeFileSync(log,"",{flag:"wx",mode:0o600});
const inputRoot=join(root,"input",runName);
mkdirSync(inputRoot,{recursive:true});
for(const f of sample)writeFileSync(join(inputRoot,f.id+".json"),JSON.stringify({rows:f.rows,question:questions[f.id],keepRecentTokens}),{flag:"wx"});
const which=[["A","compact"],["A","demand"],["B","demand"],["B","compact"],["C","compact"],["C","demand"],["D","demand"],["D","compact"]];
const startup=performance.now();
const limits={maxCalls:32,maxTotalTokens:90000,maxOutputPerCall:900,secondsPerCall:80,maxLookupsPerArm:3,maxToolRounds:2,concurrency:1,providerRetries:0,benchmarkRetries:0};
const provider="openai-codex", modelName="gpt-6.2-sol", contextWindow=500000;
const sdk=resolve(process.env.BENCH_TRUSTED_PI_SDK??join(process.env.HOME,".bun/install/global/node_modules/@earendil-works/pi-coding-agent"));
let runtime,model;
try {
 if(mode!=="--offline"){
  const {ModelRuntime}=await import(pathToFileURL(join(sdk,"dist/index.js")));
  const {ReadOnlyAuthStorage}=await import(pathToFileURL(join(sdk,"dist/core/auth-storage.js")));
  const {version}=JSON.parse(readFileSync(join(sdk,"package.json"),"utf8"));
  if(version!=="1.12.0")throw Error("Pi version mismatch");
  runtime=await ModelRuntime.create({modelsPath:null,refreshOnCreate:false,allowModelNetwork:false,credentials:new ReadOnlyAuthStorage()});
  model=runtime.getModel(provider,modelName);
  if(model?.provider!==provider||model.id!==modelName||model.contextWindow!==contextWindow)throw Error("Requested model unavailable");
  // The Codex route must use OAuth only. Never fall back to an API-key-capable route.
  const p=runtime.getProvider(provider);
  if(p?.auth?.oauth?.isSubscription!==true || p.auth.apiKey)throw Error("Expected exclusive Codex OAuth transport");
 }
}catch{
 record({type:"blocked",phase:"trusted-runtime",reason:"Pi version, model metadata, subscription-only route, or runtime initialization did not pass preflight; no fallback"});
 process.exit(2);
}
const sessionTag=randomUUID();
record({type:"run",mode,...(workspace?{source:"workspace-only"}:{}),utc:new Date().toISOString(),pi:"1.12.0",provider,model:modelName,window:contextWindow,thinking:"low",keepRecentTokens,
  sdkSetupMs:performance.now()-startup,limits});
const userText=content=>({role:"user",content,timestamp:1700990000000});
const toolSchema=(name,description,properties,required)=>({name,description,parameters:{type:"object",properties,required,additionalProperties:false}});
const str={type:"string"}, integer={type:"integer",minimum:1};
function sandbox(id,arm,op,input){
 const start=performance.now();
 const out=execFileSync("bash",[join(here,"sandbox.sh"),runName,id,arm,op],{input:input?JSON.stringify(input):"",
   stdio:["pipe","pipe","ignore"],encoding:"utf8",timeout:15000,maxBuffer:1048576,env:{
    PATH:process.env.PATH,BENCH_WORKSPACE:workspace?"yes":"no",BENCH_BWRAP:process.env.BENCH_BWRAP,BENCH_OFFLINE_NODE:process.env.BENCH_OFFLINE_NODE,
   }});
 return {...JSON.parse(out),processMs:performance.now()-start};
}
function normalize(reply) {
 const s=reply.content.filter(b=>b.type==="text").map(b=>b.text).join("").trim();
 try {
  const a=JSON.parse(s.replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi,""));
  if(!validActions.has(a.action)||!validStates.has(a.state)||!Array.isArray(a.evidence))return null;
  return {action:a.action,state:a.state,evidence:[...new Set(a.evidence.filter(e=>typeof e==="string"&&/^[UR]\d{3}$/.test(e)))].slice(0,12)};
 } catch {return null;}
}
const attempts=[];
let blocked=false;
const phaseByStop=new Set(["stop","toolUse","error","aborted","length"]);
async function infer(messages,toolList,stage,r) {
 if(blocked||attempts.length>=limits.maxCalls||totals(attempts).total>=limits.maxTotalTokens)throw Error("Budget exhausted");
 const meter={stage,startUtc:new Date().toISOString(),usage:null,stop:"error",ms:0};
 attempts.push(meter);r.attempts.push(meter);
 const start=performance.now();
 let reply;
 try{
  reply=await runtime.streamSimple(model,{systemPrompt:system,messages,...(toolList.length?{tools:toolList}:{})},{
    reasoning:"low",cacheRetention:"none",maxTokens:limits.maxOutputPerCall,maxRetries:0,
    signal:AbortSignal.timeout(limits.secondsPerCall*1000),sessionId:sessionTag+"-"+r.id+"-"+r.arm,
  }).result();
  meter.stop=phaseByStop.has(reply.stopReason)?reply.stopReason:"other";
  const u=reply.usage;
  if(u&&["input","cacheRead","cacheWrite","output"].every(k=>Number.isFinite(u[k])&&u[k]>=0)){
    const {input,cacheRead,cacheWrite,output}=u, total=input+cacheRead+cacheWrite+output;
    if(total>0||!["error","aborted"].includes(meter.stop))
      meter.usage={input,cacheRead,cacheWrite,output,total,sdkUSD:Number(u.cost?.total)||0,sdkReportedTotal:u.totalTokens};
  }
  if(meter.stop==="error"||meter.stop==="aborted"){
    const error=String(reply.errorMessage??"");
    meter.failure=/credential|oauth|not configured|unauthorized|\b401\b/i.test(error)?"auth":/rate.limit|\b429\b|quota/i.test(error)?"rate-limit-or-quota":/abort|timeout/i.test(error)?"timeout":"provider-error";
    blocked=true; // no provider failure retries and no use of alternate channels
  }
  return reply;
 }catch{
  meter.failure="transport-exception";
  blocked=true;
  return null;
 }finally{
  meter.ms=performance.now()-start;
  record({type:"attempt",id:r.id,arm:r.arm,...meter});
 }
}
function permittedTools(arm,tools,archivePath) {
 if(arm==="compact")return tools;
 if(!archivePath)throw Error("Missing archive path");
 return [
  toolSchema("grep","Find a literal term in the checkpoint archive. Use the exact archive path displayed in the checkpoint. Returns numbered matching lines and nearby context.",{path:str,query:str},["path","query"]),
  toolSchema("read","Read numbered lines in the checkpoint archive. Use the exact archive path displayed in the checkpoint.",{path:str,line:integer,count:integer},["path","line"]),
 ];
}
function deliverLookups(id,arm,r,messages,reply,permitted) {
 messages.push(reply);
 for(const c of reply.content.filter(b=>b.type==="toolCall")){
  const allowed=permitted.some(x=>x.name===c.name);
  let text="Tool unavailable or lookup limit reached.",error=true;
  const t=performance.now();
  if(allowed&&r.lookups.length<limits.maxLookupsPerArm){
   try{({text,error}=sandbox(id,arm,"lookup",{name:c.name,args:c.arguments}));}
   catch{text="Archive worker failed.";error=true;}
   const returnedIds=[...new Set(text.match(/\b[UR]\d{3}\b/g)??[])].slice(0,24);
   r.lookups.push({tool:c.name,chars:text.length,error,ms:performance.now()-t,returnedIds});
  }else{
   (r.blockedToolCalls??=[]).push(allowed?"over-budget":"outside-allowlist");
  }
  messages.push({role:"toolResult",toolCallId:c.id,toolName:c.name,timestamp:1700990000000,
   isError:error,content:[{type:"text",text}]});
 }
}
async function autonomous(id,arm,r,history,tools,archivePath){
 const messages=[...history,userText(questions[id])];
 const permitted=permittedTools(arm,tools,archivePath);
 let rounds=0;
 while(!blocked){
  const current=(rounds<limits.maxToolRounds&&r.lookups.length<limits.maxLookupsPerArm)?permitted:[];
  const reply=await infer(messages,current,"autonomous-"+(rounds+1),r);
  if(reply?.stopReason==="stop"){
   const answer=normalize(reply);
   r.autonomous={answer,score:score(id,answer)};
   return;
  }
  if(!current.length||reply?.stopReason!=="toolUse")break;
  deliverLookups(id,arm,r,messages,reply,current);
  rounds++;
 }
 r.failure="autonomous-inference";
}
let first=true;
for(const [id,arm] of which){
 if(workspace&&arm!=="compact")continue;
 const r={type:"arm",id,arm,attempts:[],lookups:[]};
 const start=performance.now();
 try{
  if(first){r.isolation=sandbox(id,arm,"probe").pass;first=false;}
  const cut=r.cut=sandbox(id,arm,"cut");
  const {history,tools,archivePath,...open}=sandbox(id,arm,"open");
  r.open=open;
  if(mode==="--autonomous"&&!blocked){
   await autonomous(id,arm,r,history,tools,archivePath);
  } else if(mode==="--live"&&!blocked) {
   const messages=[...history,userText(questions[id])];
   const direct=await infer(messages,[],"direct",r);
   if(!direct||direct.stopReason==="error"||direct.stopReason==="aborted")r.failure="direct-inference";
   else{
    const answer=direct.stopReason==="stop"?normalize(direct):null;
    r.direct={answer,score:score(id,answer)};
    if(r.direct.score.pass) r.final={...r.direct,reused:true};
    else{
     // Same benchmark objective and original model reply, no reference labels or correction hints.
     if(direct.stopReason==="stop")messages.push(direct);
     messages.push(userText(recovery));
     const permitted=permittedTools(arm,tools,archivePath);
     let final, finished=false;
     for(let i=0;i<limits.maxToolRounds&&r.lookups.length<limits.maxLookupsPerArm;i++){
      const reply=await infer(messages,permitted,"recovery-"+(i+1),r);
      if(!reply||blocked)break;
      if(reply.stopReason==="stop"){final=normalize(reply);finished=true;break;}
      if(reply.stopReason!=="toolUse")break;
      deliverLookups(id,arm,r,messages,reply,permitted);
     }
     if(!blocked&&!finished){
      messages.push(userText(finish));
      const reply=await infer(messages,[],"recovery-final",r);
      if(reply?.stopReason==="stop"){final=normalize(reply);finished=true;}
     }
     if(finished)r.final={answer:final,score:score(id,final),reused:false};
     else r.failure="recovery-inference";
    }
   }
  }
 }catch(e){r.failure=e?.message==="Budget exhausted"?"budget":"worker-or-orchestration";}
 r.wallMs=performance.now()-start;
 record(r);
 console.log(JSON.stringify({id,arm,firstKept:r.cut?.firstKept,after:r.cut?.after,attempts:r.attempts.length,lookups:r.lookups.length,
  direct:r.direct?.score.pass,final:r.final?.score.pass,autonomous:r.autonomous?.score.pass,failure:r.failure,blocked}));
 if(blocked)break;
}
record({type:"end",utc:new Date().toISOString(),blocked,totals:totals(attempts)});
if(blocked)process.exitCode=2;
