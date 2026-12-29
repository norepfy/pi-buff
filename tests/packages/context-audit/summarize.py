"""Recompute the reporting tables from redacted JSONL. No external calls."""
from pathlib import Path
import json
import sys

ROOT = Path(__file__).resolve().parent
NAMES = "browse codex compact footer lark peer search wake".split()
KEYS = ("input", "cacheRead", "cacheWrite", "output", "sum", "inputContext")
sources = sys.argv[1:] or ["context-structure", "live", "recovery", "measured", "supplement", "highfreq"]

def rows(stem):
    return [json.loads(l) for l in (ROOT / (stem + ".jsonl")).read_text().splitlines()]

def usage(rs):
    us = [r["usage"] for r in rs if r["usage"] is not None]
    for u in us:
        assert u["sum"] == u["sdkTotal"] == sum(u[k] for k in KEYS[:4]), u
    return {k: sum(u[k] for u in us) for k in KEYS}

def table(head, lines):
    print("| " + " | ".join(head) + " |")
    print("|" + "---|" * len(head))
    for r in lines:
        print("| " + " | ".join(map(str,r)) + " |")

all_rows = [r for source in sources for r in rows(source)]
snaps = [r for r in all_rows if r["type"] == "source-snapshots"]
assert all(s == snaps[0] for s in snaps), "Source snapshots differ; do not pool"
samples = [r for r in all_rows if r["type"] == "sample"]
stock = [r for r in samples if r["task"] is None]
off = {(r["scenario"],tuple(r["selected"])):r for r in stock if not r["live"]}
live = {(r["scenario"],tuple(r["selected"])):r for r in stock if r["live"] and r["runs"][0]["usage"]}

def first(r):
    return r["runs"][0]

def attr(r):
    m = first(r)["measurements"]
    return m["systemBytes"], m["toolsBytes"]

print("## Stock first request: bytes, provider input context, and total tokens\n")
lines = []
for n in [None,*NAMES,"all"]:
    cohort = () if n is None else tuple(NAMES) if n=="all" else (n,)
    line = [n or "none"]
    for s in ("ordinary", "worker"):
        control = live[(s,())]
        value = live[(s,cohort)]
        u = first(value)["usage"]
        sys_b, tool_b = attr(off[(s,cohort)])
        marginal = ""
        if n in NAMES:
            rest = tuple(x for x in NAMES if x != n)
            marginal = sum(attr(off[(s,tuple(NAMES))])) - sum(attr(off[(s,rest)]))
        line += [f"{sys_b}+{tool_b}", u["inputContext"],
                 f'{u["inputContext"] - first(control)["usage"]["inputContext"]:+}',u["sum"],marginal if marginal != "" else "—"]
    lines.append(line)
table(["condition", "Pi sys+native B", "Pi ctx", "Pi Δ", "Pi all tok", "Pi leave-one ΔB",
       "Worker sys+native B", "Worker ctx", "Worker Δ", "Worker all tok", "Worker leave-one ΔB"],lines)
print()
for sc in ("ordinary", "worker"):
    z = first(live[(sc,())])["usage"]["inputContext"]
    a = first(live[(sc,tuple(NAMES))])["usage"]["inputContext"]
    sd = sum(first(live[(sc,(p,))])["usage"]["inputContext"] - z for p in NAMES)
    print(f"{sc}: joint Δ={a-z}, sum of singles Δ={sd}, measured residual={a-z-sd} tokens")
print("\n## Idle pay-as-observed: per request (input / cacheRead / cacheWrite / output)\n")
table(["surface","cohort","turn 1","turn 2","turn 3","all tokens","fresh input"],[
    [sc,n,*["/".join(str(u["usage"][k]) for k in KEYS[:4]) for u in rs],
     usage(rs)["sum"],usage(rs)["input"]]
    for sc in ("ordinary","worker") for n,c in [("none",()),("all",tuple(NAMES))]
    for rs in (live[(sc,c)]["runs"],)
])
print("\n## Live discovery: only turn 1, all attempts\n")
tasks=[s for s in samples if s["live"] and s["task"] is not None and not s.get("repeatTask")]
paired={}
lines=[]
for s in tasks:
    r = [a for a in s["runs"] if a["turn"]==1]
    u = usage(r)
    v = s.get("variant",1)
    cmb = s["treatment"]
    paired.setdefault((s["task"],v),{})[cmb] = s
    r1 = r[0]["usage"]["inputContext"] if r[0]["usage"] else "—"
    post = ", ".join(str(a["usage"]["inputContext"]) if a["usage"] else "—" for a in s["runs"] if a["turn"]>1)
    m = s["marks"][0]
    scripts = sum(h["name"]=="codemode" and h["turn"]==1 for h in s["hooks"])
    errors = sum(h["isError"] and h["turn"]==1 for h in s["hooks"])
    lines.append([s["task"],v,cmb,int(m["correct"]),len(r),scripts,m["toolCalls"],errors,m["ms"],r1,
                  *[u[k] for k in KEYS[:5]],post])
table(["task","q","version","pass","model calls","scripts","tool events*","tool errors*","ms","first ctx",
       "input","cacheRead","cacheWrite","output","all tok","post-turn ctx"],lines)
print("\n## Workload sensitivity (estimated marginal logical tokens per user turn, deferred − inline)\n")
lines=[]
for (task,v),p in paired.items():
    if set(p)!={"inline","deferred"}:continue
    i,d = p["inline"],p["deferred"]
    i1,d1 = [a for a in i["runs"] if a["turn"]==1],[a for a in d["runs"] if a["turn"]==1]
    if any(a["usage"] is None for a in i1+d1):continue
    idle_delta=d1[0]["usage"]["inputContext"]-i1[0]["usage"]["inputContext"]
    task_delta=usage(d1)["sum"]-usage(i1)["sum"]
    crossing = (-idle_delta/(task_delta-idle_delta)) if idle_delta<0<task_delta else None
    lines.append([task,v,idle_delta,task_delta,*[round((1-f)*idle_delta+f*task_delta,1) for f in (.05,.5)],
                 "—" if crossing is None else f"{crossing:.1%}"])
table(["task","q","idle Δ proxy","active Δ measured","5% uses","50% uses","break-even"],lines)
print("\n## Consecutive fresh tasks in the same branch (high-frequency)\n")
lines=[]
for s in [s for s in samples if s.get("repeatTask")]:
    for mark in s["marks"]:
        t=mark["turn"]
        rr=[r for r in s["runs"] if r["turn"]==t]
        u=usage(rr)
        ds=[d for d in s["discovery"] if d["turn"]==t]
        lines.append([s["task"],s["treatment"],t,int(mark["correct"]),len(rr),len(ds),
                      sum(d["lookup"] for d in ds),mark["ms"],*[u[k] for k in KEYS[:5]]])
table(["task","version","turn","pass","model calls","scripts","discovery scripts","ms",
       "input","cacheRead","cacheWrite","output","all tok"],lines)
print("\n## Complete inference ledger (includes failed start and recovery)\n")
lines=[]
for source in sources:
    path = ROOT / (source+"-usage.jsonl")
    if not path.exists():continue
    rs=rows(source+"-usage")
    u=usage(rs)
    wire=sum(len(r.get("wire",[])) for r in rs)
    missing=sum(r["usage"] is None and bool(r.get("wire")) for r in rs)
    lines.append([source,len(rs),wire,sum(r["usage"] is None for r in rs),missing,
                  *[u[k] for k in KEYS[:5]],sum(r["ms"] for r in rs)])
table(["run","SDK attempts","HTTP","no usage","no usage after HTTP","input","cacheRead","cacheWrite",
       "output","known sum","SDK ms"],lines)
print("Combined known usage:",sum(r[-2] for r in lines),"; SDK time (ms):",sum(r[-1] for r in lines))
