# Formatting for manual inspection, no scoring by text matching.
import json,sys,re
from pathlib import Path
folder=Path("evaluation")
which=sys.argv[1]
ids=sys.argv[2:]
seen={}
for l in (folder/(which+".jsonl")).read_text().splitlines():
    sample=json.loads(l)
    if ids and sample.get("id") not in ids: continue
    print("\n",sample.get("id"),sample.get("round"),sample.get("arm"),sample.get("failure") or "")
    for i in (1,2):
        refs=[]
        for c in sample.get("calls",[]):
            if c["stage"]!=i: continue
            h=c['hash'][:9]
            refs.append(h)
            seen.setdefault(h,c['evidence'])
        answer=sample["answers"][i-1] if len(sample["answers"])>=i else "(missing)"
        print(i,*refs,re.sub(r'\s+',' ',answer))
for h,t in seen.items():
    print("\n",h,re.sub(r'\s+',' ',t)[:2800], "..." if len(t)>2800 else "")
