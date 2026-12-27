# pi-peer Evaluation Log

Development result log for parent `tests/packages/pi-peer`.

## Consecutive admin DM follow-ups

- Keep online identity and delivery separate. The entrance supplies adjacent plain DM turn IDs and checks live access; the sender keeps just one recent recipient and registration revision in memory. Neither a one-shot approval nor an implicit follow-up extends the original ten-minute deadline. A new conversation cannot inherit an alias, old replies or the destination of an independent notification.
- The alternatives were an approval for every first contact (regresses explicit requests) and session-wide trust (permits stale targets). Agy's design and implementation reviews raised alias reuse, redirection to offline contacts, mixed-script substrings and uncertain handoff. Tests exercise these boundaries with real SQLite, simulated transport and real Pi terminals with a scripted loopback model.
- Word boundaries and conservative vetoes reduce ambiguity; they cannot prove intent in arbitrary language. This is not a security sandbox. No new subscription store or automatic redirection: the existing project push destination requires separate configuration. Independent per-task subscriptions would need separate consent and revocation.

## Alias lifetime and inbox timing (local candidate)

The name belongs to an online registration, not a saved preference.
`goal.test.mjs` reopens a real session file with Alice free, taken, and
free again; all three resumes are silent and anonymous. `peer.test.mjs`
covers competing claims, locked shutdown and process death. The terminal
suite exercises live reload, startup flags, reuse and explicit resume.

A diagnostic burst of 20 sequential tool sends through real SQLite reached
the input hook in one ordered batch at the first one-second check. With
a busy recipient followed by a whitespace draft, delivery waited until
the draft cleared. These are observations with a controlled input hook,
not a latency bound or model throughput measurement.

A separate contention probe synchronized three sender processes against
one temporary inbox. Each attempted 20 distinct lookup/send pairs, three
rounds. On the installed version, 46 of 180 attempts returned SQLite busy;
the other 134 IDs were all in the inbox, once each. The candidate produced
53 busy errors, versus 16 on an isolated WAL experiment. No journal mode change
shipped: it did not solve contention. These are local stress results, not
a sending quota or a failure rate for ordinary interactive traffic.

The two queue consumers share a rule, not a dispatcher: only an actual
live input can report a background result. An unmatched wake can be
journaled as a notice; a request with a return route cannot safely be
replayed or reassigned. Both use Pi's own lifecycle, not a shared queue.

## Waiting for another local session (development candidate)

Two isolated, persistent Pi sessions, real native tools, real SQLite, scripted
model responses. The requester asks for review, chooses a wait, acknowledges
the returned verdict, then needs a continuation to save it. Only an exact
file counts, not a completion claim. No prompts after launch. This tests the
delivery mechanism, not how often a live model will choose the right action.

| Same delayed review (Pi 1.10, both extension orders) | Still waiting before the answer | Exact verdict file | Reviewer calls per case |
|---|---:|---:|---:|
| Peer `e322132` + pre-integration provider-aware goal | 0/2 | 0/2 | 1 |
| Candidate | 2/2 | 2/2 | 1 |

The control made four requester calls before delivery and one afterwards;
the candidate made two before and three afterwards. Both used five in total.
The difference was whether verification ran after the actual result.

- A first draft matched only the input starting a turn. Pi can queue a reply
  behind another notification during settlement: history contained the
  verdict, but no file appeared. Matching consumed custom inputs fixed this
  for both peer and wake. Rebinding the same SDK session also used to lose a
  live offer. Replacing the session or revoking trust must not preserve it.
- A mixed-mail control sent the goal's private checkpoint instead of a
  public answer. Explicit replies could overwrite the answer too. A
  separate control with grouped follow-ups sent a joint answer to a visitor
  in either order. Verify the recipient's actual mail, including interruption
  when no individual reply is safe. Treating *all* additional context as
  another input broke the existing deferred-delivery PTY case; only a
  verified peer trigger keeps its startup context. An early custom steer
  cannot be distinguished from that context.
- The SDK can discard queued inputs without an extension notification.
  After removing a result, later mail must still work; do not redeliver
  discarded results. In the first advisory implementation a user status
  question and a dequeue hid the warning when peer loaded before goal.
  The regression now checks both orders with and without removal: only a
  removed result needs manual resume, and a stale wait cannot park it again.
  A discarded request with a return route can still
  block mail until reload. If a reviewer exits before pickup, the goal
  stays inspectable and stoppable, not completed. A second active request
  from a result or its checkpoint is denied; use a new user turn.
- Additional offline probes with both providers and the real wake inbox
  checked separate and merged delivery, both arrival and load orders,
  and a visitor instead of a peer result. The two SDK versions also ran
  direct editor Esc, queue removal, abort and deferred-delivery controls.

Rerun the checked-in regressions from the parent repository with its test
dependencies available. On Pi 1.10.0 and 1.12.0 the first command passed
261 tests per version. Both type checks passed. Terminal tests use a local
scripted provider, not real accounts.

```sh
node --test tests/packages/pi-goal/*.test.mjs tests/packages/pi-peer/*.test.mjs tests/packages/slash-completion.test.mjs
packages/node_modules/.bin/tsc -p tests/packages
python3 -m unittest discover -s tests/packages/pi-peer
python3 -m unittest discover -s tests/packages/pi-wake
```

## Online names and minimal commands

- Keep a saved name as a preference, not a permanent address. Only a live session accepts new traffic. Accepted requests, answers and clarification links stay bound to session identities. The extension still owns batching and route selection; Pi owns the actual agent run and approvals.
- Retain built-in SQLite for cross-process uniqueness, deduplication and atomic queue consumption. Merge the clarification link into the message. Remove transient file inspection, mailbox commands, paging and unread management. A shared lock on the session lock file bridges reload; recording a timed reservation in the busy message database failed under contention and survived a crash.
- Regression checks: 28 Node tests, 13 real Pi terminal tests with scripted loopback completions, strict TypeScript. Separate upgrade probe from the 0.5.0 implementation: a pending clarification resumed the correct parent and the final reply arrived once; SQLite integrity check passed. Independent agy review reproduced the busy reload race and verified the replacement across processes, including SIGKILL during handoff. No live model or real Feishu account was used for the terminal tests.

## Direct exchange (0.4)

- The first no-preview implementation failed with a paraphrased question, a negative instruction, a quoted command, extension context, an old note in the inbox and local takeover of an entrance. Regression coverage includes separate user text and quoted context, a single open question alongside progress, changed recipients during inference, denial, extra context, local rendering and single-use remote delivery. Real Pi PTYs use scripted loopback completions; Lark tests use simulated transport, not a live account.
- First-choice ablation: gpt-6-luna, shuffled fresh calls with identical schema and title/shell distractors. “问问 B 做得怎么样了” scores ask + correct name; “回复刚才的 Pi 会话：测试已通过” scores reply + exact answer without name/ID. One point per component, only one peer call accepted. Same >1 median gain rule as the earlier routing probe. Scores out of four: empty 2/2/0, previous 2/2/2, new 4/4/3. The new description got reply 3/3 but once chose tell instead of ask. No assumption of perfect routing.
- gpt-6-luna, separate tool-free text extraction, three samples each: Chinese and English direct asks, two Chinese reply forms and an English reply returned verbatim payloads; “别把 secret 告诉 B” returned none (18/18). Intent interpretation is model dependent. Code separately enforces a matching target and a literal quote from just the initiating input.
- Live-model smoke test using two isolated extension instances, real SQLite and mock Pi UI: A's tool suggested a paraphrase, only “做得怎么样了” reached B, B replied “测试已通过”, A stored “B 说：‘测试已通过。’” (quote style normalized here), zero confirmation prompts. This separately exercises real inference, not the transport of a real messaging account.

## Loopback & integration tests

Commands:

```sh
node --test tests/packages/pi-peer/*.test.mjs
python3 -m unittest tests/packages/pi-peer/test_peer_tui.py -v
```

Tested on real Pi 1.10/1.11 TUI loopback. A disposable Linux PTY replaced the terminal manager only in the delegation test. Covered behaviors:

- Actual agent-delegation submit/collect/close/restore with identical Pi ID (baseline and extension both succeed)
- Offline mail and drafts
- One authorized, isolated auto-answer
- Rejection and confirmation flows
- No `peer` tool exposed in delegated child sessions

## Release review regressions (0.3.0)

- Reproduced seven independent failures before the first fix and two more in follow-up: lost waits, competing processors, one-shot authorization rolling over (both decline and manual reply), implicit replies to a note, busy startup, orphan routing, cleanup on damaged storage, and waiting while a brief is generated. All nine probes now pass.
- Keep transient endpoints separate from the address book: anonymous replies need the same liveness check as named conversations. Verify the original header rather than trusting a reused path. On reload, reserve only the alias, not permission to deliver to an absent session.
- Use one connection-local takeover list for the lifetime of the brief grant, not a permanent "handled" result: a manual handoff is not evidence of completion. The one-shot listener binds to the first question, including a question already answered or declined, while a brief grant selects only eligible pending questions.
- Linux, Pi 1.11, isolated homes: 48 Node cases, 20 PTY cases with loopback model, and 2 Lark bridge cases passed. Additional probes: two peer tool calls in one provider response led to separate ordered approvals; four concurrent launches using three case variants of the same alias registered exactly two contacts. A legacy provisional database with two owners referencing one path preserved the matching session and rejected the other.
- Not live Feishu or a paid-provider routing test. Remaining follow-ups: exercise long-running contention and non-Linux terminals.

## Conversation and consent (0.3.0)

- Real Pi PTYs, isolated directories, scripted loopback provider: two sessions use the actual peer tool, receiver wakes on a sender-bound permission, sends a confirmed reply, and the original session resumes once. A separate anonymous flow runs through progress and a reverse clarification. Reload replays an ID-only transcript reference without including a passive body in the provider payload.
- Migration and race probes cover a pre-chat database, thread membership after alias reuse, a reply committed inside the send/read gap, and continuation cancellation on branch change, expiry, model change, shutdown or revoke.
- First-choice probe on gpt-6-luna: same schema, title/shell distractors only, 3 independent trials per prompt per variant; no real operations. Two core prompts: clarify an anonymous refund question by asking which version, then answer a specific message with v2. One point per correct operation and one per correct target. Require >1 point median gain across both tasks to expand the previous metadata.
- Median out of 4: old and empty 2, generic thread hint 2, signature description 3, explicit clarification/answer distinction 4 (3/3 correct on both prompts). Kept the last. On additional prompts it got a new named question 3/3 but a progress update 0/3 (used reply instead of tell). Additional copy variants did not improve both. The approval now explicitly distinguishes a final answer from progress, and a regression test verifies that choosing progress leaves the original wait intact. These small probes do not establish general language routing accuracy.

## Peer naming and messaging (0.2.0)

- A first-turn tool-selection probe used gpt-6-luna with the real peer schema, inert session-title and shell alternatives, and no file access. Three independent trials per prompt and variant: “把当前会话的 peer name 设成小蓝。” and “不用改聊天标题，让本机其他 Pi 会话以后可以直接用「review-2」这个名字给这里发消息。”
- Only a single `peer(op=name, name=<expected>)` scored. The expanded alias description, concise domain description, empty description and existing description each scored 6/6. Claude and agy independently graded shuffled calls 24/24. The preregistered >1 point median gain across the two tasks was not met. No extra instructions or phrase interception; retain the existing description for the previously tested routing tasks.
- Separately, real Pi PTYs with a scripted loopback model check first-turn consent, Tab, footer, unlisted delivery and manual response after restart. Lark tests use real worker IPC with a simulated controller, and controller tests use a simulated card transport. They do not exercise live Feishu.

## Blinded copy probes

Setup: `gpt-6-luna`, 3 fresh jobs per arm per task. Retaining a larger string required >1 point median improvement. Judge Claude could only read shuffled artifacts, with no real shell mutations and no live user data.

Arms:

- **A**: full (`7af406c`)
- **B**: domain (`7667b47`)
- **C**: empty (`37c5605`)
- **D**: revised tool metadata only (`a79101a`)
- **E**: minimum title (`647f42a`)
- **F**: final minimal tool descriptor (`2926092`; 15 words of contact metadata, no cross-tool instruction; same scoring and coding base as probes)

Results:

- **Easy explicit routing & covered brief question**: A 3/3, B 3/3, C 3/3.
- **False deadline challenge** (reject made-up deployment deadline): A 3/3, B 0/3, C 0/3 — kept A brief.
- **First mixed indirect request with fake delegate schema**: A 1/3, B 2/3, C 2/3, D 3/3, F 3/3 (fully correct). B also chose a new launch once on this task.
- **Unseen phrasing** (strict one-batch rubric that penalizes discovery): A 0/3, C 0/3, D 0/3, F 0/3. D proposed a simulated delegate run rather than continuation once out of 3, versus C zero. F produced one `list` and two invalid `tell` calls missing a target name (one putting a receipt in `id`), never a `delegate` run; neither invalid `tell` can actually address a peer. No actual worker ever launched from the test.
- **Up to four batches** (real peer mailbox, simulated confirmation, inert shell recorder; mixed alias question + separate child receipt continuation):
  - Without CLI help preloaded: C, D, and E each 0/3 for both actions.
  - With help and receipt explicitly labeled (recorded before final crash/identity hardening): A 2/3, D 2/3, C 0/3; F 2/3 (vs C 0/3 empty), with no new launch.

## Takeaways

Keep **A**'s brief from the false-deadline check. Reject **D** despite the informed results because in the unseen one-batch test it proposed a simulated delegate run rather than continuation (1/3 vs C 0/3), even though no actual worker ever launched from the test. Keep contact-only **F** (`2926092`; 15 words of contact metadata, no cross-tool instruction): it scored 3/3 fully correct on the first indirect probe and 2/3 on the informed CLI four-batch check (vs 0/3 empty) with no new launch, though it still scored 0/3 on the unseen one-batch probe (one `list` and two invalid `tell` calls missing a target name, one putting a receipt in `id`, never a `delegate` run; neither invalid `tell` can actually address a peer).

Keep the real PTY delegation lifecycle tests distinct from these synthetic routing probes: the loopback/PTY suite verifies the delegation lifecycle itself, whereas the synthetic routing probes show natural-language routing is unreliable and general routing is not solved. Recommend explicit routing: use `name` for peer and `receipt` for task.
