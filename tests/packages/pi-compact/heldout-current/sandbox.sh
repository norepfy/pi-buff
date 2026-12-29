#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
root="$PWD/.run"
[[ "$1" =~ ^[a-zA-Z0-9_-]+$ && "$2" =~ ^[ABCD]$ && "$3" =~ ^(compact|demand)$ && "$4" =~ ^(cut|open|lookup|probe|inspect)$ ]]
run="$root/state/$1/$2-$3"
mkdir -p "$run"
bubble=${BENCH_BWRAP:-/nix/store/6ilvnj7fp3gpgsigkxa23bnvxnxbl0d9-bubblewrap-0.13.1/bin/bwrap}
node=${BENCH_OFFLINE_NODE:-/nix/store/bf8l35gnhcq5qxn5yfi9y8fdy72j8m8h-nodejs-24.22.3/bin/node}
node_store="$(dirname "$(dirname "$node")")"
[[ "$node_store" =~ ^/nix/store/[^/]+$ ]]
runtime_mounts=()
while IFS= read -r item; do
  [[ "$item" =~ ^/nix/store/[^/]+$ ]]
  runtime_mounts+=(--ro-bind "$item" "$item")
done < <(nix-store -qR "$node_store")
(( ${#runtime_mounts[@]} > 0 ))
# Optionally overlay only this checkout's extension sources for the local arm.
overlay=()
if [[ "${BENCH_WORKSPACE:-no}" == yes ]]; then
  [[ "$3" == compact ]]
  local_src=$(realpath ../../../../packages/pi-compact/extensions)
  overlay+=(--ro-bind "$local_src" /bench/pi-buff-compact/extensions)
fi
# Package sources and a single already-scrubbed case are the only data inputs.
# No external network, host home, checkout, sockets, credential bridge or /tmp.
exec "$bubble" --unshare-all --die-with-parent --new-session --clearenv \
  "${runtime_mounts[@]}" --dev /dev --proc /proc \
  --ro-bind "$root/stage" /bench "${overlay[@]}" \
  --ro-bind "$root/deps/node_modules" /bench/node_modules \
  --ro-bind "$root/input/$1/$2.json" /input.json \
  --bind "$run" /state --chdir /state \
  --setenv HOME /state --setenv TMPDIR /state --setenv PI_CODING_AGENT_DIR /state --setenv PI_OFFLINE 1 \
  "$node" --disable-warning=ExperimentalWarning --experimental-strip-types /bench/worker.mjs "$3" "$4"
