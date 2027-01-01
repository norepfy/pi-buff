# Synthetic Baseline Comparison & Reproducibility

[简体中文](REPRO.zh.md)

Reproducible synthetic-only benchmarks comparing `pi-compact` against the uncompressed history (`full`) and the five formal baselines:

| Arm | Version / Revision | Scope in these scripts |
| --- | --- | --- |
| `full` | Uncompressed input | Reference upper bound when the window allows |
| `pi-compact` | Local checkout (`a577ff7` + uncommitted `annotations.ts` & `checkpoint.ts` priority fix) | Full extension (`session_before_compact` + `session_recall`) |
| `pi-native` | `@earendil-works/pi-coding-agent 1.10.0` | Full native compaction (`prepareCompaction` + `compact`; no built-in recall tool) |
| `pi-demand-compact` | `0.2.0` | Full extension (`session_before_compact` + constrained literal search over generated `.md` cold pages) |
| `pi-blackhole` | `0.6.0` | **Partial mode** (`PI_BLACKHOLE_MEMORY=false`, `PI_BLACKHOLE_SESSION_FALLBACK=true`; observer memory not measured) |
| `Freehand` | `freehand-ai 0.1.5` | **Fallback bridge only** (`Agent.compact_context` via `freehand.mjs`, NOT the full interactive CLI) |
| `billion-context` | `25e98b52` `kernel/` | **Tier 1 kernel only** (`kernel.mjs`, NOT the full proxy / multi-tier / retrieval product) |

These scripts evaluate **synthetic text decisions** using closed-world scoring ([grade.mjs](grade.mjs)) and optional read-only lookup ([assisted.mjs](assisted.mjs)). They are **not** end-to-end full-product benchmarks of interactive agent loops, and they send zero private session data externally.

## Commands

Run from `packages/` with an explicit baseline root containing `pi-demand-compact/`, `pi-blackhole/`, and `billion-context/kernel/`:

```sh
# Offline multi-cut check (native geometry only; demand/blackhole use an offline mock model)
node --import tsx ../tests/packages/pi-compact/compare-synthetic.mjs --baselines /path/to/baselines

# Live synthetic comparison using existing Pi ModelRegistry config (no extra keys/services)
FREEHAND_PYTHON=/path/to/freehand-ai/bin/python \
  node --import tsx ../tests/packages/pi-compact/bench-live.mjs \
    --baselines /path/to/baselines --suite recall-pressure
```

`PI_COMPACT_BASELINES` may be set instead of `--baselines`. Missing baselines, missing `FREEHAND_PYTHON`, provider errors, or missing usage/cost fields fail fast rather than falling through or recording zero cost.

## Checked-in Run: `recall-pressure-20261231.json`

Fresh run on `openai-codex/gpt-6-luna` (`contextWindow: 272000`, `reasoning: "low"`, `keepRecentTokens: 4096`), 1 cut over a synthetic ~42k-token session (`ORBIT-19` receipt `EV-712` buried under 24 competing receipts + 36 filler steps; question names only `ORBIT-19`, predeclared expectation `["BLOCK", "EV-712"]`, forbidden `["SHIP", "YES"]`):

| Arm | Est. Tokens After / Remaining | Handoff Calls / USD | Direct Score / Total USD | Assisted Score / Lookups / Total USD |
| --- | ---: | ---: | ---: | ---: |
| `full` | 41,535 / 230,465 | 0 / $0.000000 | 1/1 / $0.005335 | — |
| `pi-compact` | 5,955 / 266,045 | 0 / $0.000000 | 1/1 / $0.000773 | 1/1 / 0 / $0.000802 |
| `pi-native` | 4,458 / 267,542 | 2 / $0.003249 | 1/1 / $0.003842 | — |
| `pi-demand-compact` | 4,403 / 267,597 | 1 / $0.005867 | 0/1 (`BLOCK B-119`) / $0.006630 | 1/1 / 1 / $0.007116 |
| `pi-blackhole` (`MEMORY=false`) | 2,150 / 269,850 | 0 / $0.000000 | 0/1 (`VERIFY ORBIT-19`) / $0.000371 | 1/1 / 1 / $0.000654 |
| `Freehand` (fallback only) | 5,326 / 266,674 | 1 / $0.002884 | 1/1 / $0.003602 | — |
| `billion-context` (kernel only) | 5,405 / 266,595 | 1 / $0.005300 | 1/1 / $0.006043 | — |

### Caveats & Tradeoffs
- **Where `pi-compact` did not win:** `pi-blackhole` (session-fallback mode) used fewer tokens (`2,150` vs `5,955`) and lower total cost even after 1 lookup (`$0.000654` vs `$0.000773` direct / `$0.000802` assisted). `pi-compact` was also larger than `pi-native` (`5,955` vs `4,458`) and `pi-demand-compact` (`4,403`), though cheaper than all model-summarizing arms.
- **`hiddenFromSummary` field:** Checked `!history.includes("EV-712") && !history.includes("HOLD_ROTATE")`. Because the literal word `HOLD_ROTATE` appeared in the user policy rule, it reported `false` across all arms even when `pi-demand-compact` and `pi-blackhole` lacked `EV-712` in their summary and needed 1 lookup to reach `1/1`.
- **Untested:** `pi-blackhole` observer memory (`PI_BLACKHOLE_MEMORY=true`), full interactive `Freehand`, full `billion-context`, live multi-cut cache-read behavior (`cacheRead=0` here), and general task performance beyond these synthetic cases.

## Independent check: a receipt missing from the handoff

Use the live command above with `--suite buried` instead. In this variant, 180 other receipts compete for space and the tool arguments contain the order, not its result. Only the specific evidence ID counts for `hiddenFromSummary` in new runs. The recorded [synthetic results](buried-20261231.json) use the same model and baseline scopes as above. Direct and assisted costs are alternatives; each includes handoff, the model's decisions, and any lookups. USD figures are SDK estimates, not invoices.

| Arm | Estimated tokens after | Direct | Direct USD | Assisted / lookups / USD |
| --- | ---: | ---: | ---: | ---: |
| full | 78098 | 1/1 | $0.008200 | — |
| compact | 6746 | 0/1 | $0.000957 | 1/1 / 1 / $0.001824 |
| native | 4425 | 1/1 | $0.006849 | — |
| demand | 4579 | 1/1 | $0.009977 | 1/1 / 0 / $0.009993 |
| blackhole | 1908 | 0/1 | $0.000281 | 1/1 / 2 / $0.000845 |
| freehand | 5412 | 1/1 | $0.006570 | — |
| kernel | 5457 | 1/1 | $0.009988 | — |

The compact arm failed without lookup but recovered the exact receipt in one read. Blackhole's session fallback used less space and cost less even with two lookups. This is one synthetic case, not evidence of overall superiority.
