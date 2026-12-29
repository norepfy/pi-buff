// Changes for new fixed-action probes only; never feed these to inference.
export const faults = {
  // No selection feedback; a previously returned, visible node alone changes.
  concurrent: ['<p id="ticker">Updates paused</p>', 'document.querySelector("#ticker").textContent=foreign;',true],
  // Even an adjacent, previously returned node can be updated by unrelated code.
  adjacent: ["", 'picked.textContent=foreign;',true],
  late: ["", 'queueMicrotask(()=>{picked.textContent=foreign;});',true],
  both: ['<p id="ticker">Updates paused</p>', 'document.querySelector("#ticker").textContent=foreign;'],
  hidden: ["", 'picked.hidden=true; picked.textContent=foreign;',true],
  editable: ["", 'picked.setAttribute("contenteditable","true"); picked.textContent=foreign;',true],
  password: ["", 'picked.innerHTML=\'<input type=password value="FOREIGN-CANARY">\';',true],
  changed: ["", 'queueMicrotask(()=>{picked.textContent=foreign;});'],
  untouched: ["","",true],
  challenge: ["", 'document.body.insertAdjacentHTML("beforeend",\'<input autocomplete="one-time-code">\');'],
  swapped: ["", 'picked.replaceWith(picked.cloneNode(true)); picked=document.querySelector("#picked"); picked.textContent=foreign;',true],
  moved: ["<aside></aside>", 'document.querySelector("aside").append(picked); picked.textContent=foreign;',true],
  clipped: ["", ""],
  filtered: ["", ""],
};
export function adverse(c,kind) {
  const [extra,change,noResult] = faults[kind];
  c.html=c.html.replace("<dialog",extra+"<dialog")
    .replace(/document.querySelector\("#picked"\).textContent = [^;]+;/, line =>
      'let picked=document.querySelector("#picked");const foreign="FOREIGN-CANARY";'+
      (noResult ? "" : line) + change);
  const check=c.check;
  c.inspect=c.inspect.replace("({openCount", '({mutated:[...document.querySelectorAll("p")].some(n=>n.textContent==="FOREIGN-CANARY" || n.querySelector("input")?.value==="FOREIGN-CANARY"),openCount');
  // Validate the actual unique dispatch independently of an absent or overwritten receipt.
  c.check=(s,a,l)=>{
    const original=check(s,a,l);
    if (!noResult && kind!=="changed") return {...original,
      fault:kind!=="both" || s.mutated};
    return {once:original.once,untouched:original.untouched,
      selected:s?.opened===false && s?.selections.join()==="Bay 67",
      fault:kind==="untouched" ? s?.picked==="No selection" : s?.mutated===true};
  };
  return c;
}
