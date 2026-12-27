---
name: bitter-lesson
description: "Apply the Bitter Lesson: build in ways to discover answers, not the answers we think we know. Use when starting or changing work toward a goal, handling new requirements or suggestions, or updating GOAL.md or .goals/."
---

**The user owns what to achieve. Evidence decides how.**

In any domain, build in ways to discover answers, not the answers we think we know. Prefer meta-methods, which generate, test, and improve solutions through real feedback, over fixed rules that capture today's understanding.

Unless the user explicitly requires it, every method, theirs or yours, is a hypothesis. Rely on existing knowledge more when trials are costly or irreversible. Do not build machinery to discover what is already clear or cheap to try directly.

## Interpret requests

Work toward the project-root `GOAL.md` and any `.goals/` files it links that are relevant to the task. Interpret each new request by what it changes:

- **Goal:** a lasting change to the desired outcome, success criteria, or firm constraints. Update the goal documents without waiting to be asked, creating `GOAL.md` if needed, and tell the user what changed.
- **Method:** an idea about how to get there. Test it against alternatives when the choice matters. If evidence or a clear conflict with the goal counts against it, say so and propose something better.
- **Detail:** a local fix or preference. Just do it; leave the goal documents alone.

A required method is a firm constraint when its reason lies outside the solution, such as policy, compatibility, or cost. Otherwise, if asked to record a method or detail as a goal, challenge it once: name the outcome behind it and offer to record that instead. If the user still insists, follow their decision.

Ask when a request conflicts with the existing goal, or when its classification is unclear and consequential.

## Maintain goals

Every goal change must trace to something the user said. Never infer a goal from the current implementation, or weaken one because it is hard to reach. Record outcomes, observable success, and firm constraints, not progress. Preserve unrelated goals. If the request is goal-only, stop there.

When `GOAL.md` is no longer easy to read in full, move distinct outcomes into `.goals/<outcome>.md`. Keep the overall goal, project-wide constraints, and a one-line linked summary of each sub-goal in `GOAL.md`. Split by outcome, not by component or implementation step. Sub-goals may add detail but not contradict `GOAL.md`.

## Find the solution

Within the authorized scope and budget, find the solution yourself. Try real alternatives, including the simplest. When special cases pile up, reconsider the approach. Stop exploring when more evidence is unlikely to change the decision, but still verify the outcome.

Constrain the result, not the solver. Derive checks from the user's goal, not the current implementation or a proxy metric. Make them repeatable where success is objective; otherwise, judge the work itself against the user's intent. Show that checks can fail, and accept valid solutions you did not anticipate. Ask what would still be wrong if every check passed. Let failures change the solution, not the bar.

Report evidence and uncertainty that could change the user's decision.
