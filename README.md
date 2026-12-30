<p align="center">
  <a href="assets/pi-buff-family.png"><img src="assets/pi-buff.svg" width="144" height="144" alt="Pi power-up potion"></a>
</p>

<h1 align="center">pi-buff</h1>

<p align="center">
  Help <a href="https://pi.dev/">Pi</a> keep its place, verify work, and report back on long tasks.<br>
  <a href="README.zh.md">简体中文</a>
</p>

<p align="center">
  <a href="assets/workflow.svg"><img src="assets/workflow.svg" alt="Use bitter-lesson to maintain GOAL.md. The main Pi session, super, delegates work, collects results and verifies delivery. Request hourly updates in a Lark DM: pi-wake wakes super and pi-peer relays progress back to the Lark session. Long context, web and browser tools, and cross-device messaging support the work." width="100%"></a>
</p>

**At your desk**, use [bitter-lesson](skills/bitter-lesson/SKILL.md) to write `GOAL.md` and update it as requirements change. Run `/peer name super` in your main Pi session, then ask:

> Read `GOAL.md`. Have Claude implement the changes while agy writes the tests. Check both results against each requirement, fix any gaps, and retest.

**On your phone**, DM the Lark bot or @mention it in a group where you have access: “Have super send progress here every hour until the work is done.”

## Quick start

Run `npx pibuff` or `bunx pibuff` in your project (requires Node.js 22.20+ and Git; extensions also need Pi). Check to install, uncheck to uninstall. `pi-buff` is a catalog, not a `pi install` package.

> [!IMPORTANT]
> Project extension changes pass `--approve` to Pi, trusting project files for that command. Use trusted projects only. Read the [pi-browse trust boundary](https://github.com/norepfy/pi-browse#readme) before connecting signed-in Chrome.
>
> The examples below use Git. For the corresponding npm features, use Peer 0.11.0+, Lark 0.12.0+, Codex 0.3.0+ and Compact 0.2.11+. Update Peer and Lark together. Background job handoff requires Wake 0.6.0+.
>
> **Choose npm or Git for each extension. Do not mix them**, even across global and project installs. `pibuff` installs Git versions. A trusted project’s copy takes precedence when the sources match. Pi 1.10.0 and 1.12.0 treat npm and Git as different packages, even at the same version. Mixing them can load both copies, hide the usual slash commands, duplicate background tasks or cause tool, flag and skill conflicts. Different extensions can use different sources.

Install the components in the diagram (Pi 1.10+, Python 3.8+). Omit any you don’t need:

```sh
npx pibuff --skill bitter-lesson agent-delegation agent-link \
  --package pi-peer pi-wake pi-compact pi-lark pi-search pi-browse
```

Choose a scope, confirm, then run `/reload` in Pi. Delegation needs Herdr or Tern. For Lark, run `/lark link` in Herdr in a trusted project. For Chrome 120+, run `/setup-browse`. Public inboxes across machines need `cloudflared`.

*Add `--prompt audit-agent-context reduce-architecture-entropy` for optional context and architecture reviews.*

<details>
<summary>CLI examples, paths, and update caveats</summary>

- **Paths:** Skills → `.agents/skills/` or `~/.agents/skills/`. Prompts & extensions → `.pi/` or `~/.pi/agent/` (override: `PI_CODING_AGENT_DIR`).
- **Examples:** `npx pibuff --help` · `npx pibuff@latest check` · `npx pibuff@latest update`
- **Interactive:** Install and uninstall confirmation defaults to No. `update` preselects pending skill and extension updates, but not prompts unless specified with `--prompt`. Press Space to toggle items or Enter to apply the selection immediately.
- **Non-TTY:** `update` needs `-y`; installs need `-p`/`--project` or `-g`/`--global`, `-y`, and selectors.
- **Scopes & updates:** `check` is read-only. `update` checks first and lists only available or interrupted updates. Both scan Project and Global unless narrowed with `-p`, `-g`, or selectors.
- **Pinned CLI vs upstream:** Even `--help` refreshes the catalog via Git. Pinning `pibuff` pins the CLI, not resources. If refresh fails, the CLI warns and uses a verified local cache, skipping prompt updates. Without a usable cache it reports an error.
- **Skills & prompts:** `npx skills` handles skill installs and updates. Reinstalling may replace local edits. Prompt updates are opt-in (pass `--prompt` or select interactively to overwrite local copies); bulk `update -y` skips them.
- **Extensions:** Managed by `pi install`/`remove`/`update`. Project actions pass `--approve` (including `update -y`). Pi updates may discard local changes and install dependencies.
- **From source:** `npm ci && node /path/to/pi-buff/cli/pibuff.mjs`

</details>

## Extensions (8)

Instead of `pibuff` (Git), you can install extensions directly from npm as `npm:pi-buff-<suffix>` (e.g., `pi install npm:pi-buff-peer`; extensions only, not skills; choose one source per extension and remove the old one first in its original scope before switching).

| Icon | Extension | Purpose |
| --- | --- | --- |
| <img src="assets/pi-browse.png" width="36" height="36" alt=""> | [pi-browse](https://github.com/norepfy/pi-browse) | Signed-in Chrome via `/setup-browse` ([trust boundary](https://github.com/norepfy/pi-browse#readme)) |
| <img src="assets/pi-codex.png" width="36" height="36" alt=""> | [pi-codex](https://github.com/norepfy/pi-codex) | Codex limits and resets |
| <img src="assets/pi-compact.png" width="36" height="36" alt=""> | [pi-compact](https://github.com/norepfy/pi-compact) | Local checkpoints and recall (zero model calls) |
| <img src="assets/pi-footer.png" width="36" height="36" alt=""> | [pi-footer](https://github.com/norepfy/pi-footer) | Responsive terminal footer |
| <img src="assets/pi-lark.png" width="36" height="36" alt=""> | [pi-lark](https://github.com/norepfy/pi-lark) | Feishu / Lark bot (trusted projects only) |
| <img src="assets/pi-peer.png" width="36" height="36" alt=""> | [pi-peer](https://github.com/norepfy/pi-peer) | Message local Pi sessions by name, even from an unnamed session |
| <img src="assets/pi-search.png" width="36" height="36" alt=""> | [pi-search](https://github.com/norepfy/pi-search) | Web search, pages, and PDFs (`/setup-search`) |
| <img src="assets/pi-wake.png" width="36" height="36" alt=""> | [pi-wake](https://github.com/norepfy/pi-wake) | Timers and background events (Python 3.8+) |

## Skills (5)

| Icon | Skill | Purpose |
| --- | --- | --- |
| <img src="assets/agent-delegation.png" width="36" height="36" alt=""> | [agent-delegation](skills/agent-delegation/README.md) | Delegate in Herdr or Tern (Bun or Node.js 22.19+) |
| <img src="assets/agent-link.png" width="36" height="36" alt=""> | [agent-link](skills/agent-link/README.md) | Cross-device deposit inbox (Python 3 + `cloudflared`) |
| <img src="assets/bilibili-download.png" width="36" height="36" alt=""> | [bilibili-download](skills/bilibili-download/README.md) | Download accessible Bilibili videos as MP4 (Python 3 + FFmpeg) |
| <img src="assets/bitter-lesson.png" width="36" height="36" alt=""> | [bitter-lesson](skills/bitter-lesson/SKILL.md) | Test assumptions against project goals |
| <img src="assets/transcribe.png" width="36" height="36" alt=""> | [transcribe](skills/transcribe/README.md) | Cloud ASR via Doubao IME (Python 3 + FFmpeg; uploads audio) |

Single skill: `bunx skills add norepfy/pi-buff --skill transcribe` (or `npx skills ...`).

## Example: check Codex in Lark without a model

With `pi-codex` loaded in the listener and the chat worker, any admitted user or group can ask “How much Codex quota is left?” No slash command is needed. The result can include reset cards and the linked API balance. Admitted users can also switch Fast mode for sessions sharing the settings. Command restrictions **do not restrict the model’s tools**. Only grant bot access to people you trust.

The quick start omits `pi-codex`. Add it with `npx pibuff --package pi-codex`, then load it alongside `pi-lark` in the same trusted project and listener Pi session. Log in to **openai-codex**, run local `/codex` and copy the 16 characters after `Account #`. In the project's `.pi/lark/config.json`, merge the following into the existing commands. Replace both placeholders: use the **account owner's** Open ID for this app and the local fingerprint. The owner must already have DM access. A bot admin isn't automatically the Codex owner. Never put a token here.

```json
{
  "commands": {
    "codex": {
      "ownerId": "ou_REPLACE_ME",
      "account": "0123456789abcdef",
      "action": "codex.quota",
      "description": "Codex plan",
      "subcommands": {
        "credits": { "action": "codex.credits", "description": "API Credits (USD)" },
        "fast": { "action": "codex.fast", "access": "admin", "description": "View or set Codex speed" },
        "reset": { "action": "codex.reset", "description": "Choose one reset card" }
      }
    }
  }
}
```

`/codex fast` shows the current and saved speeds, then lets you select Standard (off), Fast or Ultrafast. In this example the caller must be **both admin and owner**. Set the child's `access` to `"authorized"` to keep only the root owner restriction. Choosing Fast or Standard takes effect without a second prompt. Ultrafast requires confirmation. Changes affect later requests across all sessions sharing the settings. Faster tiers may cost more; model support does not guarantee plan access.

For natural-language **redemption only**, set `"accountBindings":{"codex.reset":{"ownerId":"ou_REPLACE_ME","account":"REPLACE_ME"}}` alongside `commands`. Copy the owner and fingerprint here even if you already configured `/codex reset`: tools never read slash commands. No binding means no redemption. **A model call with a specific reset reference spends that card immediately.** The model decides whether to ask first, in text or with a card. The tool still checks the bound owner’s DM, active account, card and access. Listing alone spends nothing.

**To share the slash query:** move `ownerId` and `account` off the root, remove or separately bind `credits`, set `"access":"authorized"` on the root and use `"reset": { "action": "codex.reset", "access": "admin", "ownerId": "ou_REPLACE_ME", "account": "REPLACE_ME" }` for the reset subcommand. Redemption then requires the admin to also be the account owner in a DM. An unbound overview shows the current local login's quota, cards and available linked balance. Everyone in the group can see a group reply. Keeping the example unchanged restricts only the slash commands.

In the owner's DM use `/help`, `/codex help`, `/codex` or `/codex credits`. `/codex reset` lists available cards soonest first. Choose one and verify its expiry, masked account and limits. **Confirm consumes one card**; cancel or wait two minutes to do nothing. No local prompt or model is involved. If the result is unknown, check the account before doing anything else. This protects the chat workflow, not against programs or people with access to the host OS and its credentials.

## How updates reach Lark

In the example above, you ask for hourly updates. The bot passes that request to `super` through `pi-peer`. With a timer set and Pi running, `pi-wake` can wake `super` to report progress on the original thread. The bot can then send the update to the original chat with `lark_reply`. Progress does not close the request. If you ask for only the final result, no periodic report is required.

A notification is not proof of success or permission to send. To contact someone after a job, reserve that contact while the request is live. Each reservation is single-use and requires the original access to remain valid. Catching up on missed events does not restore old permissions.

<a name="session-entry"></a>
<details>
<summary>Managed sessions: <code>pi:session-entry</code></summary>

`pi-lark` offers this event in authorized DMs and groups. Access follows the sender’s individual or group grant; only the admin can change access and the project push target. `pi-peer` can use any trusted provider that follows the same contract. Local peer messaging and ordinary bot replies work independently.

- **Bind.** The host sets `PI_SESSION_ENTRY=managed` before launching Pi. On each `session_start`, the provider calls `pi.events.emit("pi:session-entry", { ctx, current })`. Match by `ctx.sessionManager` in either load order. Without a matching event, managed sessions (including delegated Pi sessions) have no peer access. They never fall back to local privileges.
- **Optional actions.** `await current().command(name, input?, signal?)` invokes a tool through the current session, independently of slash commands. A provider opts in with `offer(handler, { model: true })`. It validates `input` and returns the result. The caller supplies no identity, binding, approval or executable. No local fallback in managed sessions.
- **Check access.** Call `current()` before any asynchronous work. It throws outside a live request. The returned object exposes a cancellation `signal`. Call `await authorize(signal?)` on it to recheck access without prompting. Do not act after rejection, cancellation or a request change.
- **Reply.** Optional `receipt(text)` reports progress in the live turn. Call `const reply = defer()` while it is live, then `await reply(text, signal)` once for the matching final result. Before processing a result locally, `await reply.check(signal)` verifies the route without sending. `await reply.interrupted(signal)` reports a missing answer; pass `true` as its second argument to close a terminal route. The provider rechecks access for each delivery and sends only to the original chat. A live review can transfer that return to further requests after rechecking its original grant. It does not open a new entrance.
- **Revise a pending return.** To support changes, implement `await current().verify(reply, signal?)` to reject unless the old return and new input belong to the same live sender and chat and both grants still apply. Optional `reply.discard()` retires the old route without sending anything. This does not recall deliveries or cancel remote work.
- **One review per input.** The provider can return an opaque `reviewKey` object from `current()`, stable for just that input and never reused. Peer shares one deferred return for requests selected for review with this exact key; direct answers and other inputs are independent. Without the key, each request stands alone.
- **Background correlation.** During a single incoming local request, Wake offers `pi:background-launch` with `{ ctx }`. If a consumer sets `register(id, launch, pending?)`, Wake gives the Bash call a private `PI_WAKE_LAUNCH` directory. A trusted producer registers each new one-shot event by creating an empty file named for its ID there and including the directory basename as `launch` in the event. An optional `pending()` lets the consumer release cancelled returns. No stdout parsing. This correlates same-account tools, not a sandbox against malicious shell code. Before queuing a notification, emit `pi:background-events` with `{ ctx, details, ids, launch }`: the live session, exact message details object and job IDs. To separate private returns, first emit `pi:background-batch` with `{ ctx, ids, isolate: new Set() }` and queue IDs added to that set individually. Notifications confer no authority. Never infer a task from event text or restore a grant from history.
- **Independent reports.** A direct return with registered jobs can use optional `await reply.report(text, signal)` for each delivery. Consume the current grant and bind its successor to the same actor and chat. Recheck access every time. Close with `reply.discard()` after the last registered notification settles. Never use this path for a private review.

</details>

## Prompts

| Slash command | Purpose |
| --- | --- |
| [`/setup-flake`](prompts/setup-flake.md) | Create a Nix development environment with `flake.nix` and `.envrc`. |
| [`/tune-pi-context`](prompts/tune-pi-context.md) | Configure Pi’s context limits and codemode. |
| [`/reduce-architecture-entropy`](prompts/khazix/reduce-architecture-entropy.md) | Refactor in small steps and verify each change. |
| [`/audit-agent-context`](prompts/poteto/audit-agent-context.md) | Audit agent instructions and move enforceable rules into code or tests. |
| [`/bro`](prompts/poteto/bro.md) | Ask Pi to explain its last reply in plain language. |
| [`/in-your-own-words`](prompts/poteto/in-your-own-words.md) | Check Pi’s understanding of your goal and the problem you want to solve. |
| [`/reframe`](prompts/poteto/reframe.md) | Rewrite a description using the field’s terminology. |
| [`/sharpen`](prompts/poteto/sharpen.md) | Clarify the task and its success criteria without expanding scope. |

<details>
<summary>Local development</summary>

```sh
git clone --recurse-submodules https://github.com/norepfy/pi-buff.git && cd pi-buff
# Existing checkout: git submodule update --init --recursive
npm ci && npm test
node --test tests/skills/agent-delegation/*.test.mts
python3 -m unittest discover -s tests
(cd packages && npm ci && npm run typecheck && npm test)
npm run test:chrome --prefix packages  # optional
```

Push submodule branch commits before updating pointers here.

</details>
