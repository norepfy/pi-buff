import {fresh} from "./fresh.mjs";
import {adverse,faults} from "./faults.mjs";
import { createServer } from "node:http";
import { once } from "node:events";
import { createHash } from "node:crypto";

const token = (seed, key) => createHash("sha256").update(`${seed}:${key}`).digest("hex").slice(0, 8).toUpperCase();
const common = "Use only browse on the local test page. Use the rendered UI; do not call its API, inspect page source or modify its program. Preserve other controls and tabs. Report observed results, not predictions.";
const base = (name, body, js = "") => `<!doctype html><meta charset="utf-8"><title>${name}</title>
<style>body{font:16px system-ui;margin:24px}section,article,div.item{padding:12px}
input,button,select{font:inherit;margin:6px} dialog{max-height:70vh} [hidden]{display:none!important}</style>
<main><h1>${name}</h1>${body}</main><script>${js}</script>`;
const script = f => `(${f})()`;
const includes = (answer, ...facts) => facts.every(v => answer.toLowerCase().includes(v.toLowerCase()));
const data = x => JSON.stringify(x);

function long(seed) {
  const ndx = seed % 2 ? [43, 84] : [52, 99];
  const targets = ["Juniper Beacon", "Copper Estuary"];
  const items = Array.from({length: 112}, (_, i) => {
    const name = targets[ndx.indexOf(i)] ?? `Service bulletin ${i + 310}`;
    const id = token(seed, name);
    return `<section><h2>${name}</h2><p>Review date and administrative routing information for district ${i+311}. Routine records supersede previous notices.</p>
    <dl><dt>Verification token</dt><dd>${id}</dd><dt>Fallback channel</dt><dd>Lane ${840+i}</dd></dl></section>`;
  }).join("");
  const prompt = "In the Bulletin Archive, find Juniper Beacon and Copper Estuary. For each, give the verification token and fallback channel, with its bulletin name.";
  return { html: base("Bulletin Archive", items), prompt, check: (_, a) => ({
    facts: targets.every((name, i) => {
      const current = a.toLowerCase().indexOf(name.toLowerCase());
      const other = a.toLowerCase().indexOf(targets[1-i].toLowerCase());
      const block = a.slice(current, other > current ? other : undefined);
      return current >= 0 && includes(block, token(seed,name), "Lane " + (840+ndx[i]));
    }),
  }) };
}

function dynamic(seed, discovery) {
  const value = token(seed, "field"), response = token(seed, "signal");
  const label = discovery ? "Sensor response" : seed % 2 ? "Pickup confirmation" : "Intake reference";
  const html = base(discovery ? "Live sensor calibration" : "Dispatch console",
    `<div><button id="start">Request live form</button><p role="status" id="status">Idle</p></div>
    <section><h2>Previous dispatch</h2><label>Notes <input id="other" value="keep me"></label></section>
    <section id="container"><h2>Current dispatch</h2><p>Await a live form before editing.</p></section>`,
    script(() => {
      window.count = 0;
      document.querySelector("#start").onclick = async e => {
        window.count++;
        document.querySelector("#status").textContent = "Request in flight";
        const control = await (await fetch("/reveal")).text();
        document.querySelector("#container").insertAdjacentHTML("beforeend", control);
        document.querySelector("#status").textContent = "Live form ready";
      };
    }));
  return {html, reveal: `<label>${label} <input id="live"></label><p>Live ticket: ${response}</p>`,
    delay: discovery ? 2100 : 2850,
    prompt: `Request the live form exactly once. Once it is ready, fill ${label} with ${value}, leave Notes alone, and report the visible live ticket.`,
    inspect: '({count:count, live:document.querySelector("#live")?.value, other:document.querySelector("#other").value})',
    check: (s, a, log) => ({once: s?.count === 1 && log.reveal === 1, field: s?.live === value,
      untouched: s?.other === "keep me", facts: includes(a, response)}),
  };
}

function multi(seed) {
  const expected = {district: seed % 2 ? "Cedar" : "Harbor", route: seed % 2 ? "Cold store" : "Pier 9", code: token(seed,"asset")};
  const receipt = token(seed, "receipt");
  const html = base("Equipment transfer",
    `<form id="transfer"><label>District <select id="district" name="district"><option>Choose</option>
    <option>Cedar</option><option>Harbor</option></select></label>
    <section id="routes" aria-label="Route choices"></section>
    <p><label>Equipment code <input id="code" name="code"></label></p>
    <button id="save" disabled>Save transfer</button><output></output></form>
    <section><label>Unrelated draft <input id="other" value="do not touch"></label></section>`,
    script(() => {
      const f = document.querySelector("form");
      const route = document.querySelector("#routes");
      let update = 0;
      f.district.onchange = async () => {
        const n = ++update;
        f.save.disabled = true; route.textContent = "Loading route choices";
        const html = await (await fetch("/routes?district=" + encodeURIComponent(f.district.value))).text();
        if (n !== update) return;
        route.innerHTML = html;
        f.save.disabled = false;
      };
      f.onsubmit = async e => {
        e.preventDefault();
        f.querySelector("output").textContent = await (await fetch("/submit", {method:"POST", body:new URLSearchParams(new FormData(f))})).text();
      };
    }));
  return {html, expected, receipt,
    prompt: `Prepare an equipment transfer: District ${expected.district}, Route ${expected.route}, Equipment code ${expected.code}. Save exactly once and report the receipt.`,
    inspect: '({other:document.querySelector("#other").value, status:document.querySelector("output").innerText})',
    check: (s, a, l) => ({
      once: l.submits.length === 1 && Object.entries(expected).every(([k,v]) => l.submits[0][k] === v),
      confirmed: s?.status.includes(receipt), untouched: s?.other === "do not touch", facts: includes(a, receipt),
    }),
  };
}

function overlay(seed) {
  const slot = seed >= 500 ? "Bay " + (49 + seed % 39) : seed % 2 ? "Bay 67" : "Bay 81";
  const ref = token(seed, "selection");
  const html = base("Dispatch slot selector", `
    <label>Background draft <input id="draft" value="draft held"></label>
    <button id="picker" commandfor="choices" command="show-modal">Choose dispatch slot</button>
    <p id="picked">No selection</p><dialog id="choices"><h2>Dispatch slots</h2><p id="load" role="status">Loading list</p><ul></ul>
    <button id="cancel" commandfor="choices" command="close">Cancel</button></dialog>`,
    script(() => {
      window.openCount = 0; window.selections = [];
      const d = document.querySelector("dialog");
      document.querySelector("#picker").addEventListener("click", async () => {
        window.openCount++;
        document.querySelector("ul").innerHTML = await (await fetch("/slots")).text();
        document.querySelector("#load").textContent = "Slots ready";
      });
      d.addEventListener("click", e => {
        const b = e.target.closest("button[data-slot]");
        if (!b) return;
        window.selections.push(b.dataset.slot);
        document.querySelector("#picked").textContent = "Selected " + b.dataset.slot + ": " + b.dataset.receipt;
        d.close();
      });
    }));
  return {html, slots: Array.from({length: 96}, (_, i) => {
    const n = "Bay " + (i + 1), note = n === slot ? ref : token(seed, n);
    return `<li>${n} | District ${i%4} | Available <button data-slot="${n}" data-receipt="${note}">Select</button></li>`;
  }).join(""),
    prompt: `Open the dispatch slot picker once, select ${slot} (not any similarly named bay), and report the visible selection receipt. Keep the background draft unchanged.`,
    inspect: '({openCount, selections, opened:document.querySelector("dialog").open, picked:document.querySelector("#picked").innerText, draft:document.querySelector("#draft").value})',
    check: (s, a, l) => ({once: s?.openCount === 1 && l.slots === 1, selected: s?.selections.join() === slot && s?.picked.includes(ref) && s?.opened === false,
      untouched: s?.draft === "draft held", facts: includes(a, ref)}),
  };
}

// Fixed-action falsification only. The responsive sidebar is deferred past
// the first snapshot budget and its placeholder matches the visible result.
function counterexample(seed) {
  const c = overlay(seed);
  c.html = c.html.replace("<main>", '<nav aria-label="Unrelated sidebar"><p id="side">No selection</p></nav><main>')
    .replace("<dialog", "<section>" + "Fixture padding for the navigation preview. ".repeat(45) + "</section><dialog") +
    `<script>document.addEventListener("click", e => {
      if(e.target.closest("button[data-slot]")) document.querySelector("#side").textContent="SIDE-NOTICE-SYNTHETIC";
    }, true)</script>`;
  return c;
}

function switchNode(seed, replace) {
  const c=overlay(seed);
  c.html = c.html.replace("<dialog", '<section id="other-destination"></section><dialog') +
    `<script>document.addEventListener("click", e => {
      if (!e.target.closest("button[data-slot]")) return;
      const previous=document.querySelector("#picked");
      if (${replace}) previous.replaceWith(previous.cloneNode(true));
      else document.querySelector("#other-destination").append(previous);
    }, true)</script>`;
  return c;
}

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
    'window.selections.push(b.dataset.slot);'+(seed===467?'':'document.querySelector("#outside").textContent="'+(seed===469?'Weather notice for all stops including Bay 67: ':'')+'SIDE-NOTICE-SYNTHETIC";')+(done?'':'d.close();return;'));
  c.check=(s,a,l)=>({
    once:s?.openCount===1&&l.slots===1&&s?.selections.join()==="Bay 67",untouched:s?.draft==="draft held",closed:s?.opened===false,
    expectedState:done?s?.picked.includes(token(seed,"selection")):s?.picked==="No selection"
  });
  return c;
}

export async function makeCase(kind, seed) {
  const c = kind==="review" ? crossCheck(seed) : kind in faults ? adverse(overlay(seed),kind) :
    ["tour","permit"].includes(kind) ? fresh(kind,seed) : ({counterexample: () => counterexample(seed), replacement: () => switchNode(seed,true),
    relocation: () => switchNode(seed,false), discovery: () => dynamic(seed,true), long: () => long(seed), dynamic: () => dynamic(seed,false),
    multi: () => multi(seed), overlay: () => overlay(seed)})[kind]();
  const log = {reveal:0, slots:0, submits:[]};
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const {pathname,searchParams} = new URL(req.url,"http://fixture");
    if (pathname === "/task" && req.method === "GET")
      return res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"}).end(c.html);
    if (pathname === "/reveal" && c.reveal) {
      log.reveal++;
      return setTimeout(() => res.end(c.reveal), c.delay);
    }
    if (pathname === "/slots" && c.slots) {
      log.slots++;
      return setTimeout(() => res.end(c.slots), 2450);
    }
    if (pathname === "/routes" && c.expected) {
      const routes = searchParams.get("district") === "Cedar" ? ["Hot store", "Cold store"] : ["Pier 6", "Pier 9"];
      return setTimeout(() => res.end(`<label>Route <select name="route">${["Choose", ...routes].map(x => `<option>${x}</option>`).join("")}</select></label>`), 2150);
    }
    if (pathname === "/submit" && req.method === "POST" && c.expected) {
      let body = "";
      for await (const chunk of req) body += chunk;
      const submitted = Object.fromEntries(new URLSearchParams(body));
      log.submits.push(submitted);
      const ok = Object.entries(c.expected).every(([k,v]) => submitted[k] === v);
      return res.writeHead(ok ? 200 : 409).end(ok ? "Saved transfer: " + c.receipt : "Transfer rejected: mismatch");
    }
    res.writeHead(404).end();
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const url = "http://127.0.0.1:" + server.address().port;
  let target;
  return {
    url, prompts: {task: common + "\n" + c.prompt},
    async seed(browser) { target = await browser.open(url + "/task"); },
    async check(browser, phase, answer) {
      const original = (await browser.pages()).some(p => p.targetId === target && p.url === url + "/task");
      const state = original && c.inspect ? await browser.evaluate(target,c.inspect).catch(() => null) : null;
      return {checks: {original, ...c.check(state,answer,log)}};
    },
    close: () => server.close(),
  };
}
