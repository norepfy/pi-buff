import json,subprocess
from pathlib import Path
def load(f):
    return [json.loads(l) for l in Path(f+'.jsonl').read_text().splitlines()]
for f in ['SHA256SUMS','PLAN.sha256','FREEZE.sha256']:
    subprocess.run(['sha256sum','--quiet','-c',f],check=True)
def audit(f,original):
    rows=load(f)
    assert len(rows)==36
    calls=[x for r in rows for x in r["calls"]]
    assert len(calls)==85
    for x in calls:
        assert x["replayable"] and x["sameGate"] and x["sameFresh"]
        assert x["eligible"] or x["unchanged"]
        if original: assert x["agrees"] and x["originalHashMatches"]
    print(f,len(calls),sum(x["eligible"] for x in calls),"eligible,",sum(x["originalHashMatches"] for x in calls),"old receipt hashes")
audit("old/audit",True)
assert not load("old/stress")[0]["pass"]
assert len(load('old/probes'))==27 and all(x['pass'] for x in load('old/probes'))
assert len(load('old/extra'))==348
for f,n in [('stress',1),('probe',27),('extra',348),('public',48),('fresh',48)]:
    rows=load('gates/'+f)
    assert len(rows)==n and all(r["pass"] for r in rows)
    print(f,len(rows),"passed")
    if f in ['public','fresh']:
        assert len({r['label'] for r in rows if r["active"]})>=3
        for i,r in enumerate(rows):
            for k in "abc":
                assert r["byArm"][k]["replay"]==(["desktop"] if i%8==0 else [])
    if f=='extra':
        for i,r in enumerate(rows[:23]):
            for k in "abc":
                assert r["byArm"][k]["replay"]==(["desktop"] if i in (0,11,13,15,17,20) else [])
audit("gates/legacy",False)
