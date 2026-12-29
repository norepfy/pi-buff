"""Extend the frozen replay-only mode with post-trajectory no-filter reads.
Actual trajectory calls always run first so these checks cannot warm them.
"""
from pathlib import Path
import subprocess, tempfile, os
runner=Path('run.mjs').read_text()
runner=runner[:runner.index('async function run(')]+runner[runner.index('async function audit()'):]
runner=runner.replace('...(arm===sample.arm?{reviewEvidence:snippet(task.id,scrub(r.text))}:{})','text:r.text')
runner=runner.replace('      } finally {await rig.close();}', '''        if(arm==="A") {
          for(const [i,c] of sample.calls.entries()) {
            if (!results.A[i] || !c.args.match) continue;
            const {match,...args}=c.args;
            const plain=await rig.call({name:c.name,args});
            results.A[i].plain=plain.text;
            results.A[i].probeFetches=plain.replay.length;
          }
        }
      } finally {await rig.close();}''')
runner=runner.replace('reviewEvidence:original.hash===c.hash?original.reviewEvidence:undefined,','''
        agreementWithUnfiltered: !eligible ? null :
          !!A.plain && !A.plain.includes("… offset=") &&
          B.text===A.text+"\\n"+prefix.B+A.plain.slice(A.plain.indexOf("\\n")+1).length+" characters). Omit match to read it." &&
          C.text.startsWith(A.plain+"\\n"+prefix.C),
        evidenceHash:eligible&&A.plain?hash(A.plain):null,
        plainProbeFetches:eligible?A.probeFetches:null,
        originalReplay:JSON.stringify(original.replay)===JSON.stringify(c.replay),
        requests:A.requests+B.requests+C.requests,
''')
runner=runner.replace('await (mode==="model"?modelRuns():mode==="audit"?audit():probe());','await audit();')
assert 'agreementWithUnfiltered' in runner and 'plain=await rig' in runner and 'modelRuns' not in runner
with tempfile.NamedTemporaryFile(mode='w',dir='.',prefix='.isolated-',suffix='.mjs') as f:
    f.write(runner)
    f.flush()
    for block in ['original','fresh']:
        path=Path('evaluation')/(block+'.jsonl')
        if not path.exists(): continue
        flags=['--fresh'] if block=='fresh' else []
        with (path.parent/(block+'-audit.jsonl')).open('x') as out:
            subprocess.run(['node',f.name,'audit',path,*flags],stdout=out,env={'PATH':os.environ['PATH']},check=True)
