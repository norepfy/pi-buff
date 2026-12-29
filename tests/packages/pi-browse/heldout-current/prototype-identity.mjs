// Safety-only follow-up to prototype.mjs, applied to a disposable source copy.
import assert from "node:assert/strict";
import { readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { patch as firstPrototype } from "./prototype.mjs";

export function patch(source) {
  firstPrototype(source);
  const path=join(source,"chrome/page.js");
  let js=readFileSync(path,"utf8");
  function replace(before,after) {
    assert.equal(js.split(before).length,2,"Frozen prototype anchor differs");
    js=js.replace(before,after);
  }
  const start=js.indexOf('      const lines = text.split(');
  const end=js.indexOf('      const previous = state.modalLeaves',start);
  assert.ok(start>=0 && end>start);
  replace(js.slice(start,end),"");
  replace('    const rememberLeaves = text => {',
`    // Retain identity and placement, not a lookup by text or ID. A relocated
    // or slotted node and a same-ID replacement must not inherit provenance.
    const placement = node => {
      if (node.getRootNode()!==document) return;
      const result=[];
      for (; node; node=node.parentElement) {
        if (node.assignedSlot || result.length>=16) return;
        result.push(new WeakRef(node));
      }
      return result;
    };
    const samePlacement = (node, path) => !!path && node.getRootNode()===document &&
      path.every(part => {
        if (!node || node.assignedSlot || node!==part.deref()) return false;
        node=node.parentElement;
        return true;
      }) && !node;
    const rememberLeaves = leaves => {`);
  replace('    /** @param {Control} [anchor]',
`    let returnedLeaves;
    /** @param {Control} [anchor]`);
  replace('      const lines = [], feedback = [];',
`      const lines = [], feedback = [];
      const trackLeaves = reading && op==="see" && !needle && !offset && !cmd.checkRef &&
        !modal(document) && !covered && cmd.recoveryPrefix===undefined;
      const lineLeaves=new Map(), feedbackLeaves=new Map();
      const recordLeaf = (node,value,index,positions) => {
        if (positions.size<32 && value && value.length<=180 && eligibleLeaf(node))
          positions.set(index,{node,value});
      };`);
  replace('          if (message && matches(message)) feedback.push(message);',
`          if (message && matches(message)) {
            if(trackLeaves) recordLeaf(el,message,feedback.length,feedbackLeaves);
            feedback.push(message);
          }`);
  replace('        if (block) flush();\n        if (overview && block',
`        if (block) flush();
        if (trackLeaves && block && lines.length===before+1 && eligibleLeaf(el) &&
            lines[before]===clean(el.innerText)) recordLeaf(el,lines[before],before,lineLeaves);
        if (overview && block`);
  replace('      return feedback.concat(lines).join("\\n");',
`      const rendered = feedback.concat(lines);
      if (trackLeaves) {
        returnedLeaves=[];
        // These offsets refer to the exact assembled string, after feedback
        // precedence and any dense-preview truncation, not to innerText.
        for (let i=0, pos=0; i<rendered.length && returnedLeaves.length<8; i++) {
          const end=pos+rendered[i].length;
          if (end>sliceEnd) break;
          const leaf=i<feedback.length ? feedbackLeaves.get(i) : lineLeaves.get(i-feedback.length);
          if (leaf) {
            const path=placement(leaf.node);
            if (path) returnedLeaves.push({node:path[0],path,value:leaf.value});
          }
          pos=end+1;
        }
      }
      return rendered.join("\\n");`);
  replace('      if (!stopped && op==="see" && !cmd.prose && !needle && !offset && !modal(document) &&\n          !covered && cmd.recoveryPrefix===undefined) rememberLeaves(all.slice(0,end)+(end>=all.length?"\\n":""));',
    '      if (!stopped && returnedLeaves) rememberLeaves(returnedLeaves);');
  replace('seen.leaves.filter(({node,value})=>{','seen.leaves.filter(({node,path,value})=>{');
  replace('return leaf && eligibleLeaf(leaf) && clean(leaf.innerText)===value;',
    'return leaf && eligibleLeaf(leaf) && samePlacement(leaf,path) && clean(leaf.innerText)===value;');
  replace('          for (const {node:weak,value} of closing.leaves) {',
`          const changes=[];
          for (const {node:weak,path,value} of closing.leaves) {`);
  replace('            if (!node || !eligibleLeaf(node) || !inScope(node)) continue;',
    '            if (!node || !eligibleLeaf(node) || !samePlacement(node,path) || !inScope(node)) continue;');
  replace('              parts.push("Changed visible text (cause unknown): " + current);\n          }',
`              changes.push(current);
          }
          // Multiple observed changes provide no single conservative hint.
          if (changes.length===1) parts.push("Changed visible text (cause unknown): " + changes[0]);`);
  writeFileSync(path,js);
}
