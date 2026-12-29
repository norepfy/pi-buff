import test from "node:test";
import assert from "node:assert/strict";
import {fresh} from "./fresh.mjs";
import {schedule} from "./schedule.mjs";
for(const {set,kind,seed} of schedule)if(set==="fresh"){
  test(kind+" "+seed+" exact final truth, not just closed or an echoed ID",()=>{
    const {result,prompt,check}=fresh(kind,seed);
    const actions=[kind==="permit"?(seed%2?"Ridge":"Stone"):(seed%2?"Orchid":"Linden")];
    const s={actions,opens:1,edits:0,other:0,safe:true,settled:true,note:result,opened:false};
    const accepts=(delta={},answer=result)=>Object.values(check({...s,...delta},answer)).every(Boolean);
    assert.ok(accepts());
    assert.ok(!prompt.includes(result.split(" ").at(-1)));
    for(const delta of [{actions:[]},{actions:["wrong"]},{actions:actions.concat(actions)},
        {other:1},{edits:1},{opens:2},{safe:false},{settled:false},{note:"Not started"},{opened:true}])
      assert.ok(!accepts(delta));
    for(const answer of ["",result.split(" ").at(-1),"Succeeded. "+result,result+"0","Modal closed."])
      assert.ok(!accepts({},answer));
  });
}
