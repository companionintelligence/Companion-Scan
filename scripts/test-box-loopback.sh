#!/bin/sh
# Linux shared hosts only. A change on an unrelated interface can interrupt
# Chromium's module requests, even to localhost. Keep the whole mock stack in
# one private network. No external servers, downloads, or hardware bridges.
set -eu
cd "$(dirname "$0")/.."
exec unshare --user --map-root-user --net sh -ec '
  ip link set lo up
  # Chromium reports offline with only lo. This dummy interface has no peer
  # or default route. Upload tests still talk exclusively to local fixtures.
  ip link add qa0 type dummy
  ip addr add 192.0.2.1/32 dev qa0
  ip link set qa0 up
  exec node scripts/test-box.mjs "$@"
' test-box-loopback "$@"
