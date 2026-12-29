#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
root=$PWD/.run
mkdir -p "$root"/{deps,stage/node_modules}
printf '{"name":"heldout-sandbox-deps","private":true,"dependencies":{"@earendil-works/pi-coding-agent":"1.12.0","typebox":"1.3.27"}}\n' > "$root/deps/package.json"
touch "$root/deps/empty-config"
cp sandbox-lock.json "$root/deps/package-lock.json"
(cd "$root/deps"; env -i PATH="$PATH" HOME="$PWD" TMPDIR="$PWD" npm ci --registry https://registry.npmjs.org --ignore-scripts --no-audit --no-fund --userconfig /dev/null --globalconfig "$PWD/empty-config" --cache "$root/npm-cache")
for row in \
 'pi-buff-compact 0.2.10 c59d34e942fc043bbb864790841c9a9a639fd4eb7336effda610cc8ebcdf9fea62d7b7a320c7e5eb5fb3fad79d67e5aca2f492594227878498bfb9b062fdb99f' \
 'pi-demand-compact 0.8.3 dc0f87fedd430e715742a1c8c01b2c23a17fa496b0dc91b193e0fd1d77ed644946885edde88feb84f0b339f04e55eb7461bb4a09a56acdb136d35e058996348d'; do
  read -r pkg ver hash <<< "$row"
  mkdir -p "$root/stage/$pkg"
  curl --disable -fsSL --proto '=https' --max-time 30 "https://registry.npmjs.org/$pkg/-/$pkg-$ver.tgz" > "$root/$pkg.tgz"
  printf '%s  %s\n' "$hash" "$root/$pkg.tgz" | sha512sum -c
  tar xzf "$root/$pkg.tgz" --strip-components=1 --no-same-owner --no-same-permissions -C "$root/stage/$pkg"
done
cp worker.mjs "$root/stage/"
