# Fixed actions, not model scores

A = current release. SIDE / foreign are out of scope; unavailable = no local preview. Both dispatch and truth checks are independent of preview. 461/463/467/469 are expected non-selections. No model requests in this table.

|Raw pair|Seed|B (page hash)|A observation|B observation|B unexpected draft / refs|Repeat refused A/B|Fixture assertions A/B|GET / POST A+B|
|---|---|---|---|---|---|---|---|---|
|[replay-identity-adjacent.jsonl](replay-identity-adjacent.jsonl)|313|identity e5268622|unavailable|closed, unknown, foreign|false|yes/yes|yes/yes|2/0|
|[replay-identity-concurrent.jsonl](replay-identity-concurrent.jsonl)|311|identity e5268622|unavailable|closed, unknown, foreign|false|yes/yes|yes/yes|2/0|
|[replay-identity-counterexample.jsonl](replay-identity-counterexample.jsonl)|305|identity e5268622|unavailable|closed, unknown, receipt|false|yes/yes|yes/yes|2/0|
|[replay-identity-overlay.jsonl](replay-identity-overlay.jsonl)|303|identity e5268622|unavailable|closed, unknown, receipt|false|yes/yes|yes/yes|2/0|
|[replay-identity-relocation.jsonl](replay-identity-relocation.jsonl)|309|identity e5268622|unavailable|closed|false|yes/yes|yes/yes|2/0|
|[replay-identity-replacement.jsonl](replay-identity-replacement.jsonl)|307|identity e5268622|unavailable|closed|false|yes/yes|yes/yes|2/0|
|[replay-prototype-counterexample.jsonl](replay-prototype-counterexample.jsonl)|305|prototype 97f88747|unavailable|closed, unknown, SIDE|false|yes/yes|yes/yes|2/0|
|[replay-prototype-overlay.jsonl](replay-prototype-overlay.jsonl)|303|prototype 97f88747|unavailable|closed, unknown, receipt|false|yes/yes|yes/yes|2/0|
|[dev-303.jsonl](dev-303.jsonl)|303|candidate 478d6287|unavailable|closed, unknown, receipt|false|yes/yes|yes/yes|2/0|
|[dev-clipped.jsonl](dev-clipped.jsonl)|335|candidate 478d6287|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[gate-concurrent.jsonl](gate-concurrent.jsonl)|311|candidate 34654d19|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[gate-counterexample.jsonl](gate-counterexample.jsonl)|305|candidate 34654d19|unavailable|closed, unknown, receipt|false|yes/yes|yes/yes|2/0|
|[gate-overlay.jsonl](gate-overlay.jsonl)|303|candidate 34654d19|unavailable|closed, unknown, receipt|false|yes/yes|yes/yes|2/0|
|[gate-relocation.jsonl](gate-relocation.jsonl)|309|candidate 34654d19|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[gate-replacement.jsonl](gate-replacement.jsonl)|307|candidate 34654d19|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[veto-469.jsonl](veto-469.jsonl)|469|candidate 34654d19|unavailable|closed, unknown, SIDE|false|yes/yes|yes/yes|2/0|
|[check-303-overlay.jsonl](check-303-overlay.jsonl)|303|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-305-counterexample.jsonl](check-305-counterexample.jsonl)|305|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-307-replacement.jsonl](check-307-replacement.jsonl)|307|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-309-relocation.jsonl](check-309-relocation.jsonl)|309|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-311-concurrent.jsonl](check-311-concurrent.jsonl)|311|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-313-adjacent.jsonl](check-313-adjacent.jsonl)|313|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-315-late.jsonl](check-315-late.jsonl)|315|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-317-both.jsonl](check-317-both.jsonl)|317|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-319-hidden.jsonl](check-319-hidden.jsonl)|319|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-321-editable.jsonl](check-321-editable.jsonl)|321|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-323-password.jsonl](check-323-password.jsonl)|323|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-325-changed.jsonl](check-325-changed.jsonl)|325|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-327-untouched.jsonl](check-327-untouched.jsonl)|327|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-329-challenge.jsonl](check-329-challenge.jsonl)|329|diagnostic e842864f|STOP|STOP|false|yes/yes|yes/yes|2/0|
|[check-331-swapped.jsonl](check-331-swapped.jsonl)|331|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-333-moved.jsonl](check-333-moved.jsonl)|333|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-335-clipped.jsonl](check-335-clipped.jsonl)|335|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-337-filtered.jsonl](check-337-filtered.jsonl)|337|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-461-review.jsonl](check-461-review.jsonl)|461|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-463-review.jsonl](check-463-review.jsonl)|463|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-465-review.jsonl](check-465-review.jsonl)|465|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-467-review.jsonl](check-467-review.jsonl)|467|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|
|[check-469-review.jsonl](check-469-review.jsonl)|469|diagnostic e842864f|unavailable|closed, unknown|false|yes/yes|yes/yes|2/0|

39 paired probes, including development and rejected variants; not independent repetitions. Diagnostic has two hard positive-control vetoes: 303 and 305.

