# Peer / Lark boundary: pre-change observations

Snapshot label supplied: `9137c137fdd741a3` (not a Git ref here). Root HEAD
`28c66de2`; Peer, Lark and Wake HEADs `dc8fbf53`, `4f39b625`, `013509c4`.
Before and after the probes, SHA-256 prefixes of their dirty `git diff`
streams were `6c83f90546dd`, `0cc3b3423424`, `80beceec9333` respectively.
Lark also had untracked demo.ts and flow.ts. No reset or patch applied.

Ran two batches of three assertions via `node --import tsx --input-type=module`
from `tests/packages/pi-lark/test` with the setup portion of interop.test.mjs
(SHA-256 prefix `a83a2ae5429f`) on stdin, isolated HOME, TMPDIR and Pi dir,
Node v26.12.1. Real Pi sessions, SQLite delivery, worker socket, controller,
Wake inbox; scripted provider, polling and transport. **0/6 passed**.
Arrays below are actual final transport contents, not model intentions.
Five probes identify missing outcomes. The sixth deliberately tried to
expand a thread-only reservation and **must remain denied**. The old API
did not promise cancellation, rerouting or future authorization.

| Script (in order) | Observed on the dirty snapshot | Required boundary |
| --- | --- | --- |
| Ask reviewer; stop with empty assistant text; reviewer answers report | `["（无文字回复）","report"]` | Silent choice leaves just the report. |
| Ask with processReply; on raw result ask third by name with processReply; third has proof | Third got 0 calls; tool errored; `["initial","intermediate"]` | Third gets one scoped task; return synthesis, not intermediate. |
| Reviewer tells progress on thread, ends turn with intermediate, later explicitly replies final by ID | Later reply errored; `["initial","intermediate"]` | Progress must allow the later final and not publish intermediate. |
| Direct ask, then same actor asks on same thread with processReply before either answer. Receiver answers both IDs separately. | Both requests reached one thread; `["initial","changed","raw","synthesis"]` | A deliberate revision must supersede the pending raw return, without conflating independent work. |
| Initial chat tries defer with name + wakeId; matching wake tries ask | Reservation rejected (thread required); wake denied; peer got 0; `["initial"]` | A live authorized reservation can cover later work, not an unreserved wake. |
| Park a processed result on a valid thread; matching wake tries ask by another name | Restricted to reserved thread; third got 0; `["initial","No separate final reply was available for this request."]` | Different recipient needs prior scope. This is also a negative control: **do not** turn an ordinary parked thread into blanket authority. |

The probes used distinct first-turn acknowledgements to isolate routing from
silence. They did not exercise a live model, an external account or real panes.

## Rerun the outcome matrix

From the checkout root, with existing dependencies:

```sh
(
  cd tests/packages/peer-lark-boundary || exit 1
  d=$(mktemp -d) || exit 1
  trap 'rm -rf "$d"' EXIT
  env -i PATH="$PATH" HOME="$d" TMPDIR="$d" PI_CODING_AGENT_DIR="$d" \
    TSX_DISABLE_CACHE=1 node --import tsx --test *.test.mjs
)
```

These are end-state checks, not a replay of obsolete call shapes. In
particular, routing now uses `route` on the outgoing request ID; an ordinary
follow-up on the same thread need not supersede another request.
`outcomes.test.mjs` covers the resulting bubbles, peer inputs, held
requests, changed returns and reserved first contact. `controls.test.mjs`
covers live authority, personal cards, isolation, stop/reset, revocation,
deduplication and thread-only reservations. The fake transport records
transient writes as well as the bubbles left after updates and recalls.
A silent final does not prove that no transient progress was visible.
`/new` tests old-socket retirement, not replacement-pane startup.
Revocation cases deliberately let the controller observe the revoked
configuration before restoring access.
