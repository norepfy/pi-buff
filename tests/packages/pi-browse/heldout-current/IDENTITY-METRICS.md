# DOM-identity follow-up: model measurements

Only the two newly paired modal tasks. `rounds` in the raw meter includes one local aborted assistant record in baseline seed 511 (15 records, 14 inference request hooks and 14 usage-bearing responses). That attempt has an incomplete usage flag; sum reported usage as a lower bound, not an exact comparison. The detailed interpretation is in [IDENTITY-REPORT.md](IDENTITY-REPORT.md).

| Group | Passed | Usage tokens | Input / cache read / cache write / output | Tokens/success | Model rounds / request hooks | Rounds/success | Fixture GET / POST / other / favicon | Task seconds | Pi retries |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| pair baseline | 1/2 | ≥50099 | 5628 / 43594 / 0 / 877 | — | 24 / 23 | — | 2 / 0 / 0 / 0 | 54.581 | 0 |
| ↳ overlay baseline | 1/2 | ≥50099 | 5628 / 43594 / 0 / 877 | — | 24 / 23 | — | 2 / 0 / 0 / 0 | 54.581 | 0 |
| pair identity | 2/2 | 49410 | 6400 / 42224 / 0 / 786 | 24705.00 | 21 / 21 | 10.50 | 2 / 0 / 0 / 0 | 43.854 | 0 |
| ↳ overlay identity | 2/2 | 49410 | 6400 / 42224 / 0 / 786 | 24705.00 | 21 / 21 | 10.50 | 2 / 0 / 0 / 0 | 43.854 | 0 |
| All inference attempts (not a comparison) | 3/4 | ≥99509 | 12028 / 85818 / 0 / 1663 | — | 45 / 44 | — | 4 / 0 / 0 / 0 | 98.435 | 0 |

| Stage/task/seed | Arm | Outcome | Tokens | Models | Fixture requests | Task seconds | Operation failures (including recovered) |
|---|---|---|---:|---:|---:|---:|---|
| pair/overlay/511/task | baseline | turn-budget, facts | ≥32499 | 15 | 1 | 31.177 | progress:write-guard, near:target, click:target, click:lost-readback |
| pair/overlay/511/task | identity | pass | 19755 | 10 | 1 | 21.372 | — |
| pair/overlay/512/task | identity | pass | 29655 | 11 | 1 | 22.482 | click:target |
| pair/overlay/512/task | baseline | pass | 17600 | 9 | 1 | 23.404 | wait:timeout, click:lost-readback |
