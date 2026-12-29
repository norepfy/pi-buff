"""Assert coverage, consistency and evidence in the checked-in audit artifacts."""
from pathlib import Path
import json
from itertools import product

base = Path(__file__).resolve().parent
names = "browse codex compact footer lark peer search wake".split()
cohorts = [[], names, *[[n] for n in names]]
def read(name):
    return [json.loads(l) for l in (base / (name + ".jsonl")).read_text().splitlines()]
def samples(name):
    return [r for r in read(name) if r["type"] == "sample"]
def key(s):
    return s["scenario"], s["selected"]
context = samples("context-structure")
live = samples("measured")
for k in product(("ordinary","worker"),cohorts):
    row, = [r for r in live if r["task"] is None and key(r) == k]
    assert row["proof"]["loaded"] == k[1] and row["proof"]["trusted"] and row["proof"]["persistent"]
    assert row["proof"]["footerRows"] > 0 if "footer" in k[1] else not row["proof"]["footerRows"]
    assert row["proof"]["wakeActiveMarker"] == ("wake" in k[1])
    for r in row["runs"]:
        m = r["measurements"]
        assert m["tools"] == (["codemode","session_recall"] if "compact" in k[1] else ["codemode"])
        assert m["peerInjection"] == ("peer" in k[1])
        assert m["skill"] == ("wake" in k[1])
        assert m["larkEnvelope"] == (k[0] == "worker")
        assert r["usage"]["sum"] > 0
for sc,n in product(("ordinary","worker"),names):
    assert len([s for s in context if key(s)==(sc,[k for k in names if k!=n])])==1
for name in ("measured","supplement","highfreq"):
    rs=samples(name)
    unique={}
    for entry in rs:
        for run in entry["runs"]:
            rid=f'{entry["id"]}:{run["turn"]}:{run["attempt"]-1}'
            assert rid not in unique
            unique[rid]=run
    wire=read(name+"-usage")
    assert set(unique)=={r["id"] for r in wire}
    for r in wire:
        u=r["usage"]
        assert r["usage"]==unique[r["id"]]["usage"]
        assert u["sum"]==u["sdkTotal"]==sum(u[k] for k in ("input","cacheRead","cacheWrite","output"))
        assert len(r["wire"])==1 and r["wire"][0]["status"]==200
        if name in ("highfreq","supplement"):
            assert set(r["request"]["nativeToolNames"])=={"codemode","session_recall"}
for name in ("live","recovery"):
    r,=read(name+"-usage")
    assert r["usage"] is None and not r["wire"]
for s in samples("highfreq"):
    assert len(s["marks"])==2 and all(m["correct"] for m in s["marks"])
    assert [e["turn"] for e in s["executed"] if e["ok"]]==[1,2]
    assert not any(d["turn"]==2 and d["lookup"] for d in s["discovery"])
    assert s["proof"]["errors"]==[]
assert len(samples("highfreq"))==4
print("OK: stock matrix, ablations, activation proofs, full usage, and 4 two-task fresh-receipt branches.")
