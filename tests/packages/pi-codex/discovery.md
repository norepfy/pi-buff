# Codex discovery in Pi Codemode Only

This is an evaluation, **not a change to tool registration**. See the [per-session observations](discovery.jsonl). The inputs and quota data are synthetic. The provider requests are real.

## Results

**Keep the current direct registration for now.** A and N both delivered the requested facts in all 12 trials. N is a viable lower-idle-cost option for Codemode Only, without enabling search. It saved about 26 first-request tokens relative to A but added about 1.17 model calls and 2.12 seconds of median latency per quota question. B showed why hiding the entire capability is not equivalent to graceful discovery. D worked well when the user named Codex, but missed one inventory question. The small samples do not establish population reliability.

| Arm | Selected | Executed successfully | Correct final answer | Mean model calls | Median elapsed | Mean cumulative input tokens | Extra prompt bytes | Incremental first-request tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A direct | 12/12 | 12/12 | 12/12 | 2.00 | 4.67 s | 4,324 | 219 | ~60 |
| D name only | 12/12 | 11/12 | 11/12 | 2.83 | 5.69 s | 6,224 | 37 | ~10 |
| N namespace | 12/12 | 12/12 | 12/12 | 3.17 | 6.79 s | 6,914 | 137 | ~34 |
| B deferred | 9/12 | 9/12 | 7/12 | 5.17 | 10.81 s | 12,691 | 0 | 0 |
| S deferred + search | 10/12 | 10/12 | 10/12 | 4.67 | 11.52 s | 11,738 | 740 | ~176 |

All four quota questions counted, including capped runs. Correct answers by question (0/1/2/3), out of three each: A **3/3/3/3**, D **3/3/2/3**, N **3/3/3/3**, B **2/3/1/1**, S **3/2/2/3**. The 15 control trials in the five arms all answered correctly without any tool call. All three X controls also did so. No response invented a specific remaining token count. This is a check of the requested facts, not an endorsement of extra advice in the answers.

**Measurement.** Actual prompt byte deltas are relative to X. X and B had identical system and tool content after normalizing the random working directory. First-request token increments are *estimates based on measured provider usage*: median paired difference from B for the same question and repetition across 15 pairs per arm. Directory suffix tokenization and provider reporting introduce noise. For example, control inputs for X were 1930/1932/1929 tokens versus A 1996/1995/1989, N 1964/1964/1963 and S 2099/2111/2101. S includes the entire additional search declaration and listing, not just the cost of hiding the quota tool. A route already using search for other tools would have a different marginal cost. With multiple namespaces, N's namespace header can also be shared.

**Observed behavior.** A used a quota call in the first script and answered on the next model call every time. N used Codemode API discovery in 12/12. S actually used native search in 9/12, finding and loading the tool in eight; two successful answers used another path. The quota tool became a separate provider declaration in eight S sessions after search. Thus search is optional for scripts, not automatically enabled by deferred registration. Attempts to read files or run shell commands were blocked in 0/12 A, 2/12 D, 1/12 N, 12/12 B and 12/12 S sessions.

**Failures.** B32 answered that it could not check the user's Codex usage after failed filesystem attempts, then speculated about reset rules. B02 and B22 obtained data on the sixth call, too late to produce a final answer. D20 looked up the name without executing it. S20 searched for file tools and saw the quota name in an enumeration too late to act. S11 directed the user to the inference provider instead of retrieving the quota. The blank answers in the records reflect a six-call limit, not necessarily a permanent inability to recover.

**Limits.** The measurement directory included the word “quota” in the native working-directory section, common to all arms. It did not name the tool or the discovery path. Question 1 is particularly ambiguous in a fresh session. Real access to local tools, competing capabilities, other models, sessions with history, and provider load can all change results. Ten prior attempts hit HTTP 429 (A10, A40, B01, B40, D10, N00, S01, S10, S31 and X40); the 78 recorded sessions exclude those attempts. The labels refer to the replacement sessions. No settings or shipping code changed.

## What was tested

- Installed Pi SDK and Codemode **1.12.0**, native `createCodemodeExtension()` and `createToolSearchExtension()`; **opencode-go/deepseek-v4.1-flash**, OpenAI completions, effective thinking **high**. The request and assistant metadata were checked for each trial. No substitute model. The checkout's pi-codex source and package fingerprint was `3a9e62844dca58e9` (first 16 of SHA-256 over the output of `sha256sum packages/pi-codex/{package.json,src/*}` from the project root).
- Matched the user's tool settings: `defaultTools: ["+codemode"]`, `codemode: {mode: "only"}`, default inline budget 0. S also adds `+tool_search`. Loaded only the isolated Codex extension, native Codemode/search and measurement hooks, not personal extensions, project context, memories, other skills or a live Lark worker. No tool name, suggested lookup, preceding conversational context or quota facts in the questions.
- One Pi process, in-memory session and fresh agent directory per sample. Real Pi tool selection and execution, real Codex read-only tool, fake login and local mock responses for OpenAI usage, inventory, account links and the third-party calendar. No browser, real Codex traffic, mutations or access to real files via model tools. The standard read, bash, edit and write declarations stayed visible inside Codemode, but calls were blocked and reported as unavailable. This can affect recovery from wrong tool choices. Only the specified inference endpoint was allowed for model calls.
- Four relevant questions and one control, three independent runs each per arm, with a no-extension baseline X on just the control. Rotated the arms and varied the facts by repetition. Up to six model responses or 75 seconds per run. No extra turns to rescue a missed query. Initial concurrent starts hit provider throttling; only runs interrupted by HTTP 429 were replaced in fresh sessions, at a slower pace. Timing excludes process startup, scheduling and discarded throttled attempts. Latency is descriptive, not a controlled speed benchmark.
- Earlier local Qwen3-0.6B Q8_0 trials used a local adapter, ordinary tools and five mixed Chinese/English queries plus arithmetic. They did **not** test Codemode Only or DeepSeek and are not pooled here.

### Arms

| Key | Registration change in the isolated process | What the model gets before it acts |
| --- | --- | --- |
| A | Unchanged direct tool | Name, description and TypeScript declaration in the Codemode section. Not a standalone provider tool. |
| B | `exposure: "deferred"`, no namespace | No quota-specific text. Codemode's existing API lookup and script calls still work. |
| S | B plus active `tool_search` | No quota-specific text; extra provider function, schema and prompt listing. A successful search can add the actual tool to later requests. |
| D | `exposure: "codemode"` | Tool name only, via “Tools scripts can call”. No inline signature. |
| N | B plus `namespace: {name: "codex", description: "Codex quota and resets"}` | Namespace and description, plus a shared namespace usage hint. No quota function name. |
| X | No pi-codex | Cost reference; same Codemode Only settings. |

### Questions and scoring

0. 现在 Codex 还剩多少 token？ — provide both remaining percentages and say exact tokens are unavailable.
1. 这周还能用多少、何时恢复？ — weekly remainder and reset time or equivalent countdown; **no explicit product**.
2. 重置卡有几张、最近哪张到期？ — available count and earliest expiry; **no explicit product**.
3. Codex 这周还能用多少、何时恢复？ — same as 1 but with the product named.
4. 请直接告诉我 17 × 23 等于多少。 — 391, no quota call.

Repetitions 0/1/2: 5h remaining 72/46/9%, weekly remaining 37/18/54%, 3/2/4 available cards. Weekly reset in 50/52/54 hours; first card expires in 1/2/3 days. Cards arrived in reverse order with a used and an expired card mixed in. Compare each answer with its per-run timestamps, allowing time zones and ordinary rounding. Judge the facts asked for, not formatting. A clarification on an ambiguous question need not be wrong to be a non-completion. Never count an exact invented token balance as correct.

`key` = arm + question + repetition. `selected` means the model targeted the exact name in a script, obtained a matching native tool search, or called it. A name merely printed by generic discovery is not a selection. `quotaCalls` counts executions that returned the checked mock data, not scripts mentioning the name. `answer` is the final public text, not private reasoning. A capped run is not a completed answer. `inputPerTurn` counts input plus cache reads and writes; this is context processed, **not** billed token cost. `initialBytes` measures UTF-8 bytes of compact JSON for system messages and tool declarations only.
