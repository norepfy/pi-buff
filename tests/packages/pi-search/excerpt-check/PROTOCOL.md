# Offline excerpt check — decision rules before running

Question: does the first formatted search response retain the requested, attributable fact,
especially a Chinese refund deadline in the middle of a long provider snippet? No answer
generation or guessing intent. Use only fresh synthetic material; no previous benchmark
records, provider traffic, credentials, Pi sessions, or follow-up reads.

## Fixed design

- Exercise the working tree's exported `search()` with an injected single-source
  lookup. Same rows, order, default budget, query and title/URL overhead for each arm.
  Compare untouched production, raw provider prefix at the same per-hit caps,
  raw provider snippet without those caps (cost reference, still subject to hit and
  total limits), minimum term length 2 instead of 3, and a fixed-locale
  `Intl.Segmenter` word tokenizer with minimum 2. No other ranking changes,
  language switches, dictionaries, tuned weights, or case-dependent parameters.
- Freeze the corpus before measuring. Use independent topics and languages including
  spaced short and joined Chinese, non-Latin scripts, short Latin terms, ordinary
  longer words, and technical identifiers. For each topic place the fact alone
  in the middle, in the middle with a similar wrong fact first, and first with
  the wrong fact in the middle; also test only the wrong fact in the middle,
  a short answer, and a short unrelated snippet. Rotate positions, not just values.
  Middle means after 560 normalized characters with at least 560 following.
  Include separate stress controls for unbroken prose, headings/noisy matches,
  missing lexical overlap and several long hits sharing the total budget.
  Report controls separately; do not count repeated layouts as independent topics.
- Gold and distractor are complete, unique, literal assertions including scope and
  value. Score only the excerpt under the expected URL in the **returned text**,
  never a title, URL, query echo, isolated value or another source. Count correct,
  distractor exposed (including both), both, distractor without correct on positives,
  and distractor exposure on negatives separately. Also count clean correct (no
  distractor). Exposure is not an assertion of model error. Short unrelated results
  must be unchanged, not silently suppressed; unrelated text still costs bytes.
- Count full response Unicode code points, UTF-8 bytes, UTF-16 budget units, and
  injected calls beyond one per query. Require preserved citations, budget compliance,
  no external requests and zero extra calls. Retain per-case inputs, labels, output and
  scores in reproducible stdout. Inspect paired losses as well as totals.

## Adoption screen

Advance only if the spaced Chinese middle refund case and overall positive coverage
improve over production, with no lost positives, no increase in distractor-only positives
or negative exposures, no drop in clean correct, unchanged short controls, and no more
than 10% aggregate growth in either characters or bytes. Include stress cases in the
screen; show the regular matrix separately. The 10% is an experiment guardrail, not a
product requirement. Report counterexamples even for a passing arm. A pass warrants
further validation only, not shipping: this measures evidence availability, not
answer correctness, actual tokens, search quality or savings in subsequent calls.
