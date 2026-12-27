#!/bin/sh
# Linux shared hosts only. A change on an unrelated interface can interrupt
# Chromium's module requests, even to localhost. Keep the whole mock stack in
# one private network. No external servers, downloads, or hardware bridges.
set -eu
cd "$(dirname "$0")/.."
exec unshare --user --map-root-user --net sh -ec '
  ip link set lo up
  exec node scripts/test-box.mjs "$@"
' test-box-loopback "$@"
