"""Aggregate recorded usage and manual review, never infer success from text."""
import json,sys,itertools
from pathlib import Path
root=Path(sys.argv[1]) if len(sys.argv)>1 else Path("evaluation")
key=lambda x:f"{x['id']}/{x['round']}/{x['arm']}"
def read(p):
    return [json.loads(l) for l in p.read_text().splitlines() if l.strip()]
def divide(x,y): return round(x/y,3) if y else None
def pack(rows,stage=None):
    calls=[c for r in rows for c in r['calls'] if stage is None or c['stage']==stage]
    attempts=[a for r in rows for a in r['attempts'] if stage is None or a['stage']==stage]
    eligible=[r['id'] for r in rows for c in r['audit'] if c.get('eligible') and (stage is None or c['stage']==stage)]
    used={k:sum(a["usage"][k] for a in attempts if a.get("usage")) for k in ("input","cacheRead","cacheWrite","output")}
    total=sum(used.values())
    ok=sum((r['mark']=='++' and not r['failure']) if stage is None else r['mark'][stage-1]=='+' for r in rows)
    wrong=sum(r['mark'].count("!") if stage is None else r['mark'][stage-1]=='!' for r in rows)
    missing=sum(a['usage'] is None for a in attempts)
    return dict(n=len(rows),success=ok,wrong=wrong,**used,tokens=total,unknown=missing,
        perSuccess=divide(total,ok),newPerSuccess=divide(used['input']+used['output'],ok),
        attempts=len(attempts),requests=sum(a['requests'] for a in attempts),
        retries=sum(a.get("error")=="transient" and any(other["stage"]==a['stage'] for other in r['attempts'][i+1:]) for r in rows for i,a in enumerate(r['attempts']) if not stage or a["stage"]==stage),
        inferenceMs=sum(a['ms'] for a in attempts),toolMs=sum(c['ms'] for c in calls),
        wallMs=sum(r['ms'] for r in rows) if stage is None else None,
        calls=len(calls),toolErrors=sum(c['error'] for c in calls),http=sum(c['requests'] for c in calls),
        fresh=sum(len(c['replay']) for c in calls),eligible=eligible,activated=sum(bool(c['activation']) for c in calls),
        failures={key(r):r['failure'] for r in rows if r['failure']})
def small(p):return {k:p[k] for k in ['n','success','wrong','perSuccess','tokens','requests','calls','fresh','activated']}
def compare(rows,ids):
    out={}
    byarm={a:[r for r in rows if r["arm"]==a] for a in "ABC"}
    for a,rs in byarm.items():
        out[a]={"all":pack(rs),"cold":pack(rs,1),"warm":pack(rs,2),
                "rounds":[small(pack([r for r in rs if r['round']==i])) for i in [1,2]],
                "document":{d:small(pack([r for r in rs if r["id"]==d])) for d in ids},
                "leaveOut":{d:pack([r for r in rs if r["id"]!=d])['perSuccess'] for d in ids}}
        if a=="A":continue
        pairs=[(x,y) for x,y in zip(byarm["A"],rs) if not any(c.get('eligible') for s in [x,y] for c in s['audit'])]
        out[a]["never"]={"pairs":[key(x)[:-2] for x,_ in pairs],"A":small(pack([x for x,y in pairs])),a:small(pack([y for x,y in pairs]))}
        x,y=out["A"],out[a]
        m,n=x["all"],y["all"]
        y["numericChecks"]={
            "noMissingUsage":not (m["unknown"] or n["unknown"]),
            "zeroWrong":not n["wrong"],"success":n['success']>=m['success'],
            "lower":bool(n['perSuccess'] and m['perSuccess'] and n['perSuccess']<m['perSuccess']),
            "exposed":len(set(n['eligible']))>=3,
            "leaveOut":all(y['leaveOut'][d] and x['leaveOut'][d] and y['leaveOut'][d]<x['leaveOut'][d] for d in ids),
            "fresh":n['fresh']<=m['fresh'] and y['warm']['fresh']<=x['warm']['fresh'],
            "neverCalls":y['never'][a]['calls']<=y['never']['A']['calls']}
    return out
def one(s):
    ids=("mdn sqlite debian django git go" if s=="original" else "stats java ruby postgres rust w3").split()
    rows=read(root/(s+'.jsonl'))
    audits=read(root/(s+'-audit.jsonl'))
    assert len(rows)==len(audits)==36
    reviews={}
    for l in (root/(s+'.tsv')).read_text().splitlines():
        if l and not l.startswith('#'):
            k,mark,*_=l.split()
            assert k not in reviews and len(mark)==2 and set(mark)<=set('+-!')
            reviews[k]=mark
    assert len(reviews)==36
    order=list(zip(ids,["ABC","ACB","BAC","BCA","CAB","CBA"]))
    template=[(d,a,i+1,r) for r in [1,2] for d,o in (order if r==1 else order[::-1]) for i,a in enumerate(o if r==1 else o[::-1])]
    bad=[]
    for x,z,seq in zip(rows,audits,template):
        assert (x['id'],x['arm'],x['position'],x['round'])==seq
        assert key(x)==key(z) and x['model']=={'provider':'openai-codex','id':'gpt-6.2-sol'}
        x["mark"]=reviews[key(x)]
        x["audit"]=z["calls"]
        assert len(x["audit"])==len(x["calls"])<=7 and len(x["attempts"])<=8
        assert sum(a['requests'] for a in x['attempts'])==x['codexRequests']
        for a in x['attempts']:
            if a['usage'] and a['usageTotalReported'] is not None: assert sum(a['usage'].values())==a['usageTotalReported']
        for i,(c,b) in enumerate(zip(x['calls'],z['calls'])):
            if not (not c['requests'] and not b.get("requests") and b.get("originalReplay") and (not b.get("eligible") or b.get("agreementWithUnfiltered")) and c['stage']==b['stage'] and all(b.get(k) for k in ['replayable','sameGate','agrees','sameFresh','originalHashMatches']) and (b['eligible'] or b["unchanged"])): bad.append([key(x),i])
    result=compare(rows,ids)
    result["audit"]={"calls":sum(len(x["calls"]) for x in rows),"failures":bad}
    return result
for s in ['original','fresh']:
    summary=one(s)
    (root/(s+"-summary.json")).write_text(json.dumps(summary,indent=2)+"\n")
    print(s,summary["audit"])
    for a in "ABC":
        y=summary[a]
        print(a,y["all"],"cold/warm",small(y["cold"]),small(y["warm"]))
        print("leaveOut",y["leaveOut"],"never",y.get("never"),y.get("numericChecks"))
