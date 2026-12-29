#!/bin/bash
set -eu
pair() {
  node run.mjs probe --variant "$1" --case "$2" --seed "$3" --order AB --out "replay-$1-$2.jsonl"
}
# First, replay-prototype-counterexample.jsonl (run separately on initial execution).
if [[ ! -e replay-prototype-counterexample.jsonl ]]; then pair prototype counterexample 305; fi
pair prototype overlay 303
pair identity counterexample 305
pair identity overlay 303
pair identity replacement 307
pair identity relocation 309
pair identity concurrent 311
pair identity adjacent 313
echo done
