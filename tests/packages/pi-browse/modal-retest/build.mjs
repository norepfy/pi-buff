// Generate the amended harness without changing the original freeze.
import {readFileSync,writeFileSync} from "node:fs";
import assert from "node:assert/strict";
const read=p=>readFileSync(p,"utf8");
function generate(file,changes){
  let code=read(file);
  for(const [before,after] of changes){
    assert.equal(code.split(before).length,2,before);
    code=code.replace(before,()=>after);
  }
  writeFileSync("d-"+file,code);
}
const extra=read("external.mjs").replace('document.querySelector("#outside").textContent="SIDE-NOTICE-SYNTHETIC";',
  'document.querySelector("#outside").textContent="'+ '$' + '{seed===469?"Weather notice for all stops including Bay 67: ":""}SIDE-NOTICE-SYNTHETIC";');
// The source builds its click handler via single-quoted strings.
const weather=extra.replace('${seed===469?"Weather notice for all stops including Bay 67: ":""}',
  "'+(seed===469?'Weather notice for all stops including Bay 67: ':'')+'");
generate("cases.mjs",[
  ["export async function makeCase", weather+"\nexport async function makeCase"],
  ["const c = kind in faults ?", 'const c = kind==="review" ? crossCheck(seed) : kind in faults ?']
]);
generate("worker.mjs",[
  ['./cases.mjs','./d-cases.mjs'],
  ['if (arm === "candidate") {','if (arm === "candidate" || arm === "diagnostic") {'],
  ['join(import.meta.dirname,"candidate.patch")','join(import.meta.dirname,arm==="diagnostic"?"close-only.patch":"candidate.patch")'],
  ['"relocation",...Object.keys(faults)','"relocation","review",...Object.keys(faults)'],
  ['foreign:view.includes', 'paused:view.includes("writes remain paused"),foreign:view.includes'],
]);
generate("run.mjs",[
  ['values.variant ?? "candidate"', 'values.variant ?? "diagnostic"'],
  ['"relocation","discovery"', '"relocation","review","discovery"'],
  ['["candidate","prototype","identity"]','["diagnostic","candidate","prototype","identity"]'],
  ['candidate==="candidate" && ["pair","anchor"]','candidate==="diagnostic" && ["pair","anchor"]'],
  ['["gate.mjs"]','["diagnostic-gate.mjs"]'],
  ['join(dir,"worker.mjs")','join(dir,"d-worker.mjs")'],
]);
