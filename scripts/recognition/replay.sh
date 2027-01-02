#!/usr/bin/env bash
# Node 24 + Python venv on PATH. Keep all generated scans and feeds outside the repositories.
set -euo pipefail
umask 077
: "${MEMORY_SOURCE:?Set MEMORY_SOURCE to a compatible Companion Memory checkout}"
: "${COMPASS_SOURCE:?Set COMPASS_SOURCE to a compatible Compass checkout}"
export SCAN_SOURCE="$(cd "$(dirname "$0")/../.." && pwd)"
file="$(realpath "$1")"
run="$2"
mkdir "$run"
run="$(cd "$run" && pwd)"
export SCAN_RECOGNITION_SCENES="$file" SCAN_FIXTURES="$run/exports" SCAN_COMPASS_FEEDS="$run/feeds"
export SCAN_RECOGNITION_RECEIPTS="$run/markers.json" COMPASS_SIM_SCREENSHOTS="$run"
mkdir "$SCAN_COMPASS_FEEDS"
(cd "$SCAN_SOURCE" && node scripts/test-simulation.mjs --out "$SCAN_FIXTURES")
if [[ -n "${SCAN_BLENDER_TEST_BIN:-}" ]]; then
    node "$SCAN_SOURCE/scripts/recognition/blender-replay.mjs" "$SCAN_FIXTURES" "$run/blender"
    export SCAN_FIXTURES="$run/blender"
fi
(cd "$MEMORY_SOURCE" && bash scripts/scanned-places/check.sh)
(cd "$COMPASS_SOURCE" && node scripts/test-simulation.mjs)
shift 2
python "$SCAN_SOURCE/scripts/recognition/score.py" "$file" --receipts "$SCAN_RECOGNITION_RECEIPTS" --out "$run/results.json" "$@"
