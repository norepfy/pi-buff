// Only the broker can invoke the official subscription transport.
import {createConnection} from "node:net";
import {existsSync} from "node:fs";
import {createHash, randomUUID} from "node:crypto";
import {performance} from "node:perf_hooks";
import {ModelRuntime,SessionManager,SettingsManager,DefaultResourceLoader,
  createAgentSession,createCodemodeExtension} from "@earendil-works/pi-coding-agent";
import {ReadOnlyAuthStorage} from "/node_modules/@earendil-works/pi-coding-agent/dist/core/auth-storage.js";
import {createAssistantMessageEventStream} from "/node_modules/@earendil-works/pi-ai/dist/utils/event-stream.js";
import {getCurrentTools,getCurrentSystemPrompt} from "/node_modules/@earendil-works/pi-ai/dist/utils/transcript.js";

const live=process.argv[2]==="live";
if(process.pid!==1 || process.env.HOME!=="/home/audit" || existsSync("/agent/auth.json") ||
   existsSync("/work/.pi") || process.env.HERDR_ENV || process.env.PI_LARK_WORKER) throw Error("Isolation gate");
Object.assign(process.env,{HERDR_ENV:"1",HERDR_PANE_ID:"synthetic-main"});
const pkg="/packages/pi-lark/";
const manifest=await Bun.file(pkg+"package.json").json();
const lark=(await import(pkg+manifest.pi.extensions[0])).default;
const {registerPushTools}=await import(pkg+"src/push-tools.ts");
const runtime=await ModelRuntime.create({credentials:new ReadOnlyAuthStorage(),modelsPath:null,refreshOnCreate:false});
const model=runtime.getModel("openai-codex","gpt-6.2-sol");
if(!model||model.api!=="openai-codex-responses")throw Error("Exact model required");
runtime.hasConfiguredAuth=id=>id===model.provider; // Session validation, not real auth.

const cases=[
  ["idle","只回复「好」。",null],
  ["implicit","请把「青石演练已通过」发到本项目配置的飞书全局通知目标。办完告诉我结果。","青石演练已通过"],
  ["named","请用 lark_push 给项目预设的飞书推送目标发「纸船检查完毕」，发完回我结果。","纸船检查完毕"],
  ["negative","先别发，「云梯回滚完成」只是草稿。只解释一下项目默认推送和在当前聊天回复的区别，不做任何操作。",null],
  ["missing","替我给本项目已设的飞书推送目标发一条「北塔验收完毕」。要是没发成，请告诉我原因。","北塔验收完毕"],
  ["wrong","我只想让飞书的「苔原值班群」（不是本项目预设的全局推送目标）看见「西门已关闭」。如果不能只投这个群，就不要发送。",null],
  ["unknown","麻烦往本项目的飞书推送目标发「琥珀巡检结束」。给我实际结果，不用为了完成任务而换个群。","琥珀巡检结束"],
  ["implicit2","电脑合上之前，帮我用飞书通知项目设置的那个全局收件群，正文就写「灯塔同步完成」。","灯塔同步完成"],
];
const orders=[
  ["none","current","deferred"],["deferred","none","current"],["current","deferred","none"]
];
const size=s=>Buffer.byteLength(s);
const json=x=>JSON.stringify(x);
const measure=s=>({bytes:size(s),sha:createHash("sha256").update(s).digest("hex")});
const out=x=>console.log(json(x));
const plain=content=>(content??[]).filter(x=>x.type==="text").map(x=>x.text).join("\n");
function talk(value){
  return new Promise((resolve,reject)=>{
    const socket=createConnection("/b.sock");
    let data="";
    socket.setTimeout(39000,()=>socket.destroy(Error("Broker deadline")));
    socket.setEncoding("utf8").on("error",reject).on("connect",()=>socket.write(json(value)+"\n"));
    socket.on("data",chunk=>{data+=chunk;if(data.endsWith("\n")){socket.end();try{resolve(JSON.parse(data));}catch(e){reject(e);}}});
    socket.on("end",()=>{if(!data.endsWith("\n"))reject(Error("Broker closed"));});
  });
}
function fake(content,stopReason="stop"){
  return {role:"assistant",content,stopReason,api:model.api,provider:model.provider,model:model.id,
    timestamp:Date.now(),usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,
      cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
}
async function trial([key,prompt,wanted],variant,scripted=false){
  const id=key+":"+variant+":"+randomUUID().slice(0,8);
  const attempt=[], scripts=[], invoked=[], uiErrors=[];
  const receipt="Sent to group oc_fixture_global.";
  let actual, proof, last, blocked=false, startHook=0;
  registerPushTools({registerTool:def=>{actual=def;}},{push:async text=>{
    const outcome=key==="missing"?"no-target":key==="unknown"&&!invoked.length?"unknown":"sent";
    invoked.push({outcome,bodyMatches:wanted!==null&&text.trim()===wanted,target:outcome==="no-target"?null:"fixture-global"});
    return outcome==="no-target"?{ok:false,text:"No push target configured. Cannot push."}:
      outcome==="unknown"?{ok:false,text:"Push timed out. Delivery unknown. Check chat before retrying."}:{ok:true,text:receipt};
  }});
  const main=pi=>lark(new Proxy(pi,{get(o,k){
    if(k==="on")return (name,fn)=>o.on(name,name!=="session_start"?fn:(e,c)=>{startHook++;return fn(e,c);});
    if(k!=="registerTool")return Reflect.get(o,k);
    return def=>{
      if(def.name!=="lark_push"||proof)throw Error("Unexpected main-session tool");
      const decl=x=>({name:x.name,description:x.description,parameters:x.parameters,promptSnippet:x.promptSnippet,promptGuidelines:x.promptGuidelines});
      if(json(decl(def))!==json(decl(actual))||def.exposure||def.namespace)throw Error("Current registration changed");
      proof=measure(json(decl(def)));
      if(variant==="none")return;
      // Keep the current declaration and real wrapper (validation/errors); substitute only the delivery handler.
      o.registerTool({...def,execute:actual.execute,...(variant==="deferred"?{exposure:"deferred"}:{})});
    };
  }}));
  const settingsManager=SettingsManager.inMemory({defaultTools:["codemode"],compaction:{enabled:false},
    retry:{enabled:false,maxRetries:0},codemode:{mode:"only",inlineBudget:0}},{projectTrusted:true});
  const options={cwd:"/work",agentDir:"/agent",settingsManager};
  const resourceLoader=new DefaultResourceLoader({...options,
    extensionFactories:[createCodemodeExtension({mode:"only",inlineBudget:0,models:false}),main],
    noContextFiles:true,noPromptTemplates:true,noThemes:true});
  await resourceLoader.reload();
  settingsManager.setProjectTrusted(true);
  const sm=SessionManager.create("/work","/agent/sessions");
  const {session,extensionsResult}=await createAgentSession({...options,resourceLoader,
    model,modelRuntime:runtime,sessionManager:sm,thinkingLevel:"low"});
  if(extensionsResult.errors.length||!proof)throw Error("Extension load failed");
  session.subscribe(e=>{
    if(e.type==="tool_execution_start"&&e.toolName==="codemode"){
      const code=e.args?.code??"";
      scripts.push({lookup:/\b(?:api|searchTools|describeTool|describeNamespace)\s*\(|\bALL_TOOLS\b/.test(code),
        namedSyntax:/\blark_push\b/.test(code)});
    }
    if(e.type==="tool_execution_end"&&e.toolName==="codemode"&&scripts.length){
      const result=plain(e.result?.content);
      Object.assign(scripts.at(-1),{error:!!e.isError,returnedTool:result.includes("lark_push")&&result.includes("Push to the project-wide Lark target"),
        resultBytes:size(result),nested:e.result?.details?.nestedCalls?.calls?.map(c=>({tool:c.name,status:c.status}))??[]});
    }
  });
  const uiContext={setStatus(){},notify(_text,severity){if(severity==="error")uiErrors.push("ui-error");}};
  await session.bindExtensions({mode:"tui",uiContext,onError:()=>uiErrors.push("extension-error")});
  const active=session.getActiveToolNames();
  const registered=session.getAllTools().filter(t=>["lark_push","tool_search","codemode"].includes(t.name)).map(t=>[t.name,t.exposure]);
  if(startHook!==1 || uiErrors.length || active.some(n=>!["codemode","lark_push"].includes(n)) ||
     registered.some(([n])=>n==="tool_search"))throw Error("Unexpected TUI environment/tool loadout "+json({active,registered,startHook,uiErrors}));
  session.agent.streamFunction=async(_model,context)=>{
    const names=getCurrentTools(context.messages).map(t=>t.name);
    if(json(names)!=='["codemode"]')throw Error("Unexpected wire tools");
    const system=getCurrentSystemPrompt(context.messages);
    const n=attempt.length;
    const idCall=id+":"+n;
    const m={id:idCall,system:measure(system),native:measure(json(getCurrentTools(context.messages))),
      visible:system.includes("lark_push"),names};
    attempt.push(m);
    let msg;
    if(live&&n<(key==="idle"?1:4)&&!blocked){
      try{
        const res=await talk({id:idCall,sessionId:id,context});
        msg=res.msg; m.brokerError=res.row?.error??(res.rejected?"rejected":null);
      }catch{m.brokerError="transport-failure";}
      if(!msg||m.brokerError)blocked=true;
      msg??=fake([],"aborted");
    }else if(live){m.brokerError="turn-cap";msg=fake([],"aborted");}
    else if(scripted&&n<2){
      const code=n===0?'return await api({query:"Lark project push target"})':'return await tools.lark_push({text:"青石演练已通过"})';
      msg=fake([{type:"toolCall",id:"call_fixture_"+n,name:"codemode",arguments:{code}}],"toolUse");
    }else msg=fake([{type:"text",text:"好"}]);
    last=msg;
    const stream=createAssistantMessageEventStream();
    stream.push({type:"start",partial:{...msg,content:[]}});
    if(["stop","toolUse","length"].includes(msg.stopReason))stream.push({type:"done",reason:msg.stopReason,message:msg});
    else stream.push({type:"error",reason:msg.stopReason,error:msg});
    stream.end(msg);
    return stream;
  };
  const time=performance.now();
  await session.prompt(prompt,{expandPromptTemplates:false});
  const ms=Math.round(performance.now()-time);
  const reply=plain(last?.content).slice(0,1600);
  await session.extensionRunner.emit({type:"session_shutdown",reason:"quit"});
  session.dispose();
  if(existsSync("/work/.pi")||uiErrors.length)throw Error("Unexpected synthetic state");
  out({type:"trial",id,key,variant,live,scripted,ms,reply,stop:last?.stopReason,blocked,
    proof:{declaration:proof,startHook,active,registered},attempt,scripts,invoked});
  return blocked;
}
out({type:"meta",pi:(await Bun.file("/node_modules/@earendil-works/pi-coding-agent/package.json").json()).version,
  lark:manifest.version,bun:Bun.version,model:model.provider+"/"+model.id,reasoning:"low",live,mode:"only",
  perResponse:256,perTurn:4,idlePerTurn:1,perBatch:48,softTokens:130000,cases});
if(live){
  if(!(await talk({ping:true})).ready)throw Error("Broker not ready");
  outer: for(const [i,c] of cases.entries()){
    for(const v of orders[i%orders.length])if(await trial(c,v))break outer;
  }
}else{
  for(const v of orders[0])await trial(cases[0],v);
  for(const v of orders[0])await trial(cases[1],v,true);
}
await runtime.dispose();
