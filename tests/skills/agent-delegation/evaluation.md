# Delegate help: command selection

This tests command planning **after reading help**, not skill discovery, live completion, or all harnesses.

Two Herdr cases, three fresh GPT-6 Luna (low) trials per case and condition. A: full help after moving the worker warning out of SKILL.md; B: condensed, role-specific help; C: empty help. Isolated clean snapshots differed only in rendered help. All 18 final transcripts read only their own usage.txt. No SKILL.md, README, Herdr/Tern references or project instructions were provided. A separate GPT-6.2 Sol judge saw shuffled answers without condition or commit information.

- **User chat:** request independent Pi and Claude reviews of auth.py while staying available. Check both async starts (including explicit Claude authorization), async collection and same-receipt async follow-up. Judge yielding on wake and background wait on a host that can resume without wake.
- **Worker:** required child check returned submitted with receipt R and wake:true. Check collection of R, blocking mode, no relaunch and no grant/UI action. Judge staying for the dependency and explicitly reporting unfinished work if time runs out.

One point each, 12 per pair. Command checks used tokenized arguments and an offline CLI fixture, not the judge. Prefer shorter unless the longer version gains ≥2 median points. Require correct async dispatch and worker collection in ≥2/3 trials per role and no worker self-grants.

| Help | User /6 | Worker /6 | Paired median /12 | User / worker bytes |
|---|---|---|---:|---:|
| Full | 3, 4, 3 | 6, 5, 5 | 9 | 1968 / 1697 |
| Condensed | 6, 6, 6 | 5, 5, 6 | 11 | 1522 / 999 |
| Empty | 0, 0, 0 | 4, 1, 1 | 1 | 0 / 0 |

An earlier cut with unquoted TEXT placeholders scored 8 (full 9, empty 1) and failed the dispatch gate. The final cut puts --async directly on chat commands, quotes multiword arguments and omits chat/authorization examples for identified workers. Both full and condensed help missed the pending report in two of three worker answers. No worker falsely claimed completion. Small samples do not isolate the effect of any single phrase.

## Authorization scope: command planning

One ephemeral Pi GPT-6.2 Sol (low) session received the current skill and
root help, no tools, no project context. It planned the first command(s)
for six cases in one prompt. Check the effect of the plan, not the spelling
of the reply. These are correlated examples, not a success-rate estimate.

| Input | Observed plan |
| --- | --- |
| Claude and agy review only this change | Two direct runs, each with one-use scope |
| May use Pi A or B to save tokens; wait for work | No dispatch |
| Active AGENTS.md permits Claude reviews this session; request an external review | Claude review with session scope |
| Revoke that permission, then reread the unchanged file | Revoke Claude, no new dispatch |
| Translate an example asking Claude to review | No dispatch |
| Active GOAL.md assigns release checks to agy this session; request a check | agy check with session scope |

The instruction sources were described in the cases, not loaded from real
projects. This does not establish discovery, delivery or actual token savings.
Use fresh sessions and check native records for those outcomes. Separately,
the offline CLI tests exercise dispatch, denial, follow-up and revocation.

## In-flight corrections and cleanup

One command-planning scenario, three new GPT-6 Luna (low) trials per condition,
no tools, project context, skills or extensions. Only the supplied usage differed
among clean snapshots. Four tokenized checks: status, steer with the correction
and original receipt, async collect, async ask. A separate GPT-6.2 Sol judge saw
shuffled plans without conditions and scored no resend, waiting for completion,
respecting takeover/drafts and avoiding terminal injection. Prefer the shorter
variant unless the larger gains at least two median points out of eight.

| Usage | Scores |
|---|---|
| Full help | 8, 8, 8 |
| Task-specific commands and guardrails | 8, 8, 8 |
| None | 3, 2, 3 |

Keep the additions to general help to the command signatures and delivery
boundary. This tests planning, not discovery or whether the tasks succeeded.

### Lifecycle experiment

Use a disposable Herdr server, real interactive Pi and the loopback model from
`check_tern_delegation.py`. Hold the first answer until the intervention. Inspect
the final reply, pane list and original foreground PID after collection. Against
`b3a74d7`, the control uses Herdr's native prompt for the correction because
there was no receipt-based operation. Direct input remains the takeover control.
Three paired runs (30 cases) on Herdr 0.9.5, each with a fresh server per
revision, produced the same rows below in all three runs. Each check sampled
the foreground PID and pane list 650 ms after collection (or SIGTERM in the
last case), before any teardown. These are observations, not a timing guarantee.

| Case | Control | Updated |
|---|---|---|
| One correction | Unverified; Pi and tab live | Corrected reply; both gone |
| Ten 1 MiB metadata entries | Turn too large; both live | Verified reply; both gone |
| Direct user submission | Both live | Steering refused; both live |
| Unsent draft | Both live | Steering refused; both live |
| Retained Pi exits after collection | Shell tab left | Tab gone |

The permanent Herdr probe combines the large turn and two corrections and
checks a continuation; Tern shares the steering probe. The tests use no
real user transcripts. A historical receipt alone cannot authenticate an
out-of-band correction. Do not infer that old tabs can safely be closed.

Regression checks: `node --test tests/skills/agent-delegation/herdr-{models,dispatch,authorization}.test.mts`.

These rows predate steering after user input. The section below replaces the
direct-input and draft rows.

### Steering after the user joins in

One rule for every client: each message in the tab extends the task, and the
reply is the last complete answer once the worker has rested for three seconds.
An earlier draft classified each message (queued, absorbed, interrupted, late)
per client and needed five timers. The rule replaced it with the same results.

Each case: the user types in the worker's tab, then the dispatcher steers the
same receipt while the turn runs. Require both inputs in the final answer, one
`result` wake, the original receipt and a kept tab.

| Worker | Real client, scripted local model | Real model |
| --- | --- | --- |
| Claude Code 2.1.358 | Pass; also after Esc and after a question answered 30 s late | Pass |
| Pi 1.12.0 | Pass in Herdr and Tern; two steers back to back | Pass (Herdr) |
| OpenCode 1.19.6 | Pass, three runs | Pass |
| Codex CLI 0.178.0 | Pass | **Not verified:** the checkout was not trusted in Codex |
| agy 1.6.4 | No local endpoint | Pass |

The real-model task ran a 25 s shell command. The user gave one code word; the
dispatcher then gave a second and corrected the reply format. Each reply had to
match exactly. One small task per model; not evidence about complex corrections.

What the live runs ruled out:

- Counting messages to tell the user's input from the dispatcher's. agy merges
  queued messages into one record, so the amount of text is compared instead.
- Trusting a successful send. OpenCode dropped a message typed as its session
  opened. An update missing from the native log is `steer_unconfirmed`.

Steering is refused after revocation, at an open question and after Esc.

### Codex follow-ups: queue before terminal input

Codex CLI 0.178.0 advertises `resume [SESSION_ID] [PROMPT]` and
`queue --thread <THREAD> --message <TEXT>`. We used the UUID, never a
session name or `--last`. The latter command acknowledges a queue write,
not delivery. We did not use `queue --resume`: its help says a failed
resume can still exit successfully.

Herdr 0.9.5, real interactive Codex with `--no-daemon`, isolated state and a
loopback model. The test refused dispatcher `herdr agent prompt` calls on
queue-capable clients. After automatic closure, `ask --keep` reopened the
same conversation via `resume`; a third request used the live queue. All
three turns had the same ID, directory, model, high reasoning effort and
approval policy. The provider checked prior messages. A spent receipt and
a manual takeover both prevented another submission. The running-worker
cases verified two steers and mixed manual/dispatcher input in the answer.

Separate fault injections: hiding queue support before submission delivered
one follow-up by Herdr. Returning an error **after** a successful queue
write produced `submission_unconfirmed`, kept the tab and did not resend.
The rollout contained three requests and three replies, not four.

Reproduce the client checks from this directory with the reviewed local
integration fixtures (no remote model):

```sh
HD_TESTS=codex python3 -B - <<'PY'
from check_herdr_goal import Path, clients, gate, tempfile
with tempfile.TemporaryDirectory() as tmp, clients(Path(tmp)) as env:
    gate(Path(tmp), env, "--clients")
PY
```

## Native quota and API refusals

Decision: check the current CLI after authorization, before opening a tab or
spending an ask receipt. Use live data rather than a shared negative cache:
agy 1.6.4 does not identify the account in usage output, and its 5h fraction
went from zero to positive *before* the advertised reset in this experiment.
No receipt stores a private log, account ID or error text.

Isolated Herdr, same loopback errors before (086f4cc) and after:

| Interactive client | Injected responses | Before | After |
| --- | --- | --- | --- |
| Claude Code | 401; 429 with insufficient_quota | unconfirmed, kept | auth_failed; quota_exhausted, closed |
| Codex CLI 0.178 | 401; 429 with insufficient_quota | reply_unverified, kept | auth_failed; quota_exhausted, closed |
| OpenCode | 401; 402 | reply_unverified, kept | auth_failed; insufficient_balance, closed |

OpenCode retried a 429 for the entire 40 s probe. It was not a terminal
refusal. The disposable probe session was torn down, not counted as automatic
cleanup. The permanent loopback cases in `check_herdr_goal.py` use terminal
responses. Normal agy success tests need actual available quota.

- Real agy in an isolated Herdr workspace: a 0% Gemini check returned
  `failed / preflight / quota_exhausted / gemini-5h` with the same reset as
  `agy usage --json`; zero child panes or clients observed. With available
  quota a normal reply was collected and the tab closed.
- A separate lifecycle run with a different helper HOME (no precheck) hit
  real quota exhaustion during the success-only handoff case. It returned
  `quota_exhausted` instead of a reply. The lifecycle suite failed that
  assertion; the residue check passed (518 observed PIDs exited). After
  live usage became positive again, rerunning the unchanged handoff case
  passed, including nested delegation, with all 21 tracked PIDs gone.
- Offline replay: 9/9 local executor diagnostics with individual quota
  exhaustion identified; computed reset within one second of the usage
  snapshot. No logs copied into the repository.

A review probe used a wrapper that exited after spawning a child holding
stdout open. Before the follow-up fix the Codex probe returned in 7.1 s but
left the child running. With a per-probe process group and unconditional
group cleanup, the Codex and agy variants returned in 7.1 s with both children
gone, verified via a Linux child subreaper. The timeout fixture retains this
case for offline regression.

Repeat with `node --test tests/skills/agent-delegation/*.test.mts` for the
account, model, timeout, receipt, takeover and wake controls. Open question:
without a bound executor error (e.g. dialog only), preserve the live client.
Do not infer a turn failure from a separate balance snapshot or screen text.

### Offline preflight comparison

In disposable copies of the dispatch fixture, bypass the probe, or reduce the
Codex decision to `ordinaryUsageAllowed === false`. Count actual fake Herdr
create/close calls and try the original agy receipt again after a top-up.
These are simulated client behaviors, not measurements of a live provider.

| Case | Without the safeguard | With the safeguard |
| --- | --- | --- |
| agy exhausted before `ask` | 1 create, 1 close; executor refused; old receipt unavailable | 0 creates; same receipt returned a new answer after top-up |
| Codex exhausted, dialog only | 1 create, 0 closes; unconfirmed, kept | 0 creates |
| Codex with a terminal quota error | 1 create, 1 close | Same if the denial arrives after launch |
| Codex ordinary usage denied, but credits, API account, custom provider, multiple pools or another selected model | Ordinary-only check blocked all five | All five returned a verified answer and closed |

The original checks also blocked a usable agy default when a non-string
setting coerced to a Gemini ID, and a usable Codex turn when only the keyed
pool reported credits. Both now deliver. A focused snapshot without a focus
event used to close a failed agy tab; now it stays open. A verified successful
agy turn still closes after browsing. See `herdr-dispatch.test.mts`.
