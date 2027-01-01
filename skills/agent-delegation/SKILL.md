---
name: agent-delegation
description: Delegate in Herdr or Tern, query agent models and reasoning, collect or continue by receipt.
---

The caller AI owns permission decisions and explicit user constraints (executor, model, reasoning level), including applicable standing instructions and later changes or revocations. This skill provides delegation capabilities only—it does not manage a separate approval/grant store, pick models automatically, or silently substitute another model or executor.

Query available options on demand with `<skill directory>/scripts/delegate models [--kind NAME] [--provider PROVIDER]`. Do not rely on static model inventories. Report unverifiable or unsupported options honestly.

Address tasks and corrections directly to the worker with the objective, constraints, and deliverable. A correction in the worker tab is not a takeover. Respect explicit stops and handoffs.

Run `<skill directory>/scripts/delegate --help` in the project.

Beyond the shortcut, consult native docs as needed: [Herdr](references/herdr.md), [Tern](references/tern.md).
