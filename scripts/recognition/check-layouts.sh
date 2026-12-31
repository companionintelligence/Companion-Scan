#!/usr/bin/env bash
# Optional local regression. See check-layouts.md for requirements and scope.
set -euo pipefail
umask 077
if [[ $# != 1 ]]; then
  echo 'Usage: MEMORY_SOURCE=... COMPASS_SOURCE=... check-layouts.sh REPLAY_DIR' >&2
  exit 2
fi
: "${MEMORY_SOURCE:?Set MEMORY_SOURCE to the installed Memory checkout}"
: "${COMPASS_SOURCE:?Set COMPASS_SOURCE to the installed Compass checkout}"
scan="$(cd "$(dirname "$0")/../.." && pwd -P)"
memory="$(cd "$MEMORY_SOURCE" && pwd -P)"
compass="$(cd "$COMPASS_SOURCE" && pwd -P)"
replay="$(cd "$1" && pwd -P)"
[[ -f "$memory/.pnp.loader.mjs" && -f "$memory/.pnp.cjs" ]] || {
  echo 'Install Memory Yarn PnP dependencies first.' >&2
  exit 2
}
scratch="$(mktemp -d "${TMPDIR:-/tmp}/scan-layouts.XXXXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
scratch="$(cd "$scratch" && pwd -P)"
# The two JSON files include temporary review IDs. Only a summary leaves scratch.
node "$scan/scripts/recognition/layout-fixtures.mjs" "$replay" "$scratch"
cp "$memory/scripts/scanned-places/check-layouts.cjs" "$scratch/"
(
  cd "$scratch"
  printf '%s\n' '{"private":true,"type":"commonjs"}' > package.json
  npm install --prefer-offline --ignore-scripts --no-audit --no-fund --no-save @electric-sql/pglite@0.6.3 >&2
  node --experimental-loader "$memory/.pnp.loader.mjs" check-layouts.cjs "$memory" "$scan"
)
node "$compass/scripts/test-layouts.mjs" "$scratch"
