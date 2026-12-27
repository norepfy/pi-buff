---
description: Simplify architecture in small steps and verify user-visible behavior.
argument-hint: "[focus or constraints]"
---
Scope: ${@:-the whole codebase}

Simplify the requested scope without changing unrelated behavior. Follow the user's constraints and the project's stated goals. Preserve required contracts, not incidental behavior. Do not introduce compatibility layers the project excludes.

- Start with a concrete problem: duplicated decisions, competing sources of truth, unnecessary coupling or a recurring failure. Trace the callers and the state that matter to that problem.
- Establish observable success and failure cases. Compare the current design with deletion or reuse of an existing capability before proposing new abstractions.
- Make the smallest coherent change. Give each decision one owner. Migrate affected callers, documentation and checks together; remove superseded paths. Preserve unrelated work.
- Verify the result in isolation and in combination with its callers. Check that complexity disappeared rather than moving elsewhere. Prefer the simpler design when outcomes are equivalent.

Stop when the requested outcome is met or no further change is justified. Report the evidence, remaining risks and any decision that needs the user. Do not expand the scope or create commits just to follow a process.
