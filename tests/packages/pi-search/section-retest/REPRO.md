# Section optimization retest

Work from `tests/packages/pi-search/section-retest/`. No real extension or credential changes. This is not a deployment patch or a boundary audit. Prerequisites: existing workspace dependencies, Node 26.12.1, Pi 1.12.0, pi-search 278cbcc552163ad30d649d239a9df1191bba962d, python3, GNU diff/patch and sha256sum. All output paths below are **local to this directory**. Do not overwrite a recorded evaluation. For a completely new trial use a fresh isolated copy with the same relative layout and no evaluation directory.

## Provenance and freeze

* `PLAN.sha256` pins requirements, sources, original code, old evidence and new questions/guards. The original six entries in tasks.mjs are the original tasks file verbatim before appending the fresh questions. Extra controls never go into inference. `SHA256SUMS` pins fourteen raw HTML files including two non-model diagnostic controls. Six files copied from ../section-abc/.cache; their original metadata is unchanged. New source entries: HTTPS URL, Cache-Control (empty if absent), SHA-256, UTC. Private headers, cookies and credentials are not captured.
* Keep local ignored .cache for exact reproduction. If necessary copy original bytes from ../section-abc/.cache; for **missing** new bytes only, `env -i PATH="$PATH" python3 fetch.py stats java ruby postgres rust w3 temp node` tries anonymous official HTTPS GETs (no redirects, no cookie handling) and refuses changed bytes or overwrites. Reusing old headers with new content would not be a reproduction. No fetching during probes or scoring.
* Original replay happened before patch generation. The first offline setup rejected the digit in w3's filename (old-setup-error, no model); digest check corrected. `old/` has the successful old replay including negative cases. `pre1/` is a rejected development run: the stricter ancestor check excluded even main landmarks on the tempfile control. No inference there. `FREEZE.sha256` locks the final runner, same-gate generators and standalone product patches before opening the independent evaluation. No adjustments based on fresh results.
* `node patches.mjs` regenerates B.patch and C.patch from unmodified source in-place **in the test directory**, not the product. Verify `sha256sum -c FREEZE.sha256`. `env -i PATH="$PATH" python3 regress.py` applies each diff to a temporary copy, runs existing offline mock tests under Node permissions, and removes the copy. No dependency installation.

## Offline validation

```sh
python3 preflight.py   # checks frozen hashes, original replay, all required pre-inference gates
out=$(mktemp -d ./.isolated-XXXXXX)
for mode in stress probe extra; do
  env -i PATH="$PATH" node run.mjs "$mode" --old > "$out/old-$mode.jsonl"
  env -i PATH="$PATH" node run.mjs "$mode" > "$out/new-$mode.jsonl"
done
env -i PATH="$PATH" node run.mjs audit ../section-abc/model.jsonl --old > "$out/old-audit.jsonl"
env -i PATH="$PATH" node run.mjs audit ../section-abc/model.jsonl > "$out/new-audit.jsonl"
env -i PATH="$PATH" node run.mjs public > "$out/public.jsonl"
env -i PATH="$PATH" node run.mjs public --fresh > "$out/fresh.jsonl"
python3 stats.py   # arithmetic only, using the actual review and post-run audit
```

The old replay must reproduce old receipt hashes, **not** pass every safety challenge. The new replay of old arguments checks equality to A outside eligibility; new notes need not match legacy prototype hashes. Times vary. `gates/{public,fresh}.jsonl` contain fixed miss, no-match-filter read, multiple literals including a miss and no-match-filter read for each supplied anchor. Check content against actual snapshots, not just hash equality.

## Authorized rerun only

With explicit subscription inference authorization and an empty output destination, `sh evaluate.sh` preflights, then runs the two blocks serially with the original allowlisted Pi read-only SDK path. No alternate endpoint, auth mutation, refresh or fallback. Stops on nonretryable auth/quota/provider/runner block; do not replace rows. The untrusted extension worker has no host environment or network and cannot write. Only public fixture reads from its task and ordinary tool errors can reach Sol. The parent records redacted answers and tool evidence (not hidden reasoning, request IDs or provider error text). Metrics are Pi's four usage fields, not billing estimates. Unknown usage is not a free attempt.

After sessions stop, `python3 audit.py` runs a model-free derivation of run.mjs audit (exclusive creation of evaluation/*-audit.jsonl). It replays every trajectory in order on each arm and only **after** that trajectory makes separate A no-filter probes. These checks neither warm model calls nor count as model tools. For manual review `python3 inspect.py original go` or `python3 inspect.py fresh stats` groups answers and deduplicates receipt hashes. Read full JSONL for long receipts. Write original.tsv and fresh.tsv with one id/round/arm and two literal grades per row per PROTOCOL.md before running stats.py. No secondary inference or automatic answer grading. Numeric checks are necessary, not sufficient; inspect ordinary pairs and wrong attribution manually.
