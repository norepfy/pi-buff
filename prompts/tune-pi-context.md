---
description: "Configure Pi global context limits and codemode"
argument-hint: "[models... | config]"
---

Configure Pi's global context and compaction settings in `~/.pi/agent/settings.json` and, for `contextWindow` overrides, `~/.pi/agent/models.json`. **Do not edit or create any files until I confirm.**

Arguments: ${@:-unspecified}

For explicit settings (JSON, key-value pairs or numbers), skip research and defaults. Read the existing files, show the exact diff and wait for confirmation. Flag obvious conflicts without changing my values. For anything unspecified:

1. **Ask.** If I did not specify models, list frequently used models from conversation history for me to choose from. Explain that changes are global by default.
2. **Research and inspect.** Read the existing settings and model files. Verify current data for each model. Do not guess; say if network access is unavailable.
   - Official billing thresholds (e.g. doubled rates above 200k or 272k tokens) are hard limits.
   - MRCR v2 results indicating long-context degradation are supporting evidence.
3. **Propose.**
   - Recommend a `contextWindow` per model based on pricing and quality thresholds. Without a pricing threshold, consider 300k–500k. Keep `compaction.reserveTokens` (16384) and `compaction.keepRecentTokens` (20000) by default; increase as needed, using `compaction.modelOverrides["<provider>/<modelId>"]` when values differ.
   - Check that `maxTokens` fits the context window.
   - Enable global Codemode in `settings.json` if needed: add `"+codemode"` to the end of `defaultTools` and set `codemode.mode` to `"only"`.
   - Show a table (model, billing threshold, MRCR v2, context window, compaction trigger) and the exact JSON diff. Wait for confirmation.
4. **Apply.** After confirmation, merge the changes, preserving unrelated fields and valid JSON. Remind me to run `/reload` or restart Pi. Briefly explain how `codemode.mode: "only"` may affect interactive or streaming tools, image and multimodal results, `tool_call` hooks, and scripting by less capable models.
