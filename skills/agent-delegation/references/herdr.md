# Herdr

For operations outside the shortcut or troubleshooting, consult `herdr --skill` or `herdr COMMAND --help`. Check the current session binding with `herdr pane current --current`.

Only the root registers explicit user authorization, including applicable standing instructions. On `root_grant_required`, report the missing harness up the chain. For task-only permission, the root runs the authorized work directly with `--authorized once`. Only with session permission can the root `grant --kind NAME` then `ask RECEIPT --task TEXT` to continue. A revoked grant needs fresh authorization. `delegation_root_unknown` means the child's session has no verified root (e.g. a pre-upgrade marker); repeating user consent cannot repair it.

Always stay in the caller's current workspace (`parent.workspace_id` from `herdr pane current --current`); never create or close tabs in another workspace. Preserve focus: `agent prompt` sends text and Enter. Never inject into a user's editor, approve dialogs or retry uncertain delivery. Check `scripts/delegate pending` from the same parent and directory. Delegated `claude`, `agy`, and `codex` runs start with their non-prompting permission bypass flags (`--dangerously-skip-permissions` / `--dangerously-bypass-approvals-and-sandbox`).

To add to a running worker, use `delegate steer`, never `agent prompt`: only `steer` binds the message to the receipt. It works while the user is also typing in or viewing that tab. On `agent_blocked`, the user must answer the open dialog; then steer again. On `not_running`, the turn finished or the user stopped it: collect first. Never retry `steer_unconfirmed`. A result with `user_active` follows the user's own later input, which overrides the original request where they differ.
