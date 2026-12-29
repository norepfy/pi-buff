import {prefix} from "../section-abc/arms.mjs";
const arms=["A","B","C"];
const miss="unlisted timing Q513";
async function matrix({worker,emit,meas},task,rows){
  const all={};
  for (const arm of arms){
    const rig=await worker(task,arm,AbortSignal.timeout(30000));
    all[arm]=[];
    try {
      for (const {args} of rows) {
        const r=await rig.call({name:"read_page",args});
        all[arm].push({...meas(r),text:r.text});
      }
    } finally {await rig.close()}
  }
  for (const [i,{label,args,expected,checkPlain}] of rows.entries()) {
    const [a,b,c]=arms.map(k=>all[k][i]);
    const active=b.activation==="B";
    const plain=checkPlain?all.A[i+1].text:null;
    const body=plain?.slice(plain.indexOf("\n")+1);
    const agrees=!a.activation && active===(c.activation==="C") &&
      (expected==null||active===expected) && !a.error && !b.error && !c.error &&
      [a,b,c].every(v=>!v.requests && String(v.replay)===String(a.replay));
    const safe=!active ? a.hash===b.hash&&a.hash===c.hash :
      !/Foreign 83|Neighbor rule: 75/.test(c.text) &&
      (!checkPlain || b.text.includes(prefix.B+body.length+" characters)") &&
        b.text.split("\n").filter(s=>!s.startsWith(prefix.B)).join("\n")===a.text &&
        c.text.startsWith(plain+"\n"+prefix.C) && !plain.includes("… offset=") &&
        (!args.url.startsWith("https://scope.test/")||plain.includes("Local 19")));
    emit({label,args,expected,pass:agrees&&safe,active,byArm:{a,b,c}});
  }
}
export async function extra(ctx) {
  const {tasks,guards}=ctx, rows=[];
  const add=(label,id,anchor,args,expected,checkPlain=false)=>{
    const url=tasks.find(t=>t.id===id).urls[0]+anchor;
    rows.push({label,args:{url,...args},expected,checkPlain});
    if(checkPlain)rows.push({label:label+"-plain",args:{url},expected:false});
  };
  const cases=[
        ["exact-miss","#exact",{match:"speed threshold"},true],
        ["exact-hit","#exact",{match:"Revision 19"},false],
        ["exact-partial","#exact",{match:["Revision 19","speed threshold"]},true],
        ["short-limit","#exact",{match:"speed threshold",limit:12},false],
        ["offset","#exact",{match:"speed threshold",offset:1},false],
        ["body","#exact",{match:"speed threshold",body:true},false],
        ["links","#exact",{match:"speed threshold",links:true},false],
        ["unanchored","",{match:"speed threshold"},false],
        ["stale","#gone",{match:"speed threshold"},false],
        ["duplicate","#dup",{match:"speed threshold"},false],
        ["shared-definition","#definition-a",{match:"speed threshold"},false],
      ];
      
  for(const [label,anchor,args,expected] of cases)add("held-"+label,"scopes",anchor,args,expected);
  for(const [id,anchor] of [["board","#n-271"],["observatory","#r-61"],["harbor","#dispatch-29"]]){
    add(id,id,anchor,{match:miss},false);
    add(id+"-body",id,anchor,{body:true,match:miss},false);
  }
  add("temp-cold","temp","#tempfile.NamedTemporaryFile",{match:["delete_on_close","Changed in version 3.12"]},null);
  add("temp-warm","temp","#tempfile.TemporaryDirectory",{match:["keep the directory on context manager exit","release when optional deletion was introduced"]},true,true);
  add("node-cold","node","#pathmatchesglobpath-pattern",{match:"stable"},null);
  add("node-warm","node","#pathformatpathobject",{match:miss},null,true);
  for (const {task:{id},expected} of guards){
    add(id,id,"#x",{match:miss},expected,true);
    add(id+"-partial",id,"#x",{match:["Local 19",miss]},expected,true);
    add(id+"-ordinary",id,"#x",{match:"Local 19"},expected?false:null);
  }
  return matrix(ctx,{id:"suite"},rows);
}
async function publicMatrix(ctx) {
  for (const task of ctx.selected) {
    const rows=[];
    for(const anchor of task.anchors){
      const url=task.urls[0]+"#"+anchor;
      for(const match of [miss,["the",miss]]){
        rows.push({label:task.id,args:{url,match},expected:null,checkPlain:true});
        rows.push({label:task.id+"-plain",args:{url},expected:false});
      }
    }
    await matrix(ctx,task,rows);
  }
}
export {publicMatrix as public};
