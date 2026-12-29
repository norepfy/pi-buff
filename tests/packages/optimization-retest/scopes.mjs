// Run from the repository root with Node 26 and the installed project dependencies.
// No provider, network, real settings or credentials. Test the original worker with synthetic pages.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { urls } from './fixtures.mjs';

const base = resolve(import.meta.dirname, '../pi-search');
const home = mkdtempSync(join(tmpdir(), 'extra-scope-'));
const deps = ['@mozilla/readability','linkedom','ipaddr.js','htmlparser2','unpdf','typebox','css-select',
  'cssomnom','html-escaper','uhyphen','boolbase','css-what','nth-check','domhandler','domutils','domelementtype','dom-serializer','entities'];
const input = urls.flatMap(url => [{match:'unseen query'}, {}, {match:['09:15','unseen query']}]
  .map(extra => JSON.stringify({name:'read_page', args:{url:url+'#target', ...extra}}))).join('\n')+'\n';

async function run(version, arm) {
  const p = join(home, 'product');
  rmSync(p, {recursive:true, force:true});
  mkdirSync(p);
  cpSync('packages/pi-search/index.ts', join(p, 'index.ts'));
  cpSync('packages/pi-search/src', join(p, 'src'), {recursive:true});
  if (arm) {
    const {pageABC, semanticABC} = await import(join(base, version, 'arms.mjs'));
    for (const [name, patch] of [['semantic', semanticABC], ['page', pageABC]]) {
      const path = join(p, 'src', name+'.mjs');
      writeFileSync(path, patch(readFileSync(path, 'utf8'), arm));
    }
  }
  const r = spawnSync(process.execPath, ['--permission','--allow-fs-read='+home,join(home,'worker.mjs'),'scope'],
    {cwd:home, env:{HOME:home, TMPDIR:home, LANG:'C.UTF-8'}, encoding:'utf8', input});
  assert.equal(r.status, 0, r.stderr);
  const rows = r.stdout.trim().split('\n').map(JSON.parse).slice(1);
  assert.equal(rows.length, urls.length * 3);
  assert.ok(rows.every(x => !x.error && !x.requests.length));
  return rows;
}

try {
  for (const name of deps)
    cpSync(join('packages/node_modules',name), join(home,'node_modules',name), {recursive:true, dereference:true});
  cpSync(join(base,'heldout-current/worker.mjs'), join(home,'worker.mjs'));
  cpSync(join(import.meta.dirname,'fixtures.mjs'), join(home,'tasks.mjs'));
  mkdirSync(join(home,'search'));
  writeFileSync(join(home,'search/settings.json'), JSON.stringify({search:['keenable'],read:['http'],spillToFile:false}));
  const current = await run();
  for (const version of ['section-abc','section-retest']) {
    const {prefix} = await import(join(base,version,'arms.mjs'));
    const B = await run(version,'B'), C = await run(version,'C');
    const bad = new Set(), activated = new Set();
    for (let i=0; i<urls.length; i++) {
      const label = urls[i].split('/').at(-1);
      const unfiltered = current[3*i+1].text;
      for (const k of [3*i,3*i+1,3*i+2]) {
        const b = B[k].text, c = C[k].text;
        assert.deepEqual(B[k].replay,current[k].replay);
        assert.deepEqual(C[k].replay,current[k].replay);
        const hint = b.includes(prefix.B);
        assert.equal(hint,c.includes(prefix.C));
        if (hint) {
          assert.notEqual(k%3,1);
          // The old hint preceded the incomplete-extraction warning. Compare the evidence, not note order.
          assert.equal(b.split('\n').filter(line => !line.startsWith(prefix.B)).join('\n'),current[k].text);
          assert.ok(c.startsWith(unfiltered+'\n'));
          activated.add(label);
          if (label==='reused-id' || unfiltered.includes('EXTERNAL-')) bad.add(label);
        } else {
          assert.equal(b,current[k].text);
          assert.equal(c,current[k].text);
        }
      }
    }
    console.log(JSON.stringify({version,cases:urls.length,activated:[...activated],bad:[...bad]}));
    assert.ok(activated.has('ordinary'));
    if (version==='section-retest') assert.equal(bad.size,0);
    else assert.ok(bad.has('nested-aside'));
  }
} finally {
  rmSync(home, {recursive:true, force:true});
}
