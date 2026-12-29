# Peer / Lark: task continuity and authority

[Baseline observations and isolated test setup](baseline.md). The original
six findings are assessed by outcome, not by matching generated wording.
No tests here connect to real people or change installed settings.

- Local request → second peer → third peer → original chat, plus a requesting
  model that consults another peer in a review. Check actual contacts, private
  intermediate results, final destination and no automatic response loop.
- Progress or an explicit hold keeps the recipient's return open across a
  successful stop. Check the subsequent answer and late duplicates separately.
  A plain final answer still returns automatically: there is no classifier for
  sentences like "tests started". A model that needs more time must select the
  corresponding operation. See also [real Pi Wake](../pi-peer/task.test.mjs).
- Edit a pending return by its request ID; an authenticated new input from a
  different group member cannot make the change. Include held, buffered,
  parked, multiple, cancelled, already sent, stale and revoked returns.
- Check the final visible messages as well as intermediate versions. Real
  tenant recall rights and timing are not simulated. See [stream tests](../pi-lark/test/silence.test.ts)
  and [chat delivery](../pi-lark/test/interop.test.mjs), including real
  failure, intentional empty synthesis and an invalid explicit reply.
- Reserve a named first contact for a job during an authorized turn. Check
  wrong jobs and targets, duplicate notifications, revocation, multiple jobs,
  and no contact before the wake. Neither event text nor knowledge of an ID
  supplies an entrance. The original scheduled work is not replayed.
- Admin clarification: a previous mention must be an actual, recently verified
  target from that admin's live conversation. The old attempt had an empty
  allowlist instead of the selected person. Check [identity history and access](../pi-lark/test/management-context.test.ts)
  and [worker IPC](../pi-lark/test/management-context-ipc.test.ts).
  Quoted or forwarded material is not a grant.

## Opt-in model observations

From this directory, with a compatible installed Pi SDK, Node 26, project
dependencies and authorization for subscription inference only:
`PI_SDK_DIR=/path/to/pi-coding-agent node model.mjs --sol`.
Optionally append case keys. Normal tests never run this command.

The caller uses a read-only provider runtime. A separate temporary home runs
real Pi sessions; the lab streams Sol's text and tool calls to the extension.
Only Peer and, for the relevant cases, Lark management or a simulated job
status tool are exposed. Other roles are scripted; model requests use
openai-codex/gpt-6.2-sol, low, SSE, no provider fallback or automatic retries.
These are small decision tests, not a production success rate. **Inspect
the chat, contacts, tool outcomes and persisted grants**: a successful
test process alone does not mean the decisions were correct.

Development traces (temporary paths redacted; no private reasoning):
- [First](sol-1.jsonl), 33 requests: the old recipient operation name
  confused requesters into trying to wait on outbound requests. The wake
  case reserved correctly, but the model had no independent job-status
  tool and did not contact the peer. Early adapter setup errors occurred
  before any inference. An additional isolated negative smoke run made
  two calls and no changes.
- [Second](sol-2.jsonl), 34 requests: recipient-only hold, explicit
  silent-turn affordance and a read-only job fixture. Wake now checked
  status before sending. The revision still got an extra acknowledgement.
- [Third](sol-3.jsonl), 32 requests: clarified the effect of text in
  the pending-route receipt. No re-dispatch or raw return after changing
  to a conclusion. The initial turn (before the change) acknowledged the
  task. The separate final-only case delivered just the verbatim report.
  Progress produced no premature answer. A named contact was called once
  after verification, never before. Only the second mentioned person gained
  access. Negation and a quoted translation caused no operation.

- [Additional wake cases](sol-4.jsonl), 16 requests, after independent
  review uncovered missing local continuations. The local recipient
  reserved a third peer and the third peer received one task only after
  the job status check. Two rejected argument shapes recovered without
  duplicate work: a correct incoming id on wake (now accepted and verified
  against the original request, with wrong-id rejection tested separately),
  and draft text on defer (the tool now explains that it reserves only).
  The explicit final-only case again delivered just the report.

Counterexamples from the first review: the old local reservation path reached
zero contacts, progress in the same batch blocked the selected task, a
parked silent review emitted an interruption, an interrupted child left
no explicit return, and reserving two contacts for one job dropped the
second. New cases in `pi-peer/task.test.mjs` and
`pi-lark/test/interop.test.mjs` check the positive paths and controls for
wrong request, progress as data, duplicate work, late evidence and abort.

A second review exposed order-dependent continuation when a solicited
answer and an interruption arrived together, and reservations that
could not be changed in later inputs. [Local cases](../pi-peer/consent.test.mjs)
check both orders, adding and replacing contacts, same-thread changes,
and rejection of a different task or sender. [Group cases](outcomes.test.mjs)
also check which contacts actually received the work and what came back.

These traces document iterations, not proof that a model never makes a
mistake. Later read-access guards are tested separately with revoked grants.
