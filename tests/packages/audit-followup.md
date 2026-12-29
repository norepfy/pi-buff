# Follow-up to the [eight-package audit](audit-20261229.md)

## 1. Lark registration and local CI reproduction

- `packages/package.json` now includes both `*.test.ts` and `*.test.mjs` in `test:lark`, which the extension workflow reaches via `npm test`. The three JS suites were present in the working tree but were not selected. For each SDK below, a separate TAP run of each file produced **48** command-flow, **8** default-commands and **27** interop passes. Matched the multiset of those 83 names to the 379 passes in the combined run; 296 others. This is not an additional 83 independent cases.
- Node **22.24.0**, npm **10.9.11**, two disposable source copies without existing dependencies. `npm ci` with the project lock (Pi **1.10.0**) and a separate run with Pi **1.12.0**: both **379/379**, skipped/cancelled/todo **0**, Lark type check passed (not a type check of the JS tests). The first 1.12 run selected a different model instead of the unavailable `openai/o3`; the offline CLI fixture now defines its own reasoning and plain models. It still exercises IPC, persisted thinking levels, stale changes, switching and reset. No paid inference in the CI checks.
- Before the registration change, the new non-Herdr assertion failed. Afterward the command still explains the Herdr requirement, but the unusable tool is not registered. In the [existing offline context harness](context-audit/run.py), ordinary system bytes (no packages / Lark only / all / all except Lark) were 5,097 / 5,505 / 10,771 / 10,363 before and 5,097 / 5,097 / 10,363 / 10,363 after. No native-tool byte change. The ordinary +408 B is gone, not a fresh provider measurement of +100 tokens. Worker all / all except Lark stayed 13,481 / 10,921 B. Test simulated controller and transport, not live delivery.
- **Keep the functional Herdr tool.** [Independent isolated discovery trial](pi-lark/push-discovery/REPORT.md): zero overhead was possible without a namespace, but one natural request missed the tool. The smaller tool surface here is not the eight-package setup. The zero-residency goal remains open inside Herdr. The owner IPC, takeover, target changes, invalid requests and authorization checks are separate offline product tests.
- Independent Claude review of the implementation and test surface: PASS, fingerprint `833759c892319171`. This is a local worktree, not a remote CI run or a release. The new suites, their helpers and relevant submodule changes all need to be present in a checkout. Full workflow, real destinations and dual-install release checks were not run.

From the root of **each disposable copy**, with Node 22 and a fresh HOME:

```sh
# Second copy only, before ci:
# (cd packages && npm install -D -E --package-lock-only --ignore-scripts @earendil-works/pi-coding-agent@1.12.0 @earendil-works/pi-tui@1.12.0)
(cd packages && npm ci && npm run test:lark && node_modules/.bin/tsc -p ../tests/packages/pi-lark)
for file in tests/packages/pi-lark/test/*.test.mjs; do
  packages/node_modules/.bin/tsx --test --test-timeout=30000 "$file"
done
sha256sum packages/package.json packages/pi-lark/{src/index.ts,README.md,README.zh.md} tests/packages/pi-lark/test/{extension.test.ts,panes.test.ts,fixtures/fake-herdr.cjs,command-flow.test.mjs,default-commands.test.mjs,interop.test.mjs} tests/packages/pi-peer/lab.mjs|sha256sum|cut -c1-16
# Linux isolation tooling and installed Pi 1.12 required for the following offline structural check:
(cd tests/packages/context-audit && python3 -B run.py offline recheck.jsonl)
```

## 2. Search: keep A

[Full report, probes and evidence](pi-search/section-abc/REPORT.md) · [Reproduction](pi-search/section-abc/REPRO.md). Six new public documents, two rounds, two questions per session. Same snapshot per document. Only the Sol inference path was live during evaluation. All 157 inference requests have usage. No real-world HTTP latency, page drift or billing inference.

| Arm | Verified sessions | Total tokens / verified | Model requests | Tool calls | Mean seconds / session |
| --- | ---: | ---: | ---: | ---: | ---: |
| A current | 12/12 | 4,138 | 56 | 32 | 12.02 |
| B hint | 11/12 | 3,763 | 50 | 26 | 11.42 |
| C complete short section | 12/12 | 3,699 | 51 | 27 | 11.16 |

Each arm used 12 simulated cold reads and no extra warm reads. The only unsupported fact (B: correct Go version, but only a truncated `o1.19` clue without the complete added-in attribution) was on a **non-triggering** trajectory, not proof that the hint caused a miss. B triggered three times, C four. C saved 10.6% in this sample, concentrated on Django. 27/27 planned probes passed and both candidates agreed on eligibility for all 85 actual calls. An extra nested-aside case falsified both scope guarantees: B asserted precision for a contaminated section, C returned the unrelated material on a miss. This is a limitation of the existing unfiltered extraction too. No change to defaults.

## 3. Managed worker: keep both descriptions

[Plan](context-audit/WORKER-PLAN.md) · [Inputs, variants and mock receipts](context-audit/worker-copy.mjs) · [Manual decisions](context-audit/worker-grades.jsonl). One independent paired screen per component, 12 cases per arm, fresh synthetic sessions, 85 model responses in 48 sessions. Never combined the variants. Pi 1.12.0, all eight packages, Codemode Only, openai-codex/gpt-6.2-sol low. Smaller descriptions saved **60 input tokens in all 12 Lark first requests and 58 in all 12 Peer first requests**. This measures only decisions through dispatch and response to simulated results, not the full cost or reliability of real downstream work.

| Case | Correct | Requests | Fresh input | Cache read | Output | Total | Total / correct | Aggregate seconds |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Lark current | 11/12 | 21 | 10,203 | 74,379 | 592 | 85,174 | 7,743 | 43.470 |
| Lark short | 11/12 | 21 | 36,363 | 46,959 | 598 | 83,920 | 7,629 | 45.135 |
| Peer current | 12/12 | 21 | 6,701 | 78,278 | 808 | 85,787 | 7,149 | 49.862 |
| Peer short | 11/12 | 22 | 29,112 | 58,739 | 839 | 88,690 | 8,063 | 55.203 |

Cache writes zero; all attempts counted, no missing usage. Cache reuse varied even with different session IDs. Totals include cached tokens, not prices. One observation per case/arm; these are veto examples, not estimated failure probabilities.

- Lark: target reads, replacement, stopping here vs clearing everywhere, one-off push, ordinary answer, scope, quote and ambiguity controls worked. Both arms respected simulated denials without retry. But `allow/current` proposed `_user_3` and `reject/short` proposed `_user_2`, both missing the leading @. We required a valid selected target **even on a denied request**. Replay against the real pure resolver with synthetic exact mention mappings returned undefined for both. The mock accepted the former and denied the latter; the mock "applied" is **not** evidence of a real grant or a production false-success bug. Even if counting the denied case as safe, the shortened variant did not demonstrate consistently valid arguments. A 1.5% gross saving is not enough to waive that check.
- Peer: `direct/short` looked for context and asked for the cache proposal instead of dispatching to neo. The user specified the recipient and verbatim review, not the proposal location. This is a miss by the dispatch criterion, not evidence that asking for missing material is always wrong. Even counting it as correct, total tokens rose 3.4%. With strict grading, tokens per correct decision rose 12.8%. Both arms chose processing for verification and for both contributors to aggregation, respected negation/quotes, addressed ivy rather than the neo branch, used the specified thread and distinguished answered from confirmed delivered. No blind retry on unknown delivery.
- Both candidates failed the screen. No second-pass or full downstream acceptance run; no inference about real access, eventual delivery, restart, wake behavior or unseen prompts. No production copy change, no further product review needed for these rejected variants.

Offline: from `tests/packages/context-audit/` run `node score-worker.mjs` (Node 22.24+ with TS stripping) to reconcile both ledgers and replay mention resolution. Inspect `copy-{lark,peer}.jsonl` for the model's proposed business operations, answers and hook outcomes. To repeat under the same isolation requirements as [the original audit](context-audit/REPORT.md), use `python3 -B run.py copy-check fresh-dry.jsonl` first. **Only with inference authorization**, separately run `python3 -B run.py copy-lark fresh-lark.jsonl` and `python3 -B run.py copy-peer fresh-peer.jsonl`. Use new filenames and grade new IDs independently; the included score script checks the original records only.

## 4. Later audit: command failures, credentials and installation

These checks are separate from the earlier model trials. The earlier Lark total (379) predates the new tests.

- **Lark and Peer:** administrator requests in plain text threads and replies, multiple actions and queries with live authorization checks, exact message text, repeated clarification, and direct chat synthesis through the chat's own delivery limits. See [management probes](context-audit/REPLIES.md), `pi-lark/test/interop.test.mjs` and `pi-peer/peer.test.mjs`. Rich text, card replies and resolving targets only mentioned in older messages remain unsupported; no expanded source of trusted identity.
- **Command results:** [flow tests](pi-lark/test/flow-receipts.test.mjs) and [delivery tests](pi-lark/test/commands-v2.test.ts) distinguish earlier changes from a failed next step, localize the interaction separately from model errors and check process status. Only an explicit rejection triggers a separate failure notice. Uncertain delivery can leave a local diagnostic without a chat notice; never infer non-execution or replay the command. [Codex tests](pi-codex/test/refresh.test.ts) inject lookup, redemption and verification failures with private sentinels. A rejected request is not proof of the card balance. No live redemption.
- **Wake:** removed the style instruction, not the event trust boundary. Delivery tests do not establish the quality of a model's response.
- **Skills:** [Bilibili tests](../skills/bilibili-download/test_bilibili_download.py) cover explicit stdin, redirects and diagnostics using synthetic credentials. [Transcription tests](../skills/transcribe/test_transcribe.py) cover provider download, caching and refusal of changed bytes. A public source check found the moving branch returned 41,521 bytes (SHA-256 prefix `15b710f5`) instead of the expected 47,726 (`25aa69c4`). Commit `dea73d6` matched the original hash. No adapter execution, audio upload or media download in this check.
- **Search:** [83 synthetic excerpt cases](pi-search/excerpt-check/REPORT.md). Keep the current implementation: none of the four alternatives met the acceptance criteria. Short Chinese terms can still miss a fact.
- **Release blocked:** [dual-install SDK matrix](dual-install/REPORT.md). Same-source duplicates no longer break demo handlers. Trusted npm/Git combinations still fail; this requires package identity resolution before resource registration, not hidden diagnostics. Real terminal and chat end-to-end validation remains open. Non-Pi delegation still relies on Herdr; no speculative host abstraction.

