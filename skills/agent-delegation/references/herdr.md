# Herdr

For operations outside the shortcut or troubleshooting, consult `herdr --skill` or `herdr COMMAND --help`. Check the current session binding with `herdr pane current --current`.

Always stay in the caller's current workspace (`parent.workspace_id` from `herdr pane current --current`); never create or close tabs in another workspace. Preserve focus: `agent prompt` sends text and Enter. Never inject into a user's editor, approve dialogs or retry uncertain delivery. Check `scripts/delegate pending` from the same parent and directory. Delegated executors keep their own permission, sandbox, and workspace-trust safeguards; prompts surface as `agent_blocked` with the tab kept open. Install Herdr client integrations explicitly if needed—delegation does not install them automatically.

To add to a running worker, use `delegate steer`, never `agent prompt`: only `steer` binds the message to the receipt. It works while the user is also typing in or viewing that tab. On `agent_blocked`, the user must answer the open dialog; then steer again. On `not_running`, check whether the user stopped the task or the turn finished. A verified finish permits `ask` on the same native session even before collection. Never retry `steer_unconfirmed`. A result with `user_active` follows the user's own later input, which overrides the original request where they differ.
