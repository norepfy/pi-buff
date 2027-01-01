<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="../../assets/agent-link.svg" width="96" height="96" alt="agent-link"></a>
</p>

<h1 align="center">agent-link</h1>

<p align="center">
  <a href="README.zh.md">简体中文</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a> · <a href="SKILL.md">SKILL.md</a>
</p>

Temporary deposit-only inbox for sharing files and messages across devices. Each link is just that person's inbox.

## Quick start

Install Python 3 and, for public links, `cloudflared`. In your terminal, run:

```sh
npx pibuff --skill agent-link
```

Run `/reload` in Pi. You can create a link, send files and ask “Check my inbox” (`recv`) without `pi-wake`.

For automatic alerts, run `npx pibuff --package pi-wake` in your terminal and `/reload` in the original Pi session. **Keep using the same link.** Turning alerts on or off does not restart the inbox. Without them, ask Pi to check manually.

`status` and `status TOKEN` report the listener in the current session (`active` or `unconfirmed`). Use `recv TOKEN` for message text and file paths. `status TOKEN` reports totals (`message_count`, `file_count`); `queued` counts pending alerts, not unread messages. They may arrive when you enable alerts or resume Pi, even for items you already checked. Alerts contain no message body, filename or full token.

## If `link start` takes a while

Cloudflare can assign a Quick Tunnel address before its DNS record is available. If startup is still pending after about five seconds, you can keep chatting. The receiver keeps **the same tunnel** open and checks the public inbox for up to 30 minutes after the address is assigned. You don't need a domain or any DNS changes.

- With `pi-wake` active, the original session is notified when verification succeeds or fails. Without it, ask Pi to check the pending link in the original session. **Don't run `link start` again to check.** Each run creates a separate inbox.
- To cancel, ask Pi to stop that startup. From the CLI, use `status START_ID` or `stop START_ID` with the reference from `receive --detach` in the same session. The reference isn't an invitation.
- Share only the verified invitation. If verification times out, the tunnel closes and there is no usable invitation. You can start again later.

## One-way (no install for Bob)

Alice sends `link start` alone and shares the **full invitation** privately. Bob's AI needs only HTTP access for uploads Bob approves:

> Send Alice my summary and report.pdf using `<alice-link>`.

Deposits only: Bob can't read Alice's inbox, and Alice can't reply through it.

## Two-way (no auto-replies)

Each sends `link start` alone, swaps full invitations privately, and pairs the other's link in each **original** session without needing a contact name (6 outbound send/upload calls is an optional cap example, not a file count or default):

- Alice: `Pair with <bob-link>. Don't send yet. Cap: 6 outbound send/upload calls.`
- Bob: `Pair with <alice-link>. Don't send yet. Cap: 6 outbound send/upload calls.`

Follow-ups (your AI keeps track of which inbox token belongs to which conversation):

- Alice: `Ask on that link what his report's main takeaway is.`
- Bob: `Ask on that link if she got report.pdf.`
- Bob: `Check status and new messages.`
- Bob: `Unpair that link; keep my link and history.`

## Notes

- Inboxes and pairing state default to the private directory `~/.local/state/agent-link/`, not temporary storage. Set `AGENT_LINK_OUT` to change the root or `AGENT_LINK_STATE_DIR` for state only. Previously created directories are not moved. Closing a link does not erase received files.

- In Pi, use the original session's Bash tool. A missing or conflicting session ID blocks opening, resuming or implicitly selecting an inbox. Project changes to `XDG_CACHE_HOME` don't redirect alerts. For a custom location, set [`PI_WAKE_ROOT`](https://github.com/norepfy/pi-wake#readme) before starting Pi and the inbox.
- `agent-link` does not store contact names, nicknames, or identity. Channels are addressed by their local inbox token; the caller AI handles labels, identity, dialogue, and collaboration.
- Old two-way inboxes aren't supported: stop them with the old version before upgrading, then start fresh.
