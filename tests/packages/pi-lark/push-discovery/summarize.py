"""Join and verify per-request usage. Final-answer grading is a separate human review."""
import json
from collections import Counter
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
VARIANTS = ("none", "current", "deferred")

def read(stem):
    rows = [json.loads(s) for s in (HERE / (stem + ".jsonl")).read_text().splitlines()]
    return rows[0], rows[1], [r for r in rows if r["type"] == "trial"]

def input_tokens(u):
    return u["input"] + u["cacheRead"] + u["cacheWrite"]

def verify_0(none, deferred):
    for field in ("system", "native"):
        assert none["attempt"][0][field] == deferred["attempt"][0][field], field

def by_variant(rows):
    return {r["variant"]: r for r in rows}

def main():
    offline, live = sys.argv[1:] if len(sys.argv) > 1 else ("offline", "live")
    offline_src, offline_meta, offline_rows = read(offline)
    live_src, meta, trials = read(live)
    if offline_src != live_src:
        print("WARNING: manifests differ between offline and live; compare separately.")
    for check in (offline_meta, meta):
        assert check["pi"] == "1.12.0" and check["model"] == "openai-codex/gpt-6.2-sol" and check["mode"] == "only"
    o = by_variant(r for r in offline_rows if not r["scripted"])
    verify_0(o["none"], o["deferred"])
    print("Offline idle bytes (system + native declarations):",
          {v: tuple(o[v]["attempt"][0][f]["bytes"] for f in ("system", "native")) for v in VARIANTS})
    for r in (r for r in offline_rows if r["scripted"]):
        assert r["scripts"][0]["returnedTool"] == (r["variant"] != "none")
        assert len(r["invoked"]) == (r["variant"] != "none")
    source_rows = [json.loads(s) for s in (HERE / (live + "-usage.jsonl")).read_text().splitlines()]
    ledger = {r["id"]: r for r in source_rows}
    assert len(source_rows) == len(ledger) <= meta["perBatch"]
    for i, row in enumerate(source_rows, 1):
        assert row["calls"] == i and len(row["wire"]) <= 1
        if row["usage"]:
            u = row["usage"]
            assert input_tokens(u) == u["inputContext"]
            assert input_tokens(u) + u["output"] == u["sum"] == u["sdkTotal"]
        if row["request"]:
            assert row["request"]["nativeToolNames"] == ["codemode"] and row["request"]["maxOutput"] == meta["perResponse"]
    ids = [a["id"] for r in trials for a in r["attempt"]]
    assert len(ids) == len(set(ids))
    assert set(ledger) <= set(ids), "Unmatched broker rows (possibly interrupted run)"
    first = {}
    print("| case | arm | first input | total tokens | POSTs | extra | scripts/lookups/returned | fixture | stop | sec |")
    print("|---|---|---:|---:|---:|---:|---|---|---|---:|")
    totals = {v: Counter() for v in VARIANTS}
    for r in trials:
        runs = [ledger.get(a["id"], {}) for a in r["attempt"]]
        first[r["key"], r["variant"]] = (r, runs[0])
        usages = [x["usage"] for x in runs if x.get("usage")]
        sums = [input_tokens(u) + u["output"] for u in usages]
        calls = sum(len(x.get("wire", [])) for x in runs)
        extra = max(0, calls-1)
        count = len(r["scripts"])
        lookups = sum(s["lookup"] for s in r["scripts"])
        returns = sum(s.get("returnedTool", False) for s in r["scripts"])
        inv = ", ".join(e["outcome"] + ("!" if not e["bodyMatches"] else "") for e in r["invoked"]) or "—"
        preflight = sum(not row and a.get("brokerError") in {"rejected", "turn-cap"}
                        for a, row in zip(r["attempt"], runs))
        unknown = len(runs) - len(usages) - preflight
        token_total = str(sum(sums)) + ("+?" if unknown else "")
        initial = runs[0].get("usage")
        print(f"| {r['key']} | {r['variant']} | {input_tokens(initial) if initial else '?'} | {token_total} | {calls} | {extra} | {count}/{lookups}/{returns} | {inv} | {r['stop']} | {r['ms']/1000:.2f} |")
        totals[r["variant"]].update(trials=1, requests=calls, extra=extra, scripts=count,
                                    known_tokens=sum(sums), unknown_attempts=unknown, preflight_blocks=preflight, ms=r["ms"])
    print("\nFirst-request delta vs no Lark tool (SDK system / wire developer / wire transcript / wire declarations / input tokens):")
    for key, *_ in meta["cases"]:
        if not all((key, v) in first and first[key, v][1].get("request") and
                   first[key, v][1].get("usage") for v in VARIANTS):
            print(key, "incomplete")
            continue
        n, nwire = first[key, "none"]
        d, dwire = first[key, "deferred"]
        verify_0(n, d)
        assert nwire["request"] == dwire["request"], key
        def measures(pair):
            r, wire = pair
            m = wire["request"]
            return [r["attempt"][0]["system"]["bytes"], *[m[k] for k in ("developer","transcript","tools")],
                    input_tokens(wire["usage"])]
        ref = measures((n, nwire))
        print(key, {v: [a-b for a,b in zip(measures(first[key, v]), ref)] for v in VARIANTS[1:]})
    print("\nArm totals:", {k: dict(v) for k,v in totals.items()})
    print("Broker issues:", Counter(r.get("why") or r.get("error") for r in source_rows if r.get("error")))
    print("Trials started:", len(trials), "/", len(VARIANTS)*len(meta["cases"]),
          "finished with stop:", sum(r["stop"] == "stop" for r in trials))
    print("Wire usage:", {k: sum(r["usage"][k] for r in source_rows if r.get("usage"))
                          for k in ("input","cacheRead","cacheWrite","output","sum")})

if __name__ == "__main__":
    main()
