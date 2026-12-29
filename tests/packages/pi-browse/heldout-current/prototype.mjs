// Experimental browser-only patch. Never edits the installed product or
// changes dispatch, tool schema, restrictions or the write-reconciliation gate.
import assert from "node:assert/strict";
import { readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";

export function patch(source) {
  const path=join(source,"chrome/page.js");
  let js=readFileSync(path,"utf8");
  function replace(before,after) {
    assert.equal(js.split(before).length,2,"Prototype anchor differs from the frozen product");
    js=js.replace(before,after);
  }
  replace('    const halt = "STOP:', `    // Only retain small text leaves actually shown in a preceding plain
    // see of this document. No inputs, hidden DOM, new nodes or fresh refs.
    const leafSelector = "p[id],[role=status][id]";
    const eligibleLeaf = node => connected(node) && visible(node) &&
      node.ownerDocument === document && node.matches(leafSelector) &&
      !node.childElementCount && !node.closest("form,dialog,[popover],[contenteditable],[aria-hidden=true],details");
    const rememberLeaves = text => {
      const lines = text.split("\\n");
      // The trailing fragment might be truncated by the preview limit.
      lines.pop();
      const leaves = [];
      const elements = document.querySelectorAll(leafSelector);
      if (elements.length > 80) return;
      for (const node of elements) {
        if (!eligibleLeaf(node)) continue;
        const value = clean(node.innerText);
        if (value && value.length <= 180 && lines.filter(line => line === value).length === 1 &&
            !leaves.some(leaf => leaf.value === value))
          leaves.push({node:new WeakRef(node),value});
        if (leaves.length >= 8) break;
      }
      const previous = state.modalLeaves ??= new Map();
      previous.delete(session);
      if (previous.size >= 8) previous.delete(previous.keys().next().value);
      previous.set(session, {leaves, until:Date.now()+45000});
    };
    const halt = "STOP:`);
  replace('      const entry = anchor && cmd.checkRef === ref && !needle && !offset ? nodes.get(anchor) : undefined;',
`      const entry = anchor && cmd.checkRef === ref && !needle && !offset ? nodes.get(anchor) : undefined;
      // A modal's control becomes unobservable once it closes. Report only
      // the exact same document's prior visible leaves that changed during
      // this acknowledged action. Do not authorize new writes from them.
      const closing = state.modalReadback;
      if (op === "near" && closing?.session === session && closing.ref === ref &&
          cmd.checkRef === ref && !needle && !offset) {
        delete state.modalReadback;
        const panel = closing.panel.deref();
        if (Date.now() <= closing.until && samePage() && panel && connected(panel) &&
            !panel.open && !modal(document) && !covered) {
          const parts = ["Modal closed. Verify page state; do not repeat the click."];
          for (const {node:weak,value} of closing.leaves) {
            const node=weak.deref();
            if (!node || !eligibleLeaf(node) || !inScope(node)) continue;
            const current=clean(node.innerText);
            if (current && current!==value && current.length<=180)
              parts.push("Changed visible text (cause unknown): " + current);
          }
          return {text:parts.join("\\n").slice(0,limit), checked:false, stopped:false, complete:false};
        }
      }`);
  replace('      const stopped = blocked || (!!cmd.recoveryPrefix && scanGuards());',
`      const stopped = blocked || (!!cmd.recoveryPrefix && scanGuards());
      if (!stopped && op==="see" && !cmd.prose && !needle && !offset && !modal(document) &&
          !covered && cmd.recoveryPrefix===undefined) rememberLeaves(all.slice(0,end)+(end>=all.length?"\\n":""));`);
  replace('      watchDisclosure(el,entry);',
`      watchDisclosure(el,entry);
      delete state.modalReadback;
      const openPanel = el.ownerDocument===document && modal(document);
      if (openPanel && openPanel.contains(el)) {
        const seen=state.modalLeaves?.get(session);
        const leaves=seen && Date.now()<=seen.until ? seen.leaves.filter(({node,value})=>{
          const leaf=node.deref();
          return leaf && eligibleLeaf(leaf) && clean(leaf.innerText)===value;
        }) : [];
        state.modalReadback={session,ref,panel:new WeakRef(openPanel),leaves,until:Date.now()+2500};
      }`);
  writeFileSync(path,js);
}
