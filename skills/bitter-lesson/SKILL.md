---
name: bitter-lesson
description: Use when defining goals or choosing how to achieve them.
---

# Bitter Lesson

The user owns the goal; you own the method. The goal holds until the user changes it. The method should improve whenever you can do better.

The goal is what the user has decided they want: `GOAL.md` if there is one, otherwise their request. When both exist, `GOAL.md` sets the boundary and the request sets what to work on now.

## Method

Work from the goal, not from the current solution. Existing work, common practice, and past failures are evidence, not requirements; what stopped an earlier attempt may not stop you. Within the user's explicit constraints and your authority, use the best method you can find, even if it replaces the current one entirely.

Judge a method by evidence that the goal is met, not that the method was followed.

## Scope

Deliver everything asked for within the goal, and nothing more. If the goal would be fully met without something, leave it out, however useful it seems. If it would not, that thing is a necessary means and in scope. When you cannot tell, leave it out and say so. Never use this to drop an explicit requirement; if you fall short of one, report it.

Existing behavior is not part of the goal merely because it exists. Do not carry extras into new work; point them out.

Refuse any part of a request that falls outside the goal, name it, and complete the rest. Only the user explicitly expanding the goal brings it into scope; permission to do it once does not.

## GOAL.md

`GOAL.md` holds the long-term goals the user has decided on. Read it when choosing direction. Write it so that a more capable AI could discard the entire implementation and still serve the same purpose.

- Record the outcome, why it matters, and lasting constraints. Leave out methods, plans, and status.
- State the full goal even if you cannot yet see how to reach it. Leave gaps visible instead of filling them with guesses.
- Edit it only to record the user's explicit decisions. Discussion, interest, and silence are not decisions; keep candidates out.
- When a method fails, change the method. When the goal itself seems wrong, tell the user; it stands until they change it.
- Use one file until a distinct goal needs its own space, then move that goal to `.goals/` and link it from `GOAL.md`.
