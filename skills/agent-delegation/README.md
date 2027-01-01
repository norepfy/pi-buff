<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="assets/agent-delegation.svg" width="96" height="96" alt="agent-delegation"></a>
</p>

<h1 align="center">agent-delegation</h1>

<p align="center">
  <a href="README.zh.md">简体中文</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a>
</p>

Delegate tasks to interactive coding agents in [Herdr](references/herdr.md) or [Tern](references/tern.md), reading replies from each agent's session file. Optionally pairs with [`pi-wake`](https://github.com/norepfy/pi-wake) so Pi can resume automatically when a background task finishes.

## Responsibilities and safety

- **Respect executor safeguards.** Delegated executors run with their own permission, sandbox, and workspace-trust safeguards—no permission bypass flags, sandbox disabling, implicit workspace trust injection, or automatic Herdr integration installation. When an executor stops at a confirmation or trust prompt, delegation surfaces `agent_blocked` and keeps the tab open instead of bypassing or auto-confirming. Pi uses `--no-approve` only as a non-interactive fallback when Pi project trust is unresolved, without altering saved trust decisions.
- **Caller AI owns decisions.** The calling AI interprets user authorization, explicit executor/model/thinking constraints, and later changes or revocations—including standing instructions in system prompts, `AGENTS.md`, or `GOAL.md`. When the user does not restrict models or thinking, the caller AI chooses within the current provider's available options.
- **Capabilities only.** This skill does not maintain a separate approval/grant store (`grant`/`revoke`/`--authorized` were removed), does not auto-select models, and never silently substitutes a different model, thinking level, or executor.
- **Host security and receipt ownership.** Every dispatch re-verifies the caller's pane and session binding before submission. Receipts belong to the original parent session, workspace, and dispatch directory. Runs stay in the caller's workspace (`parent.workspace_id` in Herdr). Never inject into editors, approve dialogs, or resubmit uncertain delivery—check `pending` from the same parent and directory.
- **No legacy config files.** Project and global `agent-delegation.json` files are ignored.
- A dedicated Herdr tab exits with its agent instead of returning to a shell. Pi streams its native log with a 16 MiB per-record limit and an 8 MiB reply limit, not a whole-turn cap.
- Unsent text in a worker's tab is not kept when the task finishes and the tab closes.

## On-demand model and reasoning query

Run one lightweight query per executor/provider when you need available options—no static inventories, no caching, no resident model list:

```sh
"$DELEGATE" models --kind pi --provider openai
"$DELEGATE" models --kind codex
```

| Executor | Model query | Reasoning/thinking query | `--thinking` launch flag |
| --- | --- | --- | --- |
| Pi | `pi --no-extensions --list-models` (`--provider` supported) | `thinkingSupported` per model; CLI levels from `--help` (not per-model) | `--thinking LEVEL` |
| Claude | **unverifiable** (no native list command) | CLI `--effort` levels from `--help` (not per-model) | `--effort LEVEL` |
| agy | `agy models` (`--provider` filter unsupported) | CLI `--effort` levels from `--help` (not per-model) | `--effort LEVEL` |
| Codex | `codex app-server --stdio` `model/list` (`--provider` supported) | **native per-model** `supportedReasoningEfforts` (or `unverifiable` on RPC error) | `-c model_reasoning_effort="LEVEL"` |
| OpenCode | `opencode models [provider] --pure` (`--provider` supported) | **unsupported** (interactive TUI has no `--variant` flag) | Rejected (`thinking_unsupported`) |

Requested `--model` and `--thinking` values are forwarded faithfully or rejected honestly before opening a tab.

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

Host selection, pane/process observation, and lifecycle primitives live behind the thin adapter boundary in `scripts/host.mts` (`herdr.mts`, `tern.mts`), keeping invocation and delegation logic host-agnostic. Shared operations use the same CLI interface across hosts; unsupported targets or operations fail explicitly without silent host switching.

## Non-blocking workflow and `pi-wake`

On a result, failure or unconfirmed Wake event, run `delegate collect --async EVENT_ID` in the original parent. For recovery, `delegate status` and `pending` show the matching `wakeId`. `pi-wake cancel ID` mutes the completion only; the result stays collectible. To stop work, use the original parent's `delegate cancel RECEIPT` and verify `cancelled`.

The non-blocking yield workflow applies to the **user's main session**, and results stay recoverable if the caller exits or a notification is lost (via `pending` / `collect --async`, without re-dispatching). One-shot delegated workers should not yield while dependencies remain—ending their turn can close the tab even if `wake: true`; use bounded sync or `collect` first, and explicitly report incomplete work if results are not ready.

- **`pi-wake` is optional** ([install](https://github.com/norepfy/pi-wake)). Without it, Pi still supports async dispatch, auto-cleanup, collection, and `ask`—only proactive turn resumption without user input is missing.
- **How to wait** (avoid `sleep` or polling):
  - **Pi with `pi-wake`:** wait for the wake event; do not use `delegate wait`.
  - **Hosts with native background auto-resumption:** run `wait RECEIPT...` as a **host background task** (never foreground), then verify with `collect --async`. A background PID alone does not guarantee auto-resumption; if the host interrupts `wait` while receipts are still `submitted`, re-run `wait` in the background rather than re-dispatching.
  - **Hosts without auto-resumption:** explain this at dispatch time and how to collect later.
- Receiving `submitted`, a notification, or a `wait` exit never proves completion—verify replies with `collect --async` before dependent steps.

**Native failures in Herdr.** A confirmed refusal returns `status: "failed"` (exit 1), `kind`, `reason`, `phase`, `cleanup`, and, when known, `quota` and an ISO `resetAt`. Reasons: `quota_exhausted`, `rate_limited`, `insufficient_balance`, `auth_failed`, `service_unavailable`. A bare 429 is not proof of exhausted quota. An unverified outcome stays `unconfirmed`; don't resend it.

- `preflight`: For a local default configuration, Codex checks ordinary ChatGPT usage and credits. A definite refusal opens no tab and leaves the previous `ask` receipt usable. Checks are live, not cached. Unknown accounts or pools, conflicting credit reports and timeouts allow normal dispatch.
- `turn`: agy checks a private per-launch executor log against the submitted turn. Codex, Claude and OpenCode use native terminal errors. A submitted `ask` has already spent its previous receipt, even if the turn failed. The skill never retries or switches models. A failed tab is kept if visited, explicitly kept, still busy, or unsafe to close. A wake carries only metadata; collect the receipt for details.

<details>
<summary>How it works</summary>

```mermaid
flowchart LR
  A["Assign task"] --> B["Open new tab"]
  B --> C["Read reply from session file"]
  C --> D{"Pending work, user input or --keep?"}
  D -- "No" --> E["Auto-close tab"]
  D -- "Yes" --> F["Keep tab open"]
  E --> G["Return reply"]
  F --> G
```

</details>

<details>
<summary>Commands</summary>

Use the original parent session. List and collect each turn in the directory where you dispatched it:

- `"$DELEGATE" --help` — show usage.
- `"$DELEGATE" models [--kind NAME] [--provider PROVIDER]` — one lightweight on-demand query for available models and reasoning options.
- `"$DELEGATE" run [--kind NAME] [--model ID] [--thinking LEVEL] [--label TITLE] [--async] [--keep] --task TEXT` — delegate a task (bounded sync by default; `--async` returns once submitted). Pi requires an exact `provider/id` from `pi --no-extensions --list-models`.
- `"$DELEGATE" batch [--kind NAME] [--model ID] [--thinking LEVEL] [--label TITLE] [--async] TASK ...` — dispatch parallel tasks.
- `"$DELEGATE" steer RECEIPT --task "Correction"` — add a message to a **running** Pi, Claude, agy, Codex or OpenCode worker without starting another task. Collect the final answer with the same receipt; `queued` does not prove delivery. Updates are never resent. After completion, use `ask` where supported.
- `"$DELEGATE" status` — read-only view of outstanding or retained receipts for this parent, directory and workspace. Task state, cleanup outcome and current pane observation (`resource`) are separate; `gone` means absent from this workspace. Does not collect, retry or close.
- `"$DELEGATE" pending` — check uncertain or uncollected deliveries. A saved Pi session can resume in another pane on the same terminal server using the original session file and directory.
- `"$DELEGATE" collect [--async] RECEIPT...` — fetch replies; `--async` returns finished items immediately and leaves unfinished ones as `submitted` without consuming them. Collection leaves retained tabs open.
- `"$DELEGATE" wait RECEIPT...` — *(host background task only)* wait until all receipts settle without consuming them or applying the foreground budget. Always follow with `collect --async`.
- `"$DELEGATE" ask [--async] [--keep] RECEIPT --task TEXT` — continue the same finished conversation, even before collection.
- `"$DELEGATE" cancel RECEIPT` — stop one running task and close its pane (even with `--keep`). Success returns `cancelled`, removes it from `pending` and suppresses wake.
- `"$DELEGATE" close RECEIPT` — close a kept Pi session.

</details>

<details>
<summary>Messages during a run</summary>

<a id="messages-during-a-run"></a>

**From you, in the worker's tab.** Adding details or a correction, even after Esc, does not end the delegation. The dispatcher still gets one wake and one final reply that follows your input, marked `reason: "user_active"`. The tab stays open. Later conversation there is not delivered. If you stop the worker and say nothing more, the receipt becomes `unconfirmed` after 30 minutes; for Pi, the dispatcher can `cancel` it sooner if you had not typed anything before stopping it.

**From the dispatcher, with `steer`.** It works for as long as the worker is running, even after you have opened its tab, typed there or answered a question. The reply is accepted as final only after the worker's own session record shows the message. If it never appears, the result says `steer_unconfirmed` and the tab stays open.

| Worker | How the message arrives | Draft safety | When `steer` refuses |
| --- | --- | --- | --- |
| Pi (Herdr & Tern) | Private channel (`bridge`); never touches the editor | **Draft-safe** (`draftSafe: true`), works even after user direct input | Turn finished or stopped (`not_running`), or model switched (`settings_changed`) |
| Codex (Herdr) | Native `codex queue` when available | **Draft-safe** (`draftSafe: true`), works even after user direct input | Dialog open (`agent_blocked`), stopped (`not_running`), or finished |
| Claude, agy, OpenCode (Herdr), or Codex without `queue` | Herdr `agent prompt` (unvisited panes only) | **Not draft-safe** (`draftSafe: false`); refuses if pane was focused/visited | Pane visited/focused (`draft_unsafe`), dialog open (`agent_blocked`), stopped (`not_running`), or finished |

`steer` returns `{ status: "queued", channel, draftSafe, verified: false }`. **Queued does not prove delivery.** Delivery is verified only when the worker's own session record shows the message in order before the final reply (otherwise `steer_unconfirmed` and the tab stays open). Tern supports Pi only. In Herdr, a non-Pi worker that waits at a question (`agent_blocked`) or that you stopped (`agent_stopped`) for 30 seconds is reported once. Continue in the tab and the final reply still arrives with its own wake; after 30 minutes without progress, tracking stops.

</details>

<details>
<summary>Continuation and host nuances</summary>

**Continue the original conversation**
- Herdr supports Pi, Claude, agy, Codex and OpenCode; Tern supports Pi. No harness, model or native session ID is needed. Use the new receipt after each turn. Use `run` for an independent review.
- `ask` continues the same conversation in its original working directory, preserving the observed model and reasoning effort. A retained tab stays open across follow-ups, including after user corrections. A closed tab can be restored while its session is verifiable, not necessarily with its running processes.
- Codex uses `resume` for a closed tab and prefers `queue` for a live session. If the queue is unavailable before sending, Herdr can submit the message instead. An uncertain submission is never retried.
- You can ask from a different directory. Each receipt allows one follow-up; the previous answer remains independently collectible. Collect a kept Pi's last reply before `close`. A changed session, takeover or spent receipt never triggers a fresh run. Do not resend uncertain work.
- A nonzero `pendingChildren` means the child still has results to collect: ask it to finish in the original dispatch directory rather than reassigning the work.
- Continuation checks the transcript and visible terminal ownership. Tern can only detect another launch that includes the session path or ID in its block command. Do not continue a session concurrently after manually resuming it in another terminal, an existing shell, or Pi itself.

**Claude one-shot sessions**
- Background commands and background subagents are disabled. Shell commands stop at timeout instead of keeping the tab open.
- Set a suitable timeout for long commands, or pass `--keep` to retain the session and leave Claude's background settings unchanged. Delegation itself still supports `--async`.

</details>

<details>
<summary>Verification</summary>

- `node --test tests/skills/agent-delegation/*.test.mts` (unit and mock-host tests)
- `python3 tests/skills/agent-delegation/check_tern_delegation.py` (local model fixture)
- `python3 tests/skills/agent-delegation/check_herdr_goal.py` (requires configured Herdr clients)
- `python3 tests/skills/agent-delegation/natural_review.py --help` (live acceptance fixture; inspect native transcripts and cleanup separately)

</details>
