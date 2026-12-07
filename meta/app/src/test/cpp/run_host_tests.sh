#!/bin/sh
# The MX Ink layer's host tests (mxink_host_test.cpp beside this script): the decisions in
# meta/app/src/main/cpp/mxink/ that make no OpenXR runtime call, compiled with this machine's clang++ (or $CXX)
# against the vendored OpenXR headers, with every warning an error, and run. From anywhere:
#
#   sh meta/app/src/test/cpp/run_host_tests.sh [output folder]
#
# The test binary goes to the output folder, meta/app/build/host-tests by default. On a shared machine, run it through
# the same lock as any other compile. It exits non-zero when the code does not compile cleanly or a test fails.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
app=$(cd "$here/../../.." && pwd)
src="$app/src/main/cpp"
out=${1:-"$app/build/host-tests"}
mkdir -p "$out"

"${CXX:-clang++}" -std=c++17 -Wall -Wextra -Werror -DXR_NO_PROTOTYPES \
  -isystem "$src/third_party/openxr/include" -I "$src/mxink" \
  "$here/mxink_host_test.cpp" "$src/mxink/decisions.cpp" "$src/mxink/mirror.cpp" "$src/mxink/snapshot.cpp" \
  -o "$out/mxink_host_test"
"$out/mxink_host_test"
