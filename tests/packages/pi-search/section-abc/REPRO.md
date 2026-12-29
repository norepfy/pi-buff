# Reproduction

Run from the `pi-buff` repository root. Nothing installs dependencies, edits the product, contacts a business account, or publishes. Worker reuse is pinned to the existing [heldout-current adapter](../heldout-current/worker.mjs) and [section extraction prototype](../heldout-current/cache-prototype.mjs).

## Frozen sources

[URLs and cache metadata](sources.json), [SHA-256 digests](SHA256SUMS), [versions](VERSIONS.txt). Selected responses were anonymous 200 HTML GETs around 2026-12-29 11:46 UTC, without cookies or redirects, checked as UTF-8 and under the implementation’s 500,000-unit response-cache ceiling. Exact bytes are held **only** in ignored `.cache/*.html` locally; they are not part of a prospective commit. Cache-Control is replayed from the snapshot (the Git/Go/MDN moving docs are still the exact frozen bytes; Django 5.2 and Debian bookworm URLs also do not guarantee byte immutability). The worker mocks HTTP transport while preserving the extension's extraction, URL selection, response cache and rendering. It does not simulate origin latency or dynamically negotiate mobile content.

```sh
D=tests/packages/pi-search/section-abc
python3 "$D/snapshots.py"          # offline
(cd "$D" && sha256sum -c SHA256SUMS)
# Only if a fixture is missing: attempt an anonymous GET to the fixed origin.
env -i PATH="$PATH" python3 "$D/snapshots.py" --fetch
```

A live origin may change headers, HTML, version, layout or redirects. Even cosmetic changes fail the byte-hash gate. A refetch installs only hash-identical bytes and does not replace the expected digests. If it cannot reproduce the old bytes, use the retained local cache for an exact replay; otherwise test the newer content as a **new batch** with new hashes and freshly checked answer key, never mix it into these readings. Logs and review can be recomputed offline even without the raw fixture bytes.

## Offline replay, then optional authorized Sol rerun

```sh
node "$D/stats.mjs"                       # arithmetic only, no model or fixtures
OUT=$(mktemp -d "$D/.repro-XXXXXX")
node "$D/run.mjs" probe > "$OUT/probes.jsonl"
node "$D/run.mjs" stress > "$OUT/stress.jsonl"    # intentionally exposes the candidate's failure
node "$D/run.mjs" audit model.jsonl > "$OUT/replay-audit.jsonl"
```

The probes inspect the exact same inputs for all three arms. The trajectory audit replays `read_page` calls on all arms, preserving within-sample call order and separating byte-identical nonactivations from the model's different choices. `audit` reads paths relative to `$D`; pass an absolute path inside `$D` or a relative path such as `.repro-xxxxxx/model.jsonl`. No network or credentials in either mode. Request/hash agreement compares content, not timings. Rare replay divergence may come from model delays crossing a response TTL, model calls outside the allowlist, or redactable values; do not equate it to candidate behavior without diagnosis.

```sh
PI=/absolute/path/to/installed/@earendil-works/pi-coding-agent
env -i HOME="$HOME" PATH="$PATH" TMPDIR="$OUT" PI_SDK_DIR="$PI" \
  node "$D/run.mjs" model > "$OUT/model.jsonl"
node "$D/run.mjs" audit "$PWD/$OUT/model.jsonl" > "$OUT/audit-with-evidence.jsonl"
node "$D/compact.mjs" audit "$OUT/model.jsonl" "$OUT/audit-with-evidence.jsonl" > "$OUT/audit.jsonl"
# Write a fresh human review.tsv in OUT based on RUBRIC.md before recomputing:
node "$D/stats.mjs" "$OUT"
```

Model reruns use the already-authorized subscription inference route only; do not authorize a replacement provider or alternate acquisition if blocked. `ReadOnlyAuthStorage` is used by the SDK, with `modelsPath:null`, `refreshOnCreate:false`, and Pi offline catalog mode. Fetch is allowlisted to one HTTPS Codex responses POST, with redirects rejected; the runner does not inspect or copy credentials, use account endpoints, change cards, or persist real Pi state. The extension child gets no host environment, cannot write files or access the network, gets only the public/synthetic fixtures in the isolated copy, and its host credential stub throws. The fixture loader's placeholder DNS response opens no socket. Tool timings include local worker IPC; wall sample times also include model waits. SDK inference and mock-public reads are counted separately. Source excerpts in logs are whitespace-collapsed and clipped to review facts. No response IDs, tokens from credentials, or hidden reasoning are logged.

`stats.mjs` reads the four Pi usage fields per attempt. Total/success includes costs of failed or unverified samples and any reported retry usage. Unknown usage is counted separately, never represented as a known zero; if any are missing, token totals are lower bounds. New input/output and provider cache read/write are separate from page response cache hits. Sample records do not estimate billable units or subscription balance. User-visible answer content and tool receipts are scored separately by [rubric](RUBRIC.md).
