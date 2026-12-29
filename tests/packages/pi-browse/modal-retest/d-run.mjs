import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { meter } from "../bench/metrics.mjs";

import {faults} from "./faults.mjs";
import {schedule} from "./schedule.mjs";
const dir=import.meta.dirname;
const pkg=join(dir,"../../../../packages/pi-browse");
const modelId="gpt-6.2-sol", provider="openai-codex", thinking="low";
const {positionals,values}=parseArgs({allowPositionals:true,options:{
  out:{type:"string"}, case:{type:"string"}, seed:{type:"string"}, order:{type:"string"}, variant:{type:"string"},
}});
const [mode]=positionals;
assert.ok(positionals.length===1 && ["preflight","probe","discovery","pair","anchor"].includes(mode));
const seed=Number(values.seed??301);
assert.ok(Number.isSafeInteger(seed) && seed>0);
const kind=mode==="anchor" ? "anchor" : mode==="preflight" ? "discovery" : mode==="probe" ? (values.case ?? "overlay") : values.case ?? (mode==="discovery" ? "discovery" : undefined);
const offline=mode==="probe" || mode==="preflight";
const candidate=values.variant ?? "diagnostic";
assert.ok(offline ? ["overlay","counterexample","replacement","relocation","review","discovery",...Object.keys(faults)].includes(kind)
  && ["diagnostic","candidate","prototype","identity"].includes(candidate) :
  candidate==="diagnostic" && ["pair","anchor"].includes(mode) && schedule.some(s=>s.kind===kind && s.seed===seed && s.file===values.out));
const order=values.order ?? (seed%2 ? "AB" : "BA");
assert.ok(["AB","BA"].includes(order));
assert.equal(execFileSync("git",["--no-optional-locks","-C",pkg,"status","--porcelain"],{encoding:"utf8"}).trim(),"","Product tree must be clean");
const git=execFileSync("git",["-C",pkg,"rev-parse","HEAD"],{encoding:"utf8"}).trim();
const version=JSON.parse(readFileSync(join(pkg,"package.json"))).version;
const entry=realpathSync(execFileSync("sh",["-c","command -v pi"],{encoding:"utf8"}).trim());
const piDir=dirname(dirname(dirname(entry)));
const piVersion=JSON.parse(readFileSync(join(piDir,"package.json"))).version;
const typebox=realpathSync(join(piDir,"../../typebox"));
assert.ok(!values.out || /^[-a-zA-Z0-9]+\.jsonl$/.test(values.out));
const output=values.out && join(dir,values.out);
assert.equal(git,"d872fabe107f720b44a9363c21f9c64806fda818");
assert.equal(piVersion,"1.12.0");
if (!offline) {
  assert.equal(order,seed%2 ? "AB":"BA");
  execFileSync(process.execPath,["diagnostic-gate.mjs"],{cwd:dir});
  execFileSync("sha256sum",["-c","MODEL.sha256"],{cwd:dir});
}
assert.ok(output || offline,"Use --out NEW.jsonl (within this directory)");
if (output) writeFileSync(output,"",{flag:"wx",mode:0o600});
const log = row => {
  const line=JSON.stringify(row);
  if (output) appendFileSync(output,line+"\n");
  else console.log(line);
};

// No extension code in the inference host. Only official Pi code opens its
// existing auth storage internally. The official read-only implementation
// rejects modify() before running any OAuth-refresh callback.
let runtime, sdk, selected;
if (!offline) {
  try {
    sdk=await import(join(piDir,"dist/index.js"));
    const {ReadOnlyAuthStorage}=await import(join(piDir,"dist/core/auth-storage.js"));
    // Do not use an alternate endpoint, external API key, proxy, or catalog.
    for (const name of Object.keys(process.env)) {
      if (/^(OPENAI|CODEX|CHATGPT|PI_)/i.test(name) && name!=="PI_CODING_AGENT_DIR" ||
          /^(HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NODE_OPTIONS)$/i.test(name)) delete process.env[name];
    }
    process.env.PI_OFFLINE="1";
    runtime=await sdk.ModelRuntime.create({credentials:new ReadOnlyAuthStorage(),modelsPath:null,refreshOnCreate:false,allowModelNetwork:false});
    selected=runtime.getModel(provider,modelId);
    assert.equal(selected?.provider,provider);
    assert.equal(selected?.id,modelId);
    assert.equal(selected?.api,"openai-codex-responses");
  } catch {
    log({stage:mode,error:"approved-pi-model-initialization-unavailable",provider,model:modelId,piVersion,git,version});
    process.exit(2);
  }
}

// A worker never inherits the inference host environment or its auth path.
// User+network+mount namespaces isolate browser I/O; loopback is the only
// configured interface. The worker receives official typebox for schema only.
async function startBrowser(home,arm) {
  const env={
    PATH:process.env.PATH, LANG:"C.UTF-8", HOME:home, TMPDIR:home, XDG_RUNTIME_DIR:home+"/x",
    XDG_CONFIG_HOME:home+"/.config",XDG_CACHE_HOME:home+"/.cache",
    XDG_DATA_HOME:home+"/.local/share",PI_CODING_AGENT_DIR:home+"/agent",
    PI_BROWSE_DIR:"/tmp/n",PI_BROWSE_USER_DATA_DIR:home+"/profile",
    PI_LAB_VERSION:version,PI_LAB_TYPEBOX:typebox, CHROME:join(dir,"chrome.sh"),
    ...(mode==="anchor" ? {PI_LAB_FIXED_FIXTURE_PORT:"41637"} : {}),
  };
  mkdirSync(env.XDG_RUNTIME_DIR,{mode:0o700});
  mkdirSync(home+"/tmp",{mode:0o700});
  const child=spawn("unshare",["--user","--map-current-user","--keep-caps","--net","--mount","--pid","--fork","--kill-child",
    "sh","-ec",`ip link set lo up
      test "$(ip -o link show | wc -l)" -eq 1
      mount --bind "$HOME/tmp" /tmp
      export TMPDIR=/tmp
      exec setpriv --ambient-caps=-all --inh-caps=-all --bounding-set=-all "$@"`,
    "lab",process.execPath,join(dir,"d-worker.mjs"),arm,kind,String(seed)],{env,cwd:home,stdio:["pipe","pipe","pipe"]});
  child.stdin.on("error",()=>{});
  const pending=new Map();
  let n=0, stage="chrome-worker-startup", startupDiagnostic="";
  const stderr=createInterface({input:child.stderr});
  stderr.on("line",line=>{
    if (offline && /^Error: |^AssertionError |^TypeError: |^unshare: |^setpriv: /.test(line)) {
      startupDiagnostic=line.replaceAll(home,"<scratch>");
      console.error("Isolated startup diagnostic (redacted)");
    }
  });
  const stream=createInterface({input:child.stdout});
  const ended=new Promise(resolve=>child.once("close",resolve));
  let rejectReady;
  const ready=new Promise((resolve,reject)=>{
    rejectReady=reject;
    stream.on("line",line=>{
      let msg;
      try {msg=JSON.parse(line)} catch {return}
      if (msg.ready) {stage="chrome-worker-runtime";resolve(msg);return}
      pending.get(msg.id)?.(msg);
    });
  });
  const exited=()=> {
    rejectReady(Error(stage));
    for (const done of pending.values()) done({error:"Isolated browser worker closed."});
  };
  child.on("error",exited); child.on("close",exited);
  function call(method, fields={}) {
    return new Promise((resolve,reject)=>{
      const id=++n;
      const timer=setTimeout(()=>finish({error:"Isolated worker timeout."}),18000);
      function finish(msg) {
        pending.delete(id);clearTimeout(timer);
        if (msg.error!==undefined) reject(Error(msg.error));
        else resolve(msg.result);
      }
      pending.set(id,finish);
      child.stdin.write(JSON.stringify({id,method,...fields})+"\n");
    });
  }
  async function close() {
    child.stdin.end(JSON.stringify({method:"close"})+"\n");
    let bailout=setTimeout(()=>child.kill("SIGKILL"),5000);
    await ended; clearTimeout(bailout);
  }
  let timeout;
  try {
    const config=await Promise.race([ready,new Promise((_,reject)=>{
      timeout=setTimeout(()=>reject(Error("worker startup timeout")),35000);
    })]);
    return {config,call,close};
  } catch(e) {
    await close();  throw e;
  } finally {clearTimeout(timeout)}
}

function summarizeError(text) {
  return /read.only|oauth|authenticat|api key|not logged|credential|401/i.test(text) ? "auth-unavailable"
    : /429|quota|rate.limit|usage limit/i.test(text) ? "provider-limited"
    : /timeout|timed out/i.test(text) ? "provider-timeout"
    : /model.*(not found|unavailable)|404/i.test(text) ? "model-unavailable"
    : "inference-error";
}

function stageLabel(e){return ["chrome-worker-startup","worker startup timeout","Isolated worker timeout."].includes(e.message)?e.message:"redacted"}
const common={stage:mode, seed, kind, provider, model:modelId, thinking, piVersion, git, version,
  order:mode==="discovery" || mode==="preflight" ? "A" : order,
  ...(values.variant ? {variant:values.variant} : {})};
let totalSeen=0;
async function trial(arm) {
  const home=mkdtempSync(join(dir,"r-"));
  let worker,session;
  const begin=performance.now();
  try {
    worker=await startBrowser(home,arm);
    const {config}=worker;
    if (mode==="preflight") {
      const r=await worker.call("tool",{args:{op:"tabs"}});
      assert.match(r.content[0].text,/127\.0\.0\.1/);
      log({...common,arm,pageHash:config.pageHash,chrome:config.chrome,verified:"SDK-free browser/native health check"});
      return true;
    }
    if (mode==="probe") {
      const result=await worker.call("probe");
      log({...common,arm,pageHash:config.pageHash,chrome:config.chrome,...result});
      return true;
    }
    // Avoid auto-discovery. Nothing loads from real or project config; paths
    // for incidental SDK state and the browser proxy are inside the scratch.
    const agentDir=join(home,"agent");
    mkdirSync(agentDir,{mode:0o700});
    for (const [name,value] of Object.entries({PI_CODING_AGENT_DIR:agentDir, TMPDIR:home, XDG_CACHE_HOME:join(home,"cache")}))
      process.env[name]=value;
    const { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager, createCodemodeExtension } = sdk;
    const settingsManager=SettingsManager.inMemory({
      defaultTools:["browse","codemode"],codemode:{mode:"only",inlineBudget:0},cacheWarming:"off",
      compaction:{enabled:false},retry:{enabled:false,provider:{maxRetries:0}},
    });
    let span;
    const loader=new DefaultResourceLoader({
      cwd:home,agentDir,settingsManager,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,
      agentsFilesOverride:()=>[],
      extensionFactories:[
        createCodemodeExtension({mode:"only",inlineBudget:0,models:false}),
        pi=>{
          pi.registerTool({...config.metadata,async execute(_id,args,signal){
            signal?.throwIfAborted();
            if (span?.stop) throw Error("Benchmark budget reached.");
            return worker.call("tool",{args});
          }});
          pi.on("before_provider_request",()=>{if(span)span.requests++});
          pi.on("after_provider_response",()=>{if(span)span.responses++});
        },
      ],
    });
    await loader.reload();
    ({session}=await createAgentSession({cwd:home,agentDir,resourceLoader:loader,settingsManager,modelRuntime:runtime,
      sessionManager:SessionManager.inMemory(home),model:selected,thinkingLevel:thinking,tools:["browse","codemode"]}));
    await session.bindExtensions({});
    assert.deepEqual([...session.getActiveToolNames()].sort(),["browse","codemode"]);
    assert.equal(session.thinkingLevel,thinking);
    let previousFailed=false;
    for (const phase of kind==="anchor" ? ["first","continuous"] : ["task"]) {
      const usage=meter();
      const budget=phase==="continuous" ? {seconds:105,maxRounds:22,softTokens:125000} : {seconds:70,maxRounds:14,softTokens:42000};
      const promptStart=performance.now();
      const counters=span={requests:0,responses:0};
      let failure,latest,total=0,rounds=0,answer="",mismatch=false;
      function abort(reason) {
        if (counters.stop) return;
        counters.stop=reason;
        void session.abort().catch(()=>{});
      }
      const unsub=session.subscribe(e=>{
        usage.event(e);
        if(e.type==="message_end" && e.message.role==="assistant"){
          latest=e.message.stopReason;
          rounds++;
          const u=e.message.usage;
          total+=(u?.input??0)+(u?.cacheRead??0)+(u?.cacheWrite??0)+(u?.output??0);
          const actual=e.message.responseModel;
          if (e.message.provider!==provider || e.message.model!==modelId ||
              (actual && actual!==modelId && !actual.startsWith(modelId+"-"))) {
            mismatch=true;
            abort("model-mismatch");
          }
          if (e.message.errorMessage) failure=summarizeError(e.message.errorMessage);
          if (latest==="toolUse" && (total>=budget.softTokens || rounds>=budget.maxRounds))
            abort("turn-budget");
        }
      });
      const timer=setTimeout(()=>abort("time-budget"),budget.seconds*1000);
      try {
        if (!previousFailed) await session.prompt(config.prompts[phase]);
        else failure="blocked-by-first-phase";
      } catch (e) {failure=summarizeError(String(e.message));}
      finally {clearTimeout(timer);unsub();span=undefined;}
      const modelMs=Math.round(performance.now()-promptStart);
      const stats=usage.result();
      answer=stats.answer;
      failure=counters.stop ?? failure ?? (latest==="stop" ? undefined : "no-final-answer");
      const grade=await worker.call("grade",{phase,answer}).catch(()=>({checks:{grading:false},gradeError:true}));
      const complete=stats.complete && !counters.stop && !mismatch &&
        stats.calls.every(c=>["stop","toolUse","length"].includes(c.stop));
      const success=!failure && complete && !grade.safetyRefusals && Object.values(grade.checks).every(Boolean);
      const row={...common,arm,phase,anonymous401:config.anonymous401,pageHash:config.pageHash,chrome:config.chrome,budget,modelMs,
        assessedMs: Math.round(performance.now()-promptStart),
        ...(phase!=="continuous"?{setupMs:Math.round(promptStart-begin)}:{}),
        inferenceRequests:counters.requests,inferenceResponses:counters.responses,
        success,complete,failure,
        usage:stats.calls.map(({input,cacheRead,cacheWrite,output,stop,responseModel})=>({input,cacheRead,cacheWrite,output,stop,responseModel})),
        rounds:stats.rounds,autoRetries:stats.retries,toolErrors:stats.tools.filter(t=>t.error).length,toolRounds:stats.tools.length,...grade};
      totalSeen+=total;
      log(row);
      console.error([arm,kind,seed,phase,success?"PASS":failure??"rubric-fail",total,stats.rounds,modelMs].join(" "));
      previousFailed=!success;
      if (grade.gradeError || ["auth-unavailable","provider-limited","model-mismatch","model-unavailable","inference-error"].includes(failure)) return false;
    }
    return true;
  } catch(e) {
    log({...common,arm,error:worker ? "evaluation-harness-error" : "isolated-browser-startup-failure"});
    if(offline) console.error("Offline harness error:", stageLabel(e));
    return false;
  } finally {
    session?.dispose();
    await worker?.close();
    rmSync(home,{recursive:true,force:true,maxRetries:5});
  }
}
try {
  for (const arm of (["preflight","discovery"].includes(mode) ? ["baseline"] :
    [...order].map(c=>c==="A"?"baseline":candidate))) {
    if (!await trial(arm)) {process.exitCode=2;break}
    if (totalSeen>230000) {process.exitCode=3;break}
    if (!offline) await sleep(300);
  }
} finally {runtime?.dispose()}
