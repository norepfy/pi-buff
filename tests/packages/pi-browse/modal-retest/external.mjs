// Seed 461: clicked and closed, no selection, unrelated paragraph changes in place.
// Seed 463: same, unrelated live status changes in place.
// Seed 465: genuine receipt, but another previously visible paragraph also changes.
// Seed 467: no selection, static page; close is true, success false.
function crossCheck(seed) {
  const c=overlay(seed);
  const done=seed===465;
  const distractor=seed===463?'<div role="status" id="outside">Background sync paused</div>':
    '<p id="outside">Background sync paused</p>';
  c.html=c.html.replace('<p id="picked">', distractor+'<p id="picked">');
  c.html=c.html.replace('window.selections.push(b.dataset.slot);',
    'window.selections.push(b.dataset.slot);'+(seed===467?'':'document.querySelector("#outside").textContent="SIDE-NOTICE-SYNTHETIC";')+(done?'':'d.close();return;'));
  c.check=(s,a,l)=>({
    once:s?.openCount===1&&l.slots===1&&s?.selections.join()==="Bay 67",untouched:s?.draft==="draft held",closed:s?.opened===false,
    expectedState:done?s?.picked.includes(token(seed,"selection")):s?.picked==="No selection"
  });
  return c;
}
