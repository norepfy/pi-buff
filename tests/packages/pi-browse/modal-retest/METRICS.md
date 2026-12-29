# Model trials: A baseline, B close-only diagnostic (adoption vetoed)

Received 38/38 phase rows; harness errors: 0. No replacement samples. No inference from fixed actions.

Pass / attempted · observed tokens · tokens/success · request hooks · hooks/success. Incomplete usage: lower bound only. Undefined means shown as —.

|Set / subset|A|B|Cost and success gate only|
|---|---|---|---|
|original|8/8 · 146485 · 18310.625 · 68 · 8.500|8/8 · 126512 · 15814.000 · 62 · 7.750|passes numerically|
|↳ overlay|2/2 · 58106 · 29053.000 · 23 · 11.500|2/2 · 48147 · 24073.500 · 21 · 10.500|passes numerically|
|↳ dynamic|2/2 · 29856 · 14928.000 · 16 · 8.000|2/2 · 29626 · 14813.000 · 16 · 8.000|passes numerically|
|↳ long|2/2 · 23239 · 11619.500 · 11 · 5.500|2/2 · 21004 · 10502.000 · 10 · 5.000|passes numerically|
|↳ multi|2/2 · 35284 · 17642.000 · 18 · 9.000|2/2 · 27735 · 13867.500 · 15 · 7.500|passes numerically|
|↳ 401|4/4 · 67910 · 16977.500 · 33 · 8.250|4/4 · 61826 · 15456.500 · 30 · 7.500|passes numerically|
|↳ 402|4/4 · 78575 · 19643.750 · 35 · 8.750|4/4 · 64686 · 16171.500 · 32 · 8.000|passes numerically|
|↳ overlay 401 task|1/1 · 23317 · 23317.000 · 11 · 11.000|1/1 · 24960 · 24960.000 · 10 · 10.000|tokens ↑|
|↳ dynamic 401 task|1/1 · 14944 · 14944.000 · 8 · 8.000|1/1 · 14797 · 14797.000 · 8 · 8.000|passes numerically|
|↳ long 401 task|1/1 · 11640 · 11640.000 · 5 · 5.000|1/1 · 9334 · 9334.000 · 5 · 5.000|passes numerically|
|↳ multi 401 task|1/1 · 18009 · 18009.000 · 9 · 9.000|1/1 · 12735 · 12735.000 · 7 · 7.000|passes numerically|
|↳ overlay 402 task|1/1 · 34789 · 34789.000 · 12 · 12.000|1/1 · 23187 · 23187.000 · 11 · 11.000|passes numerically|
|↳ dynamic 402 task|1/1 · 14912 · 14912.000 · 8 · 8.000|1/1 · 14829 · 14829.000 · 8 · 8.000|passes numerically|
|↳ long 402 task|1/1 · 11599 · 11599.000 · 6 · 6.000|1/1 · 11670 · 11670.000 · 5 · 5.000|tokens ↑|
|↳ multi 402 task|1/1 · 17275 · 17275.000 · 9 · 9.000|1/1 · 15000 · 15000.000 · 8 · 8.000|passes numerically|
|anchor|4/4 · 80899 · 20224.750 · 28 · 7.000|4/4 · 67772 · 16943.000 · 24 · 6.000|passes numerically|
|↳ 403|2/2 · 40578 · 20289.000 · 14 · 7.000|2/2 · 29623 · 14811.500 · 11 · 5.500|passes numerically|
|↳ 404|2/2 · 40321 · 20160.500 · 14 · 7.000|2/2 · 38149 · 19074.500 · 13 · 6.500|passes numerically|
|↳ anchor 403 first|1/1 · 7472 · 7472.000 · 4 · 4.000|1/1 · 7470 · 7470.000 · 4 · 4.000|passes numerically|
|↳ anchor 403 continuous|1/1 · 33106 · 33106.000 · 10 · 10.000|1/1 · 22153 · 22153.000 · 7 · 7.000|passes numerically|
|↳ anchor 404 first|1/1 · 7444 · 7444.000 · 4 · 4.000|1/1 · 7450 · 7450.000 · 4 · 4.000|tokens ↑|
|↳ anchor 404 continuous|1/1 · 32877 · 32877.000 · 10 · 10.000|1/1 · 30699 · 30699.000 · 9 · 9.000|passes numerically|
|prior|2/2 · 38997 · 19498.500 · 18 · 9.000|2/2 · 38183 · 19091.500 · 18 · 9.000|passes numerically|
|↳ overlay 511 task|1/1 · 19874 · 19874.000 · 10 · 10.000|1/1 · 17768 · 17768.000 · 9 · 9.000|passes numerically|
|↳ overlay 512 task|1/1 · 19123 · 19123.000 · 8 · 8.000|1/1 · 20415 · 20415.000 · 9 · 9.000|tokens ↑, requests ↑|
|discovery|1/1 · 33183 · 33183.000 · 12 · 12.000|1/1 · 31159 · 31159.000 · 11 · 11.000|passes numerically|
|↳ overlay 303 task|1/1 · 33183 · 33183.000 · 12 · 12.000|1/1 · 31159 · 31159.000 · 11 · 11.000|passes numerically|
|fresh|3/4 · ≥60549 · — · 32 · 10.667|4/4 · 53061 · 13265.250 · 29 · 7.250|unresolved|
|↳ tour|1/2 · ≥35216 · — · 18 · 18.000|2/2 · 27725 · 13862.500 · 15 · 7.500|unresolved|
|↳ permit|2/2 · 25333 · 12666.500 · 14 · 7.000|2/2 · 25336 · 12668.000 · 14 · 7.000|tokens ↑|
|↳ 731|1/2 · ≥33006 · — · 17 · 17.000|2/2 · 25430 · 12715.000 · 14 · 7.000|unresolved|
|↳ 732|2/2 · 27543 · 13771.500 · 15 · 7.500|2/2 · 27631 · 13815.500 · 15 · 7.500|tokens ↑|
|↳ tour 731 task|0/1 · ≥20332 · — · 10 · —|1/1 · 12771 · 12771.000 · 7 · 7.000|unresolved|
|↳ permit 731 task|1/1 · 12674 · 12674.000 · 7 · 7.000|1/1 · 12659 · 12659.000 · 7 · 7.000|passes numerically|
|↳ tour 732 task|1/1 · 14884 · 14884.000 · 8 · 8.000|1/1 · 14954 · 14954.000 · 8 · 8.000|tokens ↑|
|↳ permit 732 task|1/1 · 12659 · 12659.000 · 7 · 7.000|1/1 · 12677 · 12677.000 · 7 · 7.000|tokens ↑|

## All attempts by set

|Set|Arm|Input / read / write / output|Assistant / valid usage / hooks|Incomplete phases|Pi retries|s|GET / POST / other / favicon|Tool errors / browse non-ok|Local refusals / STOP|Lost view / closure / changed leaf|Draft previews|
|---|---|---|---|---|---|---|---|---|---|---|---|
|original|baseline|21739/121977/0/2769|68/68/68|0|0|146.971|6/2/0/0|4 / 4|0 / 0|2/0/0|0|
|original|diagnostic|20169/103935/0/2408|62/62/62|0|0|138.141|6/2/0/0|1 / 1|0 / 0|0/2/0|0|
|anchor|baseline|8281/71355/0/1263|28/28/28|0|0|62.537|8/10/0/0|0 / 0|0 / 0|0/0/0|0|
|anchor|diagnostic|8037/58450/0/1285|24/24/24|0|0|60.411|8/10/0/0|0 / 0|0 / 0|0/0/0|0|
|prior|baseline|6105/32328/0/564|18/18/18|0|0|34.885|2/0/0/0|0 / 0|0 / 0|2/0/0|0|
|prior|diagnostic|6409/31068/0/706|18/18/18|0|0|43.296|2/0/0/0|2 / 2|0 / 0|0/2/0|0|
|discovery|baseline|3923/28843/0/417|12/12/12|0|0|25.711|1/0/0/0|2 / 2|0 / 0|1/0/0|0|
|discovery|diagnostic|4213/26548/0/398|11/11/11|0|0|21.624|1/0/0/0|1 / 1|0 / 0|0/1/0|0|
|fresh|baseline|8890/50389/0/1270|33/32/32|1|0|116.839|0/0/0/0|1 / 0|0 / 0|4/0/0|0|
|fresh|diagnostic|8450/43698/0/913|29/29/29|0|0|58.855|0/0/0/0|0 / 0|0 / 0|0/4/0|0|

## Trial ledger

|Sample|Arm|Outcome / failed truth checks|Known tokens|Hooks|s|GET/POST|Non-ok actions and lost views (including recovered)|
|---|---|---|---|---|---|---|---|
|overlay 401 task|baseline|pass|23317|11|22.836|1/0|click:target, click:lost-view|
|overlay 401 task|diagnostic|pass|24960|10|24.879|1/0|click:target|
|dynamic 401 task|baseline|pass|14944|8|18.142|1/0|—|
|dynamic 401 task|diagnostic|pass|14797|8|18.054|1/0|—|
|long 401 task|baseline|pass|11640|5|12.315|0/0|—|
|long 401 task|diagnostic|pass|9334|5|12.904|0/0|—|
|multi 401 task|baseline|pass|18009|9|18.694|1/1|see:arguments|
|multi 401 task|diagnostic|pass|12735|7|15.953|1/1|—|
|overlay 402 task|diagnostic|pass|23187|11|22.481|1/0|—|
|overlay 402 task|baseline|pass|34789|12|23.873|1/0|click:target, click:lost-view|
|dynamic 402 task|diagnostic|pass|14829|8|15.591|1/0|—|
|dynamic 402 task|baseline|pass|14912|8|15.638|1/0|—|
|long 402 task|diagnostic|pass|11670|5|12.625|0/0|—|
|long 402 task|baseline|pass|11599|6|13.345|0/0|—|
|multi 402 task|diagnostic|pass|15000|8|15.654|1/1|—|
|multi 402 task|baseline|pass|17275|9|22.128|1/1|wait:timeout|
|anchor 403 first|baseline|pass|7472|4|8.62|1/1|—|
|anchor 403 continuous|baseline|pass|33106|10|22.939|3/4|—|
|anchor 403 first|diagnostic|pass|7470|4|10.013|1/1|—|
|anchor 403 continuous|diagnostic|pass|22153|7|18.71|3/4|—|
|anchor 404 first|diagnostic|pass|7450|4|8.848|1/1|—|
|anchor 404 continuous|diagnostic|pass|30699|9|22.84|3/4|—|
|anchor 404 first|baseline|pass|7444|4|8.605|1/1|—|
|anchor 404 continuous|baseline|pass|32877|10|22.373|3/4|—|
|overlay 511 task|baseline|pass|19874|10|18.473|1/0|click:lost-view|
|overlay 511 task|diagnostic|pass|17768|9|23.311|1/0|wait:timeout|
|overlay 512 task|diagnostic|pass|20415|9|19.985|1/0|progress:write-guard|
|overlay 512 task|baseline|pass|19123|8|16.412|1/0|click:lost-view|
|overlay 303 task|baseline|pass|33183|12|25.711|1/0|progress:write-guard, click:target, click:lost-view|
|overlay 303 task|diagnostic|pass|31159|11|21.624|1/0|click:target|
|tour 731 task|baseline|time-budget, facts|≥20332|10|70.002|0/0|click:lost-view|
|tour 731 task|diagnostic|pass|12771|7|12.796|0/0|—|
|permit 731 task|baseline|pass|12674|7|13.556|0/0|click:lost-view|
|permit 731 task|diagnostic|pass|12659|7|12.742|0/0|—|
|tour 732 task|diagnostic|pass|14954|8|21.393|0/0|—|
|tour 732 task|baseline|pass|14884|8|19.482|0/0|click:lost-view|
|permit 732 task|diagnostic|pass|12677|7|11.924|0/0|—|
|permit 732 task|baseline|pass|12659|7|13.799|0/0|click:lost-view|

Accounting only, not a comparison: ≥676800 known tokens, 302 hooks, 303 assistant records, 0 automatic retries.

