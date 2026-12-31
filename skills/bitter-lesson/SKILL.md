---
name: bitter-lesson
description: Use when setting or pursuing a goal, choosing a method, judging whether new or existing work is necessary, or editing GOAL.md.
---

# Bitter Lesson

The user owns the goal. Evidence decides the method.

## Goal

- `GOAL.md` sets the boundary; the request sets the current task. Only the user's explicit decision changes the goal.
- Do everything the goal needs and nothing else. If the goal would be fully met without something, leave it out, however useful it seems.
- If a request crosses the boundary, or you find a more important problem, say so and ask before changing scope. Continue with the rest.
- Ask the user about goals, not methods.
- Lead with the conclusion. Report what is unmet or unverified.

## Method

- Optimize the whole, not the patch. Existing work, conventions, and past failures are evidence, not constraints.
- Prefer general methods that improve with models, data, and compute over hand-crafted rules.
- When a cheap, permitted trial can settle a question, run it.
- Judge by the real outcome. Checks are evidence of the goal, not the goal itself; correct a wrong check, but never weaken one just to pass.

## Engineering

- Hold existing work to the same standard as new work: what does the goal need it for? Before removing it, find out what it protects.
- Delete before you add. Reuse before you build.
- Fix the root cause with the smallest change. Go larger only when it makes the final system simpler.
- Keep a single source of truth.
- Test behavior, not implementation. Prefer automated checks over docs and prompts.

## GOAL.md

Write goals that would still hold if a more capable AI replaced the entire implementation.

- Record the outcome, why it matters, and lasting constraints. Leave out methods, plans, and status.
- Record only what the user explicitly decided. Mark gaps instead of guessing.
- Use one file by default. When a goal needs its own space, move it to `.goals/` and link it from `GOAL.md`.
