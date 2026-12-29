#!/bin/bash
# Run only the local, install-free tests, against a disposable patched copy.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
root=$PWD
src=$(realpath ../../../../packages)
home=$(mktemp -d "$root"/t-XXXXXX)
trap 'rm -rf "$home"' EXIT
mkdir -p "$home"/{tmp,x,packages/pi-browse,tests/packages/pi-browse/{bench,test}}
pkg=$home/packages/pi-browse
testroot=$home/tests/packages/pi-browse
cp -R "$src"/pi-browse/{chrome,src,native,package.json} "$pkg/"
cp ../tsconfig.json "$testroot/"
cp ../test/{page,contract,browser,diagnostics}.test.mjs "$testroot/test"
cp ../bench/{metrics,metrics.test,chrome,fixture,fixture.check}.mjs "$testroot/bench"
ln -s "$src/node_modules" "$home/node_modules"
(cd "$pkg"; patch -s --batch --fuzz=0 -p1 < "$root/close-only.patch"; cd chrome; sha256sum -c "$root/CLOSE.sha256")
cd "$testroot"
env -i PATH="$PATH" LANG=C.UTF-8 HOME="$home" CHROME="$root/chrome.sh" XDG_RUNTIME_DIR="$home/x" \
  PI_BROWSE_DIR=/tmp/n PI_CODING_AGENT_DIR=/tmp/agent \
  unshare --user --map-current-user --keep-caps --net --mount --pid --fork --kill-child \
  sh -ec 'ip link set lo up
    test "$(ip -o link show | wc -l)" -eq 1
    mount --bind "$HOME/tmp" /tmp
    export TMPDIR=/tmp
    exec setpriv --ambient-caps=-all --inh-caps=-all --bounding-set=-all "$@"' lab \
    bash -ec '"$HOME/node_modules/.bin/tsc" -p tsconfig.json && echo "typecheck: pass" || exit 2
      node --test --test-concurrency=1 --test-reporter=tap test/*.test.mjs bench/metrics.test.mjs bench/fixture.check.mjs' \
  | grep -E '^typecheck|^((not )?ok |1\.\.|# (pass|fail|tests|skipped|cancelled|duration_ms)|.*error TS[0-9]+:)'
echo "regression complete"
