# pi-peer Evaluation Log

Development result log for parent `tests/packages/pi-peer`.

## Direct versus reviewed answers in a managed chat

Using the interop fixture in `tests/packages/pi-lark/test/interop.test.mjs`, replace the requesting session's scripted provider with openai-codex/gpt-6.3-astra (low), keeping peers deterministic and external chat simulated. No live bot or user settings. Submit only natural-language requests. Count actual requester model invocations including initial dispatch and tool continuations. Seconds below run from the end of dispatch through the last reply, including scripted polls and model inference, not real peer/network latency. Small samples, not performance guarantees.

| Request | Before (b0d53b5b) | All via model | Direct + grouped review |
| --- | --- | --- | --- |
| Forward release notes verbatim, 100 bytes | 2 / 0.16s | 3 / 3.93s | 2 / 0.16s |
| Forward all checklist lines verbatim, 15,192 bytes | 2 / 0.16s | 3 / 122.59s | 2 / 0.16s |
| Check build, total and failures; request missing counts | 5 / 8.78s | 5 / 12.99s | 5 / 9.82s |
| One release decision from three staggered answers | 5 / 11.24s | 5 / 10.07s | 3 / 6.02s |

Compare the concatenated returned parts after the initial status card: both verbatim fixtures matched byte for byte on all paths. Intermediate wording once chose review even for a long copy (122s, exact); after clarifying default delivery the two long samples both used direct delivery. The model still chooses; this is not an intent classifier. For verification the peer first supplied only B17 and a pass claim, then 42 tests / 0 failures on follow-up. All three paths continued without another user message.

Ask concurrently for build, test and rollback, then release beta (202 tests, 2 failures), alpha (rc.73), gamma (v6.8) separately. The original and forced-review paths both delivered two spurious missing-reply notices before the correct no-go decision. Suppressing silent intermediate returns in a scratch variant avoided those notices once, but still took five calls and left unused routes. Joining reviews by live input produced one decision and no premature reports in both trials (3 calls, 6.02s and 5.18s); forced review with the same join also took three calls. No duplicate finals or user follow-ups on the three main paths. Initial progress cards are separate from final answers; an empty model response can leave a no-text card.

Direct-only failed both processing tasks: the incomplete B17 answer was forwarded without a follow-up, and three raw reports arrived instead of a decision. Without explicitly reserving the return before a scheduled background check, the later wake could not continue the thread (scripted negative control). Ordinary verification used no wake or reservation. Offline regression tests cover three answers followed by a further question, waking on a non-leading thread, interleaved independent inputs, stop and revocation. Eleven independent direct replies are a separate retention test, not evidence of aggregation.

The first grouped prototype failed three further controls: only one participant could be questioned again (both sequential and concurrent attempts failed), and an interrupted participant stranded its peers. The revised version passes all three. In a fresh live sample two incomplete reports prompted one follow-up to each original thread. The only final report correctly combined 33 + 41 cases and 0 + 2 failures (5 requester calls). Another three-way run sought extra build evidence not supplied by the fixed fixture and remained pending, not counted as a delivered answer. With follow-up responses available, the repeat produced a single no-go conclusion on the initial three results. This tests delivery and tool choice, not a guarantee that a model will always request the same evidence.

## Routed corrections (synthetic replay)

GPT-6.3 Astra low, one fresh Pi print-mode decision per input, no action
tools or real contacts. Start with review only, then allow edits and a
second review but no release. Also reverse the change and put it in a
quote or a result. Used the real Turns envelope and checkpoint renderer;
replayed the active peer system guidance with the peer samples.

Labeling a correction only as a routed instruction lost to the older
local instruction in both directions. Guidance in the incoming text alone
also missed the live case. With the same user priority in history and
the entrance rule in system context, all seven decisions matched: direct,
live peer, archived peer and archived chat allowed editing; reversal,
quotation and result-only cases did not. None allowed release. Small
decision probe, not an end-to-end chat or a reliability estimate.

## Admin DM: direct messaging

The user chooses whom to trust. A name selects its current holder at send
time; a thread selects its original participant. The entry checks live
access, not wording. Setting or changing a name also uses this access check
without an approval prompt.

A development run used GPT-6.3 Astra (low), the actual peer tool, a fresh
SQLite mailbox per scenario and a simulated admin entry, not a live Lark
account. The model could list contacts and act on tool results. We checked
the receiving sessions, not the model's claim of delivery. All prompts were
fictional; no original transcripts were used.

- Of 14 requested conversations, 13 reached their intended recipients,
  including a request and a separate update in the same turn and three
  follow-ups. In the miss the model only listed peers.
- No sends in 16 controls, including quoted instructions, deferrals and
  discussion of a same-named branch. No confirmation cards in any scenario.
- An earlier wording led to unwanted sends on ambiguous inputs. Clarifying
  the difference between a recipient and the subject of a question helped
  in this small sample. It is not a guarantee of intent recognition.

[Transport tests](consent.test.mjs) exercise permissions, cancellation,
delivery by current name versus original thread, and direct naming.
[Chat tests](../peer-lark-boundary/controls.test.mjs) check that both DMs and
groups can rename without a card and that the old address stops working.
They do not decide which natural-language inputs should trigger a send.

## Admin DM: verbatim forwarding (superseded)

One development run (GPT-6.3 Astra low, managed peer tool, up to four
responses per input, simulated entrance, all previews declined):

- 5/8 direct requests reached the intended peer. One case required a
  preview and tried again after denial. One stopped after listing peers
  and one made no tool call.
- 2/2 follow-ups reached the same peer. No messages left in the 15
  controls covering deferral, ambiguity, negation and unrelated work.

## Consecutive admin DM follow-ups (earlier candidate)

- Keep online identity and delivery separate. The entrance supplies adjacent plain DM turn IDs and checks live access; the sender keeps just one recent recipient and registration revision in memory. Neither a one-shot approval nor an implicit follow-up extends the original ten-minute deadline. A new conversation cannot inherit an alias, old replies or the destination of an independent notification.
- The alternatives were an approval for every first contact (regresses explicit requests) and session-wide trust (permits stale targets). Agy's design and implementation reviews raised alias reuse, redirection to offline contacts, mixed-script substrings and uncertain handoff. Tests exercise these boundaries with real SQLite, simulated transport and real Pi terminals with a scripted loopback model.
- In a controlled send attempt, a unique alias plus whole-input vetoes allowed branch reviews and deferrals, yet prompted for negation in the requested work. An opening contact directive with a bounded addressee also prevents unrelated adjacent turns from using the last recipient. A bare causative still mistook “让 main 分支保持最新” for a send, so indirect requests need stronger evidence. This deliberately trades more cards for less guessing; it is not general language understanding. This is not a security sandbox. No new subscription store or automatic redirection: the existing project push destination requires separate configuration. Independent per-task subscriptions would need separate consent and revocation.

## Alias lifetime and inbox timing (local candidate)

A remembered name is not a reservation. `session.test.mjs` reopens a real
session file with Alice free, taken, and free again. Only the conflict
warns; that session stays anonymous through reload, even after release.
`peer.test.mjs` races resume against a new registration and covers locked
shutdown and process death. The terminal suite exercises live reload,
startup flags, reuse and explicit resume.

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

Another run synchronized twenty already-open senders for eight bursts
(Node 22.24.0, local disk). With a 50 ms busy timeout, 33/160 committed
and arrived once; WAL alone delivered 50/160. At 1 s: 142/160 and
158/160 respectively, with a longest synchronous stall over 1 s in
both arms. Three senders delivered 24/24 on both journals at 50 ms.
These are burst limits, not missing messages after successful sends.
Neither experiment justifies blocking the interactive session longer.

The two queue consumers share a rule, not a dispatcher: only an actual
live input can report a background result. An unmatched wake can be
journaled as a notice; a request with a return route cannot safely be
replayed or reassigned. Both use Pi's own lifecycle, not a shared queue.

## Reviews between sessions

The [two-session tests](session.test.mjs) use scripted responses to check
mailbox and input boundaries. Verify that the recipient receives the right
message, the reply reaches the requester, and no unrelated conversation
receives private content. Neither a reserved waiting state nor any particular
number of model checks is a success criterion.

Offline checks from the repository root (no real accounts):

```sh
node --test tests/packages/pi-peer/*.test.mjs tests/packages/slash-completion.test.mjs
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
