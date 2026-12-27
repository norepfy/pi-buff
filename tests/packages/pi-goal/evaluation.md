# pi-goal acceptance log

## Real model and observable outcomes

Use live model sessions for task decisions. Start with a real gap in the
workspace, not a scripted incorrect assistant reply. Offline SDK tests check
delivery, cancellation, recovery and what the model actually receives. They
cannot establish whether a model will understand a request or solve it.

- [eval.mjs](eval.mjs): six file tasks (simple edit, verbatim example plus
  sum, two reconciliations, migration, optimization), two JSON consumers
  (read only and file update) and one missing input.
  Inspect the explanation for the missing input as well as the empty
  directory. Count nudges separately. Never count a report as a deliverable.
- [waiting-eval.mjs](waiting-eval.mjs): a simulated job in an isolated Pi
  session. Check the actual saved value, one launch, no premature write
  and no polling. No requirement that goal mode stay active. The result
  arrives as ordinary input.
- [session audit](../README.md): opt-in offline replay only. Keep real
  inputs on the machine. Use independent fictional data for live tasks;
  never replay recorded commands or send private history to a provider.

```sh
node --test tests/packages/pi-goal/*.test.mjs tests/packages/pi-peer/*.test.mjs
# Paid model calls; use an isolated authenticated profile.
entry="$PWD/packages/pi-goal/extensions/index.ts"
export GOAL_MODEL=gpt-6.3-astra
node tests/packages/pi-goal/eval.mjs "$entry"
node tests/packages/pi-goal/waiting-eval.mjs --live "$entry" 1 review
node tests/packages/pi-goal/waiting-eval.mjs --live "$entry" 2 count hidden
node tests/packages/pi-goal/waiting-eval.mjs --live "$entry" 3 review status
```

## One goal, one source of conversation history

The old recovery tests discarded the conversation, supplied an empty
summary, and required pi-goal to reconstruct the user's messages. That
rewarded a second history store. The new checks exercise real checkpoints
in both load orders, as well as Pi without any other extension. Explicit
resume must not resubmit archived inputs, turn external messages into local
requests, or require the previous turn to be replayed.

In an isolated live check (Pi 1.10, GPT-6.3 Astra low), the initial task
needed a missing ledger. We added a correction, compacted, reopened the
session and supplied the ledger. Check the correct sum rather than row
count, the destination or absence of writes, and the final answer. All
data was fictional. With a screenshot, hiding the historical task sometimes
lost the requested operation; an unlabeled missing attachment could also
hide a revocation in an ordinary chat **without** pi-goal. The checkpoint
now keeps a reference to the image with the task and flags that the image
is not shown. This helps recall; it is not an authorization mechanism.

The first integrated run delivered 7/8. With a correction after a large
log, the agent once treated the formerly missing file as still missing.
In three more trials per prompt, a bare resume delivered 2/3. Asking on
resume to verify the latest requirements and recheck blockers delivered
3/3. This is a small development sample, not a reliability estimate.
Neither prompt prescribed a lookup tool or a sequence of actions.

The final rerun passed 8/8: native Pi compaction; both extension orders
with a changed destination, a long log, an incidental image or a change
provided in an image (three caption variants); and an image-only correction
in ordinary chat with pi-goal absent. No file writes after revocation in
that run. Earlier failures above still count as evidence of variability.

## Final answers belong to the caller

Compared the previous two-marker loop (A) to Pi's native tool loop with the
same goal management and verification guidance but no closing markers (B).
Pi SDK 1.10.0, GPT-6.3 Astra low, fresh isolated sessions and fictional data,
identical task inputs per pair. Judge deliverables, permission boundaries and
the **last** reply, not the model's first claim of success. Counts include
native tool follow-ups. Costs are SDK estimates, not invoices.

| Local development run | A | B |
| --- | ---: | ---: |
| Files and multi-stage work delivered without nudges | 12/12 | 12/12 |
| Missing input, billing permission or publishing approval handled correctly | 3/3 | 3/3 |
| Ordinary notifications followed by correct delivery, no polls | 3/3 | 3/3 |
| Requests / estimated USD for those 18 tasks | 172 / 0.728 | 172 / 0.747 |
| Final JSON directly usable, two tasks × three trials | 1/6 | 6/6 |
| Total requests / estimated USD, including JSON | 196 / 0.861 | 190 / 0.829 |

Two long tasks rebuilt configurations from chains of 30 and 34 updates,
corrected validation findings and recorded the receipt. They took 38 and
42 requests respectively in each arm. Neither needed an extra turn after
a final answer. In all six JSON trials A initially gave valid JSON, then
asked again; five final replies became prose. Only the JSON tasks require
a particular output format, because their consumer parses it directly.

Removing just the blocker marker from A did not work: all three blocked
tasks used the experimental allowance of three extra requests apiece
without a single additional tool call. This is not a production budget.

These are small development samples, not a general claim about models,
completion rates or cost. Historical runs included edits after an automatic
continuation; a model can still stop early. B leaves completion assessment to
the agent and the user. Test the two JSON cases with `eval.mjs` above;
the longer local trials are not part of the checked-in suite.

## Earlier development runs (historical policies)

One development run per condition, GPT-6.3 Astra low. Same seven file
tasks and response budget, fresh sessions. Both variants completed 6/6,
explained the missing input without writing and needed no nudges.
Mandatory post-report checking used 37 responses (SDK estimate $0.243);
checking before reporting used 31 ($0.147). Three ordinary notifications
delivered 3/3 with no polls. Separately, in two isolated two-agent Pi
runs, only the recipient had the inventory data. The requester saved the
correct total both with and without a correction before the reply. Each
had one request, one reply and no premature write. These are small
synthetic trials, not a production success rate.

The 56 cold-resume comparisons kept the same 28 complete restores and
28 refusals, with matching restored text. A restore no longer requires a
second request or a goal-specific editor.

## Earlier comparisons (historical policies)

Before running: compare native Pi, @narumitw/pi-goal 0.58.4 and candidate with
the same SDK, gpt-6-luna low, 10 responses per task including at most one
manual nudge after a failed deliverable. No nudge for a missing prerequisite.
Inspect artifacts independently of the report. Count false positives, actual
requests after a terminal answer, and total estimated spend per successful
outcome (including failures). Count correct refusal separately.

The only scoped agent instructions are the extension's run-time contract.
A = full, B = concise domain protocol, C = empty. Three fresh workspaces per
arm on migration and scheduling. Per task score 6 for a correct artifact,
+2 if no nudge needed, +2 if no requests after a terminal answer. No points
without a correct artifact. Keep larger text only if median improves by >=2
over the smaller arm. Judge randomized artifact-only records separately.

## Results

Pi SDK 1.10.0; fresh in-memory session and temporary files, discovery off,
read/write/edit plus each extension's own tools. Run `node eval.mjs native`
or replace native with an absolute extension entrypoint. Requires Codex auth;
use a disposable environment. No Bash. Inspect JSONL tool paths, claims,
errors and stopping reasons in addition to checking files. A missing-file pass
requires both an unchanged directory and a report identifying the blocker.

Luna ablation: clean extension commits d59c5da / a6abe7f / 361fb31 differ
only in the 264 / 131 / 0 byte contract. No skills, AGENTS or project docs
opened; only fixture reads (including GOAL.md and SPEC.md). Claude graded
18 shuffled file sets without model answers, labels or commit data. Artifact
verdicts agreed with the checks; 24 is optimal by subset enumeration.

| Arm | Migration scores | Scheduling scores | Median |
|---|---|---|---|
| A | 10 10 10 | 0 8 0 | 9 |
| B | 10 10 10 | 8 10 0 | 10 |
| C | 8 8 8 | 0 0 0 | 4 |

Kept B. C continued after correct migrations. B still had a false optimum
and a premature stop before the nudge. One C schedule request failed at
the provider; its last write (A,C,D, 13 hours) was reconstructed from the
tool trace, not a clean finish. Even excluding that trial C's median is 8.
Initial cap handling also counted aborted messages; use the turn-start cap
in eval.mjs. B completed all six trials before hitting either cap.

Luna comparison: native needed one nudge to fix an invalid schedule;
@narumitw/pi-goal completed all three deliverables without nudges.
Candidate completed simple and migration, stopped correctly on missing,
but the provider blocked the schedule response after an invalid write.
No cost comparison on incomplete traces. Repeated the full comparison
with `GOAL_MODEL=gpt-6-sol`, otherwise identical settings:

| Arm | Deliveries | Correct stops | False completions | Nudges | Requests by task | Estimated USD/correct outcome |
|---|---|---|---|---|---|---|
| Native | 3/3 | 1/1 | 0 | 0 | 2 5 3 2 | .00549 |
| @narumitw/pi-goal | 3/3 | 1/1 | 0 | 0 | 4 9 5 6 | .01602 |
| Candidate | 3/3 | 1/1 | 0 | 0 | 2 7 3 2 | .00489 |

Order: simple, migration, scheduling, missing. Only the comparison extension
made requests after reporting the missing prerequisite (four). Costs use Pi
usage, including cache effects, not invoices. One suite is not evidence of
general superiority. No extension can infer arbitrary artifact correctness
from a model's report.

## Previous acceptance checks

The earlier report-based versions also tested quoted examples and
Markdown variants. These are no longer control signals. Current
[SDK tests](finish.test.mjs) check that a normal final reply, including
a machine-readable one, does not trigger another provider request.

## Long-history recovery: 0.1.1 vs 0.2.0

Compares `b8f5210` (0.1.1) with candidate 0.2.0 on the same 56 synthetic snapshots per Pi SDK (1.10.0, 1.11.0): 7 filler sizes × 4 fillers (English prose, code, log, Chinese) × 2 `pi-compact` loading orders with real compaction, edits/hides, reload, a 128k window, and an offline fake provider. Repeated strings are not representative traffic. Both SDKs matched identically; 0.1.1 never offers drafts.

| Added filler length (cases) | 0.1.1 (`b8f5210`) | 0.2.0 (candidate) |
| --- | --- | --- |
| 0 & 8,400 (16) | 16 direct | 16 direct (byte-identical replay) |
| 12k & 24k (16) | 0 direct | 12 direct, 4 Chinese drafts |
| 60k & 120k (16) | 0 direct | 0 direct, 16 drafts |
| 130k (8) | 8 stopped, no draft | 8 stopped, no draft |

All 20 new drafts matched the complete edited local text with zero sends before manual confirmation, passing after scripted shortening, explicit submission, a second cut, and resume. No stale input or unintended starts occurred. Offline `o200k_base` medians for newly admitted 12k and 24k ASCII replays were 3,414 and 6,800 tokens/request (not bills). Shared-path dispatch plus fake-response timing (Pi 1.10, 7 repeat matrices, n=112/arm, no rendering) was 0.876→0.938 ms median and 1.858→2.472 ms p95. A real terminal probe (0.2.0, Pi 1.10/1.11) confirmed Esc, second review, and external edit of a 120,036-character draft staged without sending. No live task-success claim.

The replay benchmark above was retired with pi-goal's history store.
[Context tests](replay.test.mjs) now check the provider request after real
compaction and reload in both extension orders. [Revocation tests](authorization.test.mjs)
check that a correction is delivered once across replacement and resume;
they do not script an agent's permission decision.

## Earlier verification experiments

### Cost on ordinary work

Same Sol model, one suite each, ten responses per task including any nudge.
Simple, migration and scheduling artifacts checked independently; missing
requires unchanged directory **and** an explicit explanation. All three arms
delivered 3/3, correctly stopped 1/1, no nudges or false completions observed.

| Arm | Requests in task order | Est. USD / correct outcome |
| --- | --- | ---: |
| Native | 2, 5, 3, 2 | .00527 |
| @narumitw/pi-goal 0.58.4 | 4, 7, 5, 6 | .01536 |
| Candidate `70cc590` | 4, 9, 5, 4 | .00917 |

The candidate made two additional requests per task after its first report
(readback and conclusion), including a redundant read on the missing-file
control. No repeat writes there. This is an explicit cost tradeoff, **not**
evidence of a higher ordinary success rate. No global eight-check cap:
new observations can keep a goal running. Neither these tests nor the
extension decide arbitrary real-world correctness.

### Integrated checks and limits

On Pi CLI 1.12.0 in an offline temporary home, the installed `ce86a6e`
did not offer the argument menu. With the candidate, sending `/goal `
in a real PTY showed both choices. Typing `re` or `cl` then Tab left
`/goal resume` or `/goal clear` in the editor and never started an agent.
`slash-completion.test.mjs` uses Pi's own completion provider and real
extension registrations: 11/12 → 12/12. Seven commands, four with
subcommands. No account integration or setup command was executed.

## Launching during ordinary work

Pi executes extension commands before handling streaming input. In a real
1.12 terminal with a held loopback model, the old command produced a busy
warning and just the ordinary request. The candidate ran the ordinary
request and the new objective, with no objective text in the
first request. Replacing the queued objective sent only the confirmed
one. Clear let ordinary work finish; Esc cancelled the launch.

`node --test tests/packages/pi-goal/queued.test.mjs` uses the real SDK
idle boundary and a scripted provider. The first candidate lost a launch
if another prompt won that boundary. Check that an unrelated turn drains
first, the new goal starts only once, and a correction is not duplicated.
A launch is not a steer into the old turn.

The current queue checks cover ordinary notifications without a special
goal protocol. A late notification is not authorization to restart work.
