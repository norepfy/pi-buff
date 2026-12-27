---
description: Test which agent instructions improve actual outcomes and move enforceable rules into checks.
argument-hint: "[file|dir|doc set] (optional; defaults to all agent-facing docs)"
---
Scope: ${@:-all unstructured agent-facing text in this repo}

Audit instructions the agent actually receives. Exclude human-facing documentation. Respect the user's constraints and the project's goals, including privacy, permissions and budget.

1. Identify the decisions each instruction is meant to improve. Check what a fresh session loads or discovers. Don't assume a file was read just because it exists.
2. Replace duplicated or mechanically enforceable rules with a check where it is cheaper and more reliable. Verify that the check catches real failures and accepts valid alternatives before removing guidance.
3. Where the effect is uncertain, compare the current text with a shorter version or none. Keep model, tools and task conditions alike. Decide in advance what success and unacceptable failures look like. Include a counterexample. Blind the comparison where judgment matters.
4. Inspect the delivered artifacts, errors, user interventions and total cost. Small samples expose failures; a score difference alone does not justify deletion. Prefer the simpler option where outcomes are equivalent. Preserve necessary guidance when the evidence is inconclusive.

Report what changed, the observed trade-offs and what remains untested. Do not invent results for unavailable or unauthorized trials.
