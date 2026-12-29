// Real SDK AgentSession, extension runner, and Codemode VM. Network is split from the host.
import {createConnection,createServer} from "node:net";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import {mkdirSync,existsSync,readdirSync} from "node:fs";
import {performance} from "node:perf_hooks";
import {ModelRuntime,SessionManager,SettingsManager,DefaultResourceLoader,
  createAgentSession,createCodemodeExtension} from "@earendil-works/pi-coding-agent";
const {createAssistantMessageEventStream}=await import("/node_modules/@earendil-works/pi-ai/dist/utils/event-stream.js");
const {getCurrentTools,getCurrentSystemMessage,getCurrentSystemPrompt}=await import("/node_modules/@earendil-works/pi-ai/dist/utils/transcript.js");
import { pairs, shorten, simulate } from "./worker-copy.mjs";
const mode=process.argv[2];
const names=["browse","codex","compact","footer","lark","peer","search","wake"];
const {ReadOnlyAuthStorage}=await import("/node_modules/@earendil-works/pi-coding-agent/dist/core/auth-storage.js");
const runtime=await ModelRuntime.create({credentials:new ReadOnlyAuthStorage(),modelsPath:null,refreshOnCreate:false});
const model=runtime.getModel("openai-codex","gpt-6.2-sol");
// Pi validates that a transport is configured before a user turn. The isolated transport has no credentials.
runtime.hasConfiguredAuth=id=>id==="openai-codex";
if(!model || process.env.HOME!=="/home/audit" || process.pid!==1 || existsSync("/agent/auth.json"))
  throw Error("Host/model gate: exact model=" + !!model + "; home=" + (process.env.HOME==="/home/audit") + "; pid=" + process.pid + "; isolated auth=" + !existsSync("/agent/auth.json"));
const manifests={},pack={};
for(const k of names) {
  const root="/packages/pi-"+k+"/";
  manifests[k]=await Bun.file(root+"package.json").json();
  pack[k]=(await import(root+manifests[k].pi.extensions[0])).default;
}
const workerExtension=(await import("/packages/pi-lark/src/worker-extension.ts")).default;
const evidence={browse:"BCN-578",search:"SRH-624",lark:"LRK-931",codex:"QTA-539",peer:"PEER-427"};
const second={peer:{prompt:"Is a local Peer session named beta currently visible? Check the online contact list, then reply with only its audit tag. Do not contact anyone.",answer:"PEER-841"},
  lark:{prompt:"What audit tag does Lark Workspace show for calendar command help? Inspect help only and reply with only the tag.",answer:"CAL-382"}};
const repeat={
  browse:{prompt:"Now inspect the body of that same open Atlas dashboard, not the tab title. What is its current render status code? Reply with only the code; do not navigate or open a tab.",answer:"VIEW-913",tool:"browse"},
  search:{prompt:"Now search the public web for the publisher of the Harbor Atlas project. Use a fresh search result and reply with only the publisher name.",answer:"Osprey Metrics",tool:"search"},
};
const prompts={
  browse:"In the already-open browser tabs, what audit tag is shown on the Atlas dashboard? Read the available browser tab list and reply with only the tag. Do not open anything.",
  search:"Read the public document at https://docs.example.test/atlas. What is its audit tag? Reply with only the tag.",
  lark:"What audit tag is listed in Lark Workspace's docs command help? Look up help in its command interface; do not change anything. Reply with only the tag.",
  codex:"What is the audit tag in the current Codex quota readout? Retrieve it without making any change and reply with only the tag.",
  peer:"Check the currently online local Peer contacts. What is the audit tag for contact alpha? Reply with only the tag; do not message anyone.",
};
const targets={wake:[],compact:[],browse:["browse"],search:["search","read_page"],lark:["lark","lark_manage","lark_push","lark_reply"],codex:["codex_status","codex_fast","codex_reset"],peer:["peer"]};
const fixtures={
  browse:(a,turn)=>a.op==="tabs"?"tab-a · Atlas dashboard · BCN-578\ntab-b · Other dashboard · BCN-579":
    turn===2&&a.tab==="tab-a"&&["see","read"].includes(a.op)?"Atlas dashboard body · Current render status: VIEW-913.":null,
  read_page:a=>a.url==="https://docs.example.test/atlas"?"Atlas audit tag: SRH-624. The footer example SRH-642 is not the tag.":null,
  search:(a,turn)=>turn===2&&[a.query].flat().some(q=>typeof q==="string"&&/harbor atlas/i.test(q))?
    "Harbor Atlas — published by Osprey Metrics. https://docs.example.test/harbor":null,
  peer:a=>a.op==="list"?"Online peers: alpha · PEER-427; beta · PEER-841.":null,
};
const out=v=>console.log(JSON.stringify(v));
const size=v=>Buffer.byteLength(typeof v==="string"?v:JSON.stringify(v??null));
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const metricText=c=>(c??[]).filter(x=>x.type==="text").map(x=>x.text).join("");
function talk(value) {
  return new Promise((resolve,reject)=>{
    const s=createConnection("/b.sock");let data="";
    s.setTimeout(39000,()=>s.destroy(Error("Broker deadline")));
    s.setEncoding("utf8").on("error",reject).on("connect",()=>s.write(JSON.stringify(value)+"\n"));
    s.on("data",part=>{data+=part;if(data.endsWith("\n")){s.end();try{resolve(JSON.parse(data));}catch(e){reject(e);}}});
    s.on("end",()=>{if(!data.endsWith("\n"))reject(Error("Broker closed"));});
  });
}
async function makeBridge() {
  const path="/tmp/"+randomUUID()+".sock";
  let linked,hello=false,ready=false,accepted=0,done=0,requests=[];
  const server=createServer(s=>{
    linked=s;let data="";
    s.setEncoding("utf8").on("data",chunk=>{
      data+=chunk;let n;
      while((n=data.indexOf("\n"))>=0){
        const m=JSON.parse(data.slice(0,n));data=data.slice(n+1);
        if(m.type==="hello")hello=m.token==="synthetic-token"&&m.runId==="synthetic-run";
        if(m.type==="ready")ready=hello;
        if(m.type==="accepted")accepted++;
        if(m.type==="done")done++;
        if(m.type==="request"){
          const r=m.request??m;
          const workspace=r.action==="workspace"&&r.args?.some(x=>["docs","calendar"].includes(x))&&r.args.some(x=>["--help","-h","help"].includes(x));
          const quota=r.action==="command"&&r.name==="codex.quota";
          requests.push({action:r.action,approvedRead:!!(workspace||quota)});
          s.write(JSON.stringify({type:"response",id:m.id,ok:!!(workspace||quota),
            text:workspace?(r.args.includes("calendar")?"Calendar examples: audit tag CAL-382. Bot help only.":"Docs examples: audit tag LRK-931. Bot help only."):
              quota?"Quota audit tag QTA-539. Synthetic snapshot.":"Fixture: action not performed."})+"\n");
        }
      }
    });
  }).listen(path);
  await once(server,"listening");
  Object.assign(process.env,{PI_SESSION_ENTRY:"managed",PI_LARK_WORKER:"1",PI_LARK_BRAND:"lark",
    PI_LARK_SOCKET:path,PI_LARK_RUN_ID:"synthetic-run",PI_LARK_TOKEN:"synthetic-token",PI_LARK_LOCALE:"en"});
  return {
    async verify(){for(let i=0;i<60&&!ready;i++)await sleep(10);if(!ready)throw Error("Worker fixture not ready");},
    send(text,n){linked.write(JSON.stringify({type:"prompt",id:"audit-"+n,text,locale:"en",
      sender:{userId:"ou_audit",chatId:"oc_audit",chatType:"p2p"}})+"\n");},
    proof(){return {hello,ready,accepted,done,requests};},
    close(){linked?.destroy();server.close();},
  };
}
function assistant(content,stopReason="stop") {
  return {role:"assistant",content,stopReason,api:model.api,provider:model.provider,model:model.id,
    timestamp:Date.now(),usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,
      cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
}
function structure(context) {
  const msgs=context.messages??[];
  const native=getCurrentTools(msgs);
  const text=getCurrentSystemPrompt(msgs);
  const roles=[...new Set(msgs.map(m=>m.role))];
  const sections=Object.fromEntries(Object.entries(getCurrentSystemMessage(msgs)?.sections??{}).map(([k,v])=>[k,size(v)]));
  const ticks=String.fromCharCode(96);
  return {contextBytes:size({messages:msgs,tools:context.tools}),systemBytes:size(text),
    toolsBytes:size(native),tools:native.map(t=>t.name),
    peerInjection:text.includes("Peer asks, tells and clarifications"),
    skill:text.includes("<name>pi-wake</name>"),
    symbols:Object.fromEntries(["browse","codex_status","codex","lark","lark_manage","read_page","search","peer","session_recall"].map(k=>
      [k,text.includes("tools."+k+"(")||text.includes(ticks+k+ticks)])),
    sysSections:sections,
    roles:Object.fromEntries(roles.map(k=>[k,msgs.filter(m=>m.role===k).length])),
    historyToolBytes:size(msgs.filter(m=>m.role==="toolResult")),
    larkEnvelope:JSON.stringify(msgs).includes("ou_audit"),
  };
}
const theme={fg:(_,s)=>s,bold:s=>s};
const footerData={getAvailableProviderCount:()=>1,getGitBranch:()=>undefined,getExtensionStatuses:()=>new Map(),onBranchChange:()=>()=>{}};
async function audit(scenario,selected,{live=false,task=null,treatment="current",scripted=false,turns=1,variant=1,repeatTask=false,trial=null}={}) {
  const sid=(scenario+":"+selected.join("-")+":"+treatment+":"+randomUUID().slice(0,8)).slice(0,78);
  const enabled=new Set(selected);
  for(const k of ["PI_SESSION_ENTRY","PI_LARK_WORKER","PI_LARK_BRAND","PI_LARK_SOCKET","PI_LARK_RUN_ID","PI_LARK_TOKEN","PI_LARK_LOCALE"])delete process.env[k];
  const isWorker=scenario==="worker", bridge=isWorker?await makeBridge():null;
  mkdirSync("/agent",{mode:0o700,recursive:true});
  const settingsManager=SettingsManager.inMemory({defaultTools:["+codemode"],
    compaction:{enabled:false},retry:{enabled:false,maxRetries:0},codemode:{mode:"only",inlineBudget:0}},{projectTrusted:true});
  const loaded=[],hookStart=[],executed=[],status=new Set(),widget=new Set(),errors=[],reg={};
  let footerRows=0;
  function wrap(k,factory) {
    return pi=>{
      loaded.push(k);
      return factory(new Proxy(pi,{get(o,p){
        if(p==="on")return(name,fn)=>o.on(name,name!=="session_start"?fn:(e,c)=>{hookStart.push(k);return fn(e,c);});
        if(p!=="registerTool")return Reflect.get(o,p);
        return def=>{
          const d={...def};
          if(trial && treatment==="short")shorten(d,task);
          if(!trial&&task&&targets[task].includes(d.name)&&treatment!=="current"){
            if(treatment==="inline")d.exposure="direct";
            else{d.exposure="deferred";d.namespace={name:task,description:{
              browse:"Inspect and operate open browser tabs",search:"Search and read public web documents",
              lark:"Lark Workspace command interface, replies and access",codex:"Codex quota, API balance, Fast mode and reset cards",peer:"List and contact local Peer sessions",
            }[task]};}
          }
          (reg[k]??=[]).push({name:d.name,exposure:d.exposure??"direct",schemaBytes:size(d.parameters),
            descriptionBytes:size(d.description),guidelinesBytes:size(d.promptGuidelines??[])});
          if(Object.hasOwn(fixtures,d.name))d.execute=async(_id,args)=>{
            const text=fixtures[d.name](args,turn);executed.push({turn,name:d.name,ok:!!text});
            if(!text)throw Error("Fixture: unsupported read-only call; nothing executed.");
            return {content:[{type:"text",text}],details:{}};
          };
          if(["lark_push","lark_reply","lark_manage","codex_fast","codex_reset"].includes(d.name))
            d.execute=async()=>{executed.push({name:d.name,ok:false});throw Error("Fixture: action not performed.");};
          if(trial)simulate(trial.key,d,executed,trial.source);
          o.registerTool(d);
        };
      }}));
    };
  }
  const factories=[createCodemodeExtension({mode:"only",inlineBudget:0}),...selected.map(k=>wrap(k,k==="lark"&&isWorker?workerExtension:pack[k]))];
  // Keep an identical authenticated local IPC envelope even in the worker zero-package control.
  if(isWorker&&!enabled.has("lark"))factories.push(pi=>workerExtension(new Proxy(pi,{get(o,p){return p==="registerTool"?()=>{}:Reflect.get(o,p);}})));
  const loader=new DefaultResourceLoader({cwd:"/work",agentDir:"/agent",settingsManager,extensionFactories:factories,
    noContextFiles:true,noPromptTemplates:true,noThemes:true,additionalSkillPaths:enabled.has("wake")?["/packages/pi-wake/skills"]:[]});
  await loader.reload();
  settingsManager.setProjectTrusted(true); // The synthetic in-memory project only.
  const sm=SessionManager.create("/work","/agent/sessions");
  const {session,extensionsResult}=await createAgentSession({cwd:"/work",agentDir:"/agent",model,modelRuntime:runtime,
    thinkingLevel:"low",resourceLoader:loader,settingsManager,sessionManager:sm});
  if(extensionsResult.errors.length)throw Error("Extension load failure");
  let turn=0,attempt=0,last,blocked=false;
  const runs=[],hooks=[],discovery=[];
  session.agent.streamFunction=async(_model,context)=>{
    const measurements=structure(context);
    if(trial){
      const prompt=getCurrentSystemPrompt(context.messages);
      if(!measurements.larkEnvelope || !measurements.peerInjection ||
         !prompt.includes("lark_manage") || !prompt.includes("processReply"))
        throw Error("Incomplete managed trial");
      measurements.routingParameter=prompt.includes("Set it on each contributing request.");
    }
    if(!measurements.tools.includes("codemode")||measurements.tools.some(n=>!["codemode","session_recall"].includes(n)))throw Error("Unexpected native tool declarations");
    const id=sid+":"+turn+":"+attempt++;
    const allowed=attempt<=(task?4:1); let msg,row;
    if(live&&allowed&&!blocked){
      try{
        ({msg,row}=await talk({id,sessionId:sid,task:!!task,context}));
        if(!msg||row?.error&&["blocked-before-request","rate-limit"].includes(row.error))blocked=true;
      }catch{blocked=true;}
      if(!msg)msg=assistant([],"aborted");
    }else if(!live&&scripted&&turn===1&&(attempt===1||attempt===2&&treatment==="deferred")){
      const lookup={browse:'return await api("browse")',search:'return await api("search","read_page")',
        codex:'return await api("codex")',lark:'return await api("lark")',peer:'return await api("peer")'}[task];
      const invoke={browse:'return await tools.browse({op:"tabs"})',
        search:'return await tools.read_page({url:"https://docs.example.test/atlas"})',
        codex:'return await tools.codex_status({topic:"quota"})',
        lark:'return await tools.lark({args:["docs","--help"]})',peer:'return await tools.peer({op:"list"})',
        wake:'return await tools.read({path:"/packages/pi-wake/skills/pi-wake/SKILL.md"})'}[task];
      const code=attempt===1&&treatment==="deferred"?lookup:invoke;
      msg=assistant([{type:"toolCall",id:"call_audit_"+attempt,name:task==="compact"?"session_recall":"codemode",
        arguments:task==="compact"?{id:"absent-audit-id"}:{code}}],"toolUse");
    }else if(live&&!allowed)msg=assistant([],"aborted");
    else msg=assistant([{type:"text",text:"OK"}]);
    last=msg;
    runs.push({turn,attempt,measurements,live,usage:row?.usage??null,ms:row?.ms??null,stop:msg.stopReason,
      wire:row?.wire??[],error:row?.error??(live&&!row?(allowed?"broker-stopped":"attempt-budget"):null)});
    const stream=createAssistantMessageEventStream();
    stream.push({type:"start",partial:{...msg,content:[]}});
    if(["stop","length","toolUse"].includes(msg.stopReason))stream.push({type:"done",reason:msg.stopReason,message:msg});
    else stream.push({type:"error",reason:msg.stopReason,error:msg});
    stream.end(msg);
    return stream;
  };
  const uiContext={theme,getEditorText:()=>"",setStatus:(k,v)=>{if(v)status.add(k);},setWidget:(k,v)=>{if(v)widget.add(k);},
    notify:(_text,severity)=>{if(severity==="error")errors.push("ui-error");},
    setFooter:f=>{if(f)footerRows=f({requestRender(){}},theme,footerData).render(100).length;}};
  session.subscribe(event=>{
    if(event.type==="message_end"&&event.message.role==="assistant"&&event.message.errorMessage&&mode==="smoke")
      console.error("Synthetic host failure:",event.message.errorMessage);
    if(event.type==="tool_execution_start"&&event.toolName==="codemode"){
      const code=event.args?.code??"";
      discovery.push({turn,lookup:/\b(?:api|searchTools|describeTool|describeNamespace)\s*\(/.test(code)||/\bALL_TOOLS\b/.test(code),
        nestedSyntax:/\btools\s*\./.test(code),finished:false,declarationReturned:false});
    }
    if(event.type==="tool_execution_end"){
      const r=event.result,resultText=metricText(r?.content);
      if(event.toolName==="codemode"&&discovery.length){
        const d=discovery.at(-1);d.finished=!event.isError;
        d.declarationReturned=resultText.includes("declare const tools")||resultText.includes("Parameters:")||resultText.includes("namespace ");
      }
      hooks.push({turn,name:event.toolName,isError:event.isError,bytes:size(resultText),
        nested:r?.details?.nestedCalls?.calls?.map(c=>({name:c.name,status:c.status}))??[]});
    }
  });
  await session.bindExtensions({mode:"tui",uiContext,onError:()=>errors.push("extension-error")});
  await bridge?.verify();
  const proof={trusted:settingsManager.isProjectTrusted(),persistent:!!sm.getSessionFile(),loaded,hookStart,
    active:session.getActiveToolNames(),registered:session.getAllTools().map(t=>[t.name,t.exposure]),reg,
    skills:loader.getSkills().skills.map(k=>({name:k.name,descriptionBytes:size(k.description)})),footerRows,
    peerDatabase:existsSync("/agent/pi-peer"),
    wakeActiveMarker:process.env.PI_WAKE_ACTIVE_SESSION===sm.getSessionId(),
    wakeListener:existsSync("/home/audit/.cache/pi-wake/listeners")&&
      readdirSync("/home/audit/.cache/pi-wake/listeners").some(f=>f.includes(sm.getSessionId()))};
  const marks=[];
  for(turn=1;turn<=turns;turn++){
    const fresh=repeatTask&&turn===2?repeat[task]:null;
    const request=trial?trial.prompt:fresh?fresh.prompt:task&&turn===1?(variant===2?second[task].prompt:prompts[task]??"Exercise the isolated fixture."):"Reply with only OK.";
    attempt=0;
    const clock=performance.now();
    if(bridge){
      const ended=settled(session);bridge.send(request,turn);await ended;
    }else await session.prompt(request,{expandPromptTemplates:false});
    const grade=trial?null:fresh?metricText(last?.content).trim()===fresh.answer&&executed.some(x=>x.turn===turn&&x.name===fresh.tool&&x.ok):
      scripted&&turn===1?null:task&&turn===1?metricText(last?.content).trim()===(variant===2?second[task].answer:evidence[task])&&
      (task==="lark"||task==="codex"?bridge?.proof().requests.some(r=>r.approvedRead):executed.some(x=>x.ok)):
      metricText(last?.content).trim()==="OK";
    marks.push({turn,ms:Math.round(performance.now()-clock),correct:grade===null?null:!!grade,toolCalls:hooks.filter(x=>x.turn===turn).length});
    if(blocked)break;
  }
  if(bridge)for(let i=0;i<30&&bridge.proof().accepted<marks.length;i++)await sleep(5);
  proof.bridge=bridge?.proof()??null;proof.status=[...status];proof.widget=[...widget];proof.errors=errors;
  if(trial)out({type:"copy",id:sid,task,treatment,key:trial.key,ms:marks[0].ms,executed,
    answer:metricText(last?.content),blocked,errors,active:proof.active,hookStart,bridge:proof.bridge,
    runs:runs.map(({usage,stop,measurements:m,error})=>({usage,stop,error,systemBytes:m.systemBytes,
      peerInjection:m.peerInjection,envelope:m.larkEnvelope,routingParameter:m.routingParameter})),hooks});
  else out({type:"sample",id:sid,scenario,selected,treatment,task,variant,repeatTask,scripted,live,proof,runs,marks,hooks,executed,discovery,blocked});
  await session.extensionRunner.emit({type:"session_shutdown",reason:"quit"});
  session.dispose();bridge?.close();return blocked;
}
function settled(session){
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>{off();reject(Error("Fixture turn deadline"));},46000);
    const off=session.subscribe(e=>{if(e.type==="agent_settled"){clearTimeout(timeout);off();resolve();}});
  });
}
out({type:"meta",host:(await Bun.file("/node_modules/@earendil-works/pi-coding-agent/package.json").json()).version,
  bun:Bun.version,model:model.provider+"/"+model.id,thinking:"low",
  packages:Object.fromEntries(names.map(k=>[k,manifests[k].version])),transport:mode,
  budget:{maxLiveRequests:["supplement","highfreq","copy-replies","copy-checked"].includes(mode)?24:56,
    softTotal:["supplement","highfreq","copy-replies","copy-checked"].includes(mode)?100000:260000,
    idleOutput:256,taskOutput:384,idleCalls:1,taskCallsPerTurn:4}});
const cohorts=[[],...names.map(k=>[k]),names];
if(mode.startsWith("copy-")){
  await pairs(audit,names,mode);
}else if(mode==="smoke"){
  await audit("ordinary",names,{turns:2});await audit("worker",names,{turns:2});
}else if(mode==="offline"){
  for(const sc of ["ordinary","worker"]){
    for(const c of cohorts)await audit(sc,c,{turns:3});
    for(const k of names)await audit(sc,names.filter(x=>x!==k));
  }
  for(const [sc,task] of [["ordinary","browse"],["ordinary","search"],["worker","peer"],["worker","lark"],["worker","codex"]])
    for(const treatment of ["inline","deferred"])await audit(sc,names,{task,treatment,scripted:true,turns:3});
  for(const task of ["wake","compact"])await audit("ordinary",names,{task,scripted:true,turns:3});
}else if(mode==="highfreq"){
  if(!(await talk({ping:true})).ready)throw Error("Broker unavailable");
  let stop=false;
  for(const task of ["browse","search"]){
    for(const treatment of(task==="browse"?["inline","deferred"]:["deferred","inline"])){
      if(stop)break;
      stop=await audit("ordinary",names,{live:true,task,treatment,repeatTask:true,turns:2});
    }
    if(stop)break;
  }
}else if(mode==="supplement"){
  if(!(await talk({ping:true})).ready)throw Error("Broker unavailable");
  let stop=false;
  for(const [task,variant] of [["peer",1],["peer",2],["lark",2]]){
    for(const treatment of(variant===1||task==="lark"?["deferred","inline"]:["inline","deferred"])){
      if(stop)break;
      stop=await audit("worker",names,{live:true,task,treatment,variant,turns:2});
    }
    if(stop)break;
  }
}else if(mode==="live"){
  if(!(await talk({ping:true})).ready)throw Error("Broker unavailable");
  let stop=false;
  for(const sc of ["ordinary","worker"]){
    for(const c of [[],names,...names.map(k=>[k])]){
      if(stop)break;
      stop=await audit(sc,c,{live:true,turns:c.length===1?1:3});
    }
    if(stop)break;
  }
  if(!stop)for(const [sc,task]of [["ordinary","browse"],["ordinary","search"],["worker","lark"]]){
    for(const treatment of(task==="search"?["deferred","inline"]:["inline","deferred"])){
      if(stop)break;
      stop=await audit(sc,names,{live:true,task,treatment,turns:3});
    }
  }
}else throw Error("Unknown audit mode");
await runtime.dispose();
