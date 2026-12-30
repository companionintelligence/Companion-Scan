#!/usr/bin/env bash
# Run inside a fresh private evaluation directory, with staged models and active Python 3.12 env.
set -euo pipefail
umask 077
tools_dir="$(cd "$(dirname "$0")" && pwd)"
: "${MEMORY_SOURCE:?Set MEMORY_SOURCE to a compatible Companion Memory checkout}"
: "${COMPASS_SOURCE:?Set COMPASS_SOURCE to a compatible Compass checkout}"
export HF_HUB_OFFLINE=1 PYTORCH_ENABLE_MPS_FALLBACK=1
export NODE_PATH="$PWD/node_modules${NODE_PATH:+:$NODE_PATH}"
for dest in frames grounded-general candidates.json owl.json siglip.json preliminary.json rejected.json selected.json replay review.html extras.html; do
    if [[ -e "$dest" ]]; then
        echo "Use a new evaluation directory. Already present: $dest" >&2
        exit 1
    fi
done
node -e 'require("gltf-validator")'
python "$tools_dir/model_pins.py"
python "$tools_dir/views.py" frames
python "$tools_dir/grounded.py" general
python "$tools_dir/fuse.py" candidates.json grounded-general --anchor --limit 24
python "$tools_dir/evidence.py" owl owl.json
python "$tools_dir/evidence.py" siglip siglip.json --scenes candidates.json
python "$tools_dir/curate.py" candidates.json preliminary.json
python "$tools_dir/refine.py" preliminary.json selected.json
bash "$tools_dir/replay.sh" selected.json replay --min-boxes 55 --min-placed 55 --max-tags 140
node "$tools_dir/validate.cjs" replay
python "$tools_dir/audit_extras.py" preliminary.json selected.json replay
python "$tools_dir/extra_review.py" preliminary.json replay rejected.json extras.html
python "$tools_dir/audit_misses.py" replay/results.json selected.json > replay/misses.json
python "$tools_dir/review.py" review.html --run 'Grounding DINO + SAM 2, SigLIP 2 and OWLv2' replay selected.json
