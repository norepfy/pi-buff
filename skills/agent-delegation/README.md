<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="assets/agent-delegation.svg" width="96" height="96" alt="agent-delegation"></a>
</p>

<h1 align="center">agent-delegation</h1>

<p align="center">
  <a href="README.zh.md">简体中文</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a>
</p>

Delegate tasks to interactive coding agents in [Herdr](references/herdr.md) or [Tern](references/tern.md), reading replies from each agent's session file. Optionally pairs with [`pi-wake`](https://github.com/norepfy/pi-wake) so Pi can resume automatically when a background task finishes.

## Permissions and safety

> **Warning:** In Herdr, delegated `claude`, `agy`, and `codex` start with permission bypass flags (`--dangerously-skip-permissions` / `--dangerously-bypass-approvals-and-sandbox`).

- Say “Use only Pi with 6.2 Sol for this review.” No separate list or repeat confirmation is needed. Agents must pass those limits to workers and respect them on follow-ups. The caller defaults to its own harness and may choose a model or use the native default when the user has not restricted models.
- “Have Claude and agy cross-review” is a task: in Herdr, dispatch to both and reconcile their findings. “You may use A and B to save tokens” is permission: it starts no work by itself. Choose within that set as needed, not necessarily both.
- Explicit permission can come from any applicable user instruction, including chat, a system prompt, `AGENTS.md` or `GOAL.md`. No chat confirmation is needed. The script does not infer permission from filenames or scan files for grants.
- Grant records apply only to the current root session and its workers. New sessions can rely on applicable standing instructions, not old grant records. Rereading an old instruction does not undo a later revocation. Say “also allow C,” “stop using B,” “switch to C only,” or “stop all delegation.” Changes govern future dispatches and follow-ups without interrupting submitted work. Task-only choices stay task-only.
- In Herdr, only the root can register cross-harness permission. Use `--authorized once` for one direct `run` or `ask`; repeat it only for follow-ups within the authorized task. This does not grant access to workers. For session permission use `--authorized session` on the first direct dispatch or `grant --kind claude` before delegating. Session grants cover the tree through wake and follow-ups until revoked.
- **Upgrading:** Project and global `agent-delegation.json` files no longer grant access or restrict models. Agents must respect the requested model and purpose; the CLI does not enforce model allowlists or spending limits.
- Runs stay in the caller's workspace (`parent.workspace_id` in Herdr). Never inject into editors, approve dialogs, or resubmit uncertain delivery—check `pending` from the same parent and directory.
- A dedicated Herdr tab exits with its agent instead of returning to a shell. Pi streams its native log with a 16 MiB per-record limit and an 8 MiB reply limit, not a whole-turn cap.
- Pi tabs with drafts (`draft_present`) stay open until cleared.
- If a worker leaves a Herdr pane behind, a new session in that terminal is independent only after the original process and its group have exited. It inherits no grants. Resuming the original worker keeps its original restrictions. An uncertain owner cannot grant itself access.

## Quick start

Install: `npx pibuff --skill agent-delegation` (`.agents/skills/` or `~/.agents/skills/`). Run from your project:

```sh
DELEGATE=".agents/skills/agent-delegation/scripts/delegate" # or "$HOME/.agents/skills/agent-delegation/scripts/delegate"
"$DELEGATE" run --async --label "audit" --task "Review src/auth.ts for edge cases."
```

| Backend | Callers and targets |
| --- | --- |
| Herdr | Pi, Claude Code, Codex, OpenCode, agy |
| Tern | Pi → Pi (Linux, Tern 0.9.36, Pi 1.11.0) |

## Non-blocking workflow and `pi-wake`

The non-blocking yield workflow applies to the **user's main session**, and results stay recoverable if the caller exits or a notification is lost (via `pending` / `collect --async`, without re-dispatching). One-shot delegated workers should not yield while dependencies remain—ending their turn can close the tab even if `wake: true`; use bounded sync or `collect` first, and explicitly report incomplete work if results are not ready.

- **`pi-wake` is optional** ([install](https://github.com/norepfy/pi-wake)). Without it, Pi still supports async dispatch, auto-cleanup, collection, and `ask`—only proactive turn resumption without user input is missing.
- **How to wait** (avoid `sleep` or polling):
  - **Pi with `pi-wake`:** wait for the wake event; do not use `delegate wait`.
  - **Hosts with native background auto-resumption:** run `wait RECEIPT...` as a **host background task** (never foreground), then verify with `collect --async`. A background PID alone does not guarantee auto-resumption; if the host interrupts `wait` while receipts are still `submitted`, re-run `wait` in the background rather than re-dispatching.
  - **Hosts without auto-resumption:** explain this at dispatch time and how to collect later.
- Receiving `submitted`, a notification, or a `wait` exit never proves completion—verify replies with `collect --async` before dependent steps.
- **Observed direct Herdr runs:** `Pi + pi-wake`, Claude Code, `agy`, and Codex CLI `0.178.0` (GPT-6.3 Astra) continued automatically without new input; Codex answered an interjected question in ~2s during a 365s run, then completed the fix and same-session re-review. Codex used Code Mode interruptible wait within an active turn—a standalone `exec_command` test (local model) did not wake an ended turn on exit. Do not generalize to other versions, models, or tools; delegated sessions may differ.

**Native failures in Herdr.** A confirmed refusal returns `status: "failed"` (exit 1), `kind`, `reason`, `phase`, `cleanup`, and, when known, `quota` and an ISO `resetAt`. Reasons: `quota_exhausted`, `rate_limited`, `insufficient_balance`, `auth_failed`, `service_unavailable`. A bare 429 is not proof of exhausted quota. An unverified outcome stays `unconfirmed`; don't resend it.

- `preflight`: For a local default configuration, Codex checks ordinary ChatGPT usage and credits. A definite refusal opens no tab and leaves the previous `ask` receipt usable. Checks are live, not cached. Unknown accounts or pools, conflicting credit reports and timeouts allow normal dispatch. agy reports refusals from the native turn; its usage report does not identify the selected model's pool.
- `turn`: agy checks a private per-launch executor log against the submitted turn. Codex, Claude and OpenCode use native terminal errors. A submitted `ask` has already spent its previous receipt, even if the turn failed. The skill never retries or switches models. A failed tab is kept if visited, explicitly kept, still busy, or unsafe to close. A wake carries only metadata; collect the receipt for details.

<details>
<summary>How it works</summary>

```mermaid
flowchart LR
  A["Assign task"] --> B["Open new tab"]
  B --> C["Read reply from session file"]
  C --> D{"Pending work, Pi draft or --keep?"}
  D -- "No" --> E["Auto-close tab"]
  D -- "Yes" --> F["Keep tab open"]
  E --> G["Return reply"]
  F --> G
```

</details>

<details>
<summary>Commands</summary>

Use the same parent pane and working directory for receipt commands:

- `"$DELEGATE" --help` — show usage. Select a model with `--model ID` on `run` or `batch`; Pi requires an exact `provider/id` from `pi --no-extensions --list-models`.
- `"$DELEGATE" run [--label TITLE] --task TEXT` — delegate a task (bounded sync by default; `--async` returns once submitted; also `--keep`, `--thinking`).
- `"$DELEGATE" batch [--label TITLE] TASK ...` — dispatch parallel tasks (`--async`).
- `"$DELEGATE" steer RECEIPT --task "Correction"` — update a **running Pi** without starting another task. `queued` does not prove delivery; collect the final answer with the same receipt. Up to 64 updates per dispatch. Drafts, pending input and user takeover block steering. After completion, collect and use `ask`; do not type into the pane.
- `"$DELEGATE" status` — read-only view of outstanding or retained receipts for this parent, directory and workspace. Task state, cleanup outcome and current pane observation (`resource`) are separate; `gone` means absent from this workspace. Does not collect, retry or close.
- `"$DELEGATE" pending` — check uncertain or uncollected deliveries.
- `"$DELEGATE" collect [--async] RECEIPT... [--keep]` — fetch replies; `--async` returns finished items immediately and leaves unfinished ones as `submitted` without consuming them. Pass `--keep` when collecting a kept Pi session.
- `"$DELEGATE" wait RECEIPT...` — *(host background task only)* wait until all receipts settle without consuming them or applying the foreground budget. Always follow with `collect --async`.
- `"$DELEGATE" ask [--async] RECEIPT --task TEXT` — follow up on auto-closed Pi, Claude or agy sessions (within 24h), or a kept Pi session.
- `"$DELEGATE" cancel RECEIPT` — stop one running task and close its pane (even with `--keep`). Success returns `cancelled`, removes it from `pending` and suppresses wake. This does not undo changes or recursively cancel downstream delegations. If the task already finished, use `collect`. Pi refuses cancellation with a draft or queued input. Other Herdr clients cannot verify drafts, so visiting their pane prevents cancellation.
- `"$DELEGATE" close RECEIPT` — close a kept Pi session.
- `"$DELEGATE" grant --kind NAME` — register the user's authorization without starting a model (Herdr root only).
- `"$DELEGATE" revoke --kind NAME` — block future use of that grant, for the session tree (Herdr root only). Already submitted work continues.

</details>

<details>
<summary>Continuation and host nuances</summary>

**Continue the original conversation**
- Herdr supports Pi, Claude and agy; Tern supports Pi. No harness, model or native session ID is needed. Use the new receipt after each turn. Use `run` for an independent review.
- For Claude and agy, `ask` requires automatic cleanup, not `--keep`. It rechecks authorization and reuses the recorded model. A spent receipt, takeover or unverifiable session never triggers fresh dispatch. Do not resend if delivery is uncertain.
- Run `"$DELEGATE" ask RECEIPT --task TEXT` from the same parent and directory using the latest receipt. For 24 hours after automatic cleanup, this reopens the original session context—not its running processes. The deadline does not affect uncollected replies.
- Run `"$DELEGATE" collect` before following up on or closing an asynchronous turn.
- A nonzero `pendingChildren` means the child still has results to collect: ask it to finish in the original dispatch directory rather than reassigning the work.
- Continuation checks the transcript and visible terminal ownership. Tern can only detect another launch that includes the session path or ID in its block command. Do not continue a session concurrently after manually resuming it in another terminal, an existing shell, or Pi itself.
- Collect outstanding replies and finish kept sessions before upgrading.

**Claude one-shot sessions**
- Background commands and background subagents are disabled. Shell commands stop at timeout instead of keeping the tab open.
- Set a suitable timeout for long commands, or pass `--keep` to retain the session and leave Claude's background settings unchanged. Delegation itself still supports `--async`.

</details>

<details>
<summary>Verification</summary>

- `python3 tests/skills/agent-delegation/check_tern_delegation.py` (local model fixture)
- `python3 tests/skills/agent-delegation/check_herdr_goal.py` (requires configured Herdr clients)
- `python3 tests/skills/agent-delegation/natural_review.py --help` (live acceptance fixture; inspect native transcripts and cleanup separately)

</details>
