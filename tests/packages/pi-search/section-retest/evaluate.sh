#!/bin/sh
# Run only with authorization. Refuse to overwrite either set.
set -euC
umask 077
cd "$(dirname "$0")"
python3 preflight.py
mkdir evaluation
export PI_SDK_DIR="${PI_SDK_DIR:-$HOME/.bun/install/global/node_modules/@earendil-works/pi-coding-agent}"
for set in original fresh; do
  flag=
  if [ "$set" = fresh ];then flag=--fresh;fi
  env -i HOME="$HOME" PATH="$PATH" TMPDIR="$PWD/evaluation" PI_SDK_DIR="$PI_SDK_DIR" node run.mjs model $flag >"evaluation/$set.jsonl"
done
