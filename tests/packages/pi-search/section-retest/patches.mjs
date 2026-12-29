import {readFileSync,writeFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {semanticABC,pageABC} from "./arms.mjs";
for(const arm of ["B","C"]){
 let diff="";
 for (const [name,f] of [["semantic",semanticABC],["page",pageABC]]) {
   const rel="src/"+name+".mjs", file="../../../../packages/pi-search/"+rel;
   const data=f(readFileSync(file,"utf8"),arm);
   const out=spawnSync("diff",["-u","--label","a/"+rel,"--label","b/"+rel,file,"-"],{input:data,encoding:"utf8"});
   if(out.status!==1) throw Error("diff failed");
   diff+=out.stdout;
 }
 writeFileSync(arm+".patch",diff);
}
