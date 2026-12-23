# Companion Scan VPS worker (wave 22, ticket 0001; ADR 0018 decisions 7 and 8).
#
# OpenVPS MapLocalizer and the HLOC build scripts at the pin, with the patches that
# scripts/prepare.mjs applies, plus this subsystem's Node service at /app/vps-worker.
# It follows upstream's maplocalizer/Dockerfile at openvps@dd8df87 (base image, apt packages,
# pip packages, torch 2.4.1 and pycolmap 3.13), with these changes:
#   - torch, torchvision, torchaudio and pycolmap are installed at the pinned versions before
#     HLOC and held there by a constraints file, so HLOC's open requirements do not pull the
#     newest torch first only for it to be uninstalled. The resulting versions are the same.
#   - Node 26 for Linux, checked against nodejs.org's SHASUMS256.txt and the hash pinned here.
#   - From OpenVPS only maplocalizer/ and mapbuilder/scripts_mapping/. From HLOC's
#     third_party/SuperGluePretrainedNetwork only the SuperPoint code and weights.
#   - The NetVLAD and LightGlue weights, fetched at build time from where HLOC's and LightGlue's own
#     code fetches them, checked against the sha256 pinned here and left where that code looks.
#   - server/.env: debug=False, maxLoadedMaps=3, uploadsDir=MAPS_DIR.
#   - No EXPOSE and no published port. The container joins a private network
#     (docker/compose.yaml).
#
# Licence fence: SuperPoint's weights are licensed for non-commercial research only. Build this
# image on the owner's PC. Never push it, tag it for a registry or give it to anyone.
#
# Build from the repository root, after `node subsystems/vps-worker/scripts/prepare.mjs`:
#   docker build -f subsystems/vps-worker/docker/Dockerfile \
#     --build-context openvps=subsystems/vps-worker/work/openvps \
#     --build-context hloc=subsystems/vps-worker/work/hloc \
#     -t companion-scan-vps-worker:local subsystems/vps-worker
# Layers run from heavy and stable (base, apt, Node, pip, HLOC, weights) to light and changing
# (patched OpenVPS, then this subsystem), so a code change rebuilds only the last layers.
#
# Run it with the GPU (--gpus all) and a /dev/shm of 1 GiB or more (upstream's compose file gives
# 4 GB): HLOC's feature and match loaders pass batches through shared memory, and Docker's default
# 64 MiB ends a build's matching stage with a bus error.

FROM nvidia/cuda:12.9.1-cudnn-devel-ubuntu24.04@sha256:a2e1e2360c85298ac47ec2543b406ab1e8cec42e31ee47e4d32140ebc82e1067 AS deps

WORKDIR /app

ENV DEBIAN_FRONTEND=noninteractive

# Basic dependencies (as upstream)
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update && apt-get upgrade -y && apt-get install -y \
    apt-utils \
    build-essential \
    cmake \
    curl \
    git \
    ninja-build \
    unzip \
    wget

# Dependencies of COLMAP / HLOC (as upstream)
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get install -y \
    libboost-program-options-dev \
    libboost-graph-dev \
    libboost-system-dev \
    libeigen3-dev \
    libflann-dev \
    libfreeimage-dev \
    libmetis-dev \
    libgoogle-glog-dev \
    libgtest-dev \
    libgmock-dev \
    libsqlite3-dev \
    libglew-dev \
    qtbase5-dev \
    libqt5opengl5-dev \
    libcgal-dev \
    libceres-dev \
    libeigen3-dev \
    libsuitesparse-dev

# Python devtools (as upstream)
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get install -y \
    python3-dev \
    python3-setuptools \
    python3-pip \
    python3-venv

# Node 26 for the subsystem's service (not in upstream's image)
ARG NODE_VERSION=26.15.1
ARG NODE_SHA256=382e7f8a496c242fcfa2063d23d7904cb5b0629a6cb059e26548f047511e41ae
RUN set -eu; cd /tmp; \
    tarball="node-v${NODE_VERSION}-linux-x64.tar.xz"; \
    curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/${tarball}"; \
    curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"; \
    grep "  ${tarball}\$" SHASUMS256.txt | sha256sum -c -; \
    echo "${NODE_SHA256}  ${tarball}" | sha256sum -c -; \
    tar -xJf "${tarball}" -C /opt --no-same-owner; \
    ln -s "/opt/node-v${NODE_VERSION}-linux-x64" /opt/node; \
    rm -f "${tarball}" SHASUMS256.txt
ENV PATH="/opt/node/bin:$PATH"
RUN node --version

# Python virtual environment (as upstream)
ENV VIRTUAL_ENV=/opt/venv
RUN python3 -m venv $VIRTUAL_ENV
ENV PATH="$VIRTUAL_ENV/bin:$PATH"

# OpenCV and other basic dependencies (as upstream)
RUN --mount=type=cache,target=/root/.cache/pip python3 -m pip install --upgrade \
    numpy pyyaml \
    opencv-python \
    opencv-contrib-python \
    transforms3d \
    setuptools

# The versions upstream installs after HLOC, installed first and held by a constraints file
RUN printf '%s\n' torch==2.4.1 torchvision==0.19.1 torchaudio==2.4.1 pycolmap==3.13 > /opt/pins.txt
RUN --mount=type=cache,target=/root/.cache/pip python3 -m pip install -c /opt/pins.txt \
    torch torchvision torchaudio pycolmap

# HLOC at the pin (work/hloc, from prepare.mjs). From its submodules only SuperPoint's code and
# weights: no SuperGlue weights, and no d2net, r2d2 or deep-image-retrieval.
COPY --from=hloc setup.py requirements.txt README.md LICENSE /app/Hierarchical-Localization/
COPY --from=hloc hloc/ /app/Hierarchical-Localization/hloc/
COPY --from=hloc third_party/SuperGluePretrainedNetwork/LICENSE \
    /app/Hierarchical-Localization/third_party/SuperGluePretrainedNetwork/
COPY --from=hloc third_party/SuperGluePretrainedNetwork/models/__init__.py \
    third_party/SuperGluePretrainedNetwork/models/superpoint.py \
    /app/Hierarchical-Localization/third_party/SuperGluePretrainedNetwork/models/
COPY --from=hloc third_party/SuperGluePretrainedNetwork/models/weights/superpoint_v1.pth \
    /app/Hierarchical-Localization/third_party/SuperGluePretrainedNetwork/models/weights/
# HLOC's requirements name LightGlue by git URL with no commit. Hold it at the one this image was first built and
# tested with, so a rebuild cannot pick up a newer one.
RUN sed -i 's#^lightglue @ git+https://github.com/cvg/LightGlue$#lightglue @ git+https://github.com/cvg/LightGlue@5a650c444718caffc2669dc0094cde908f42dd73#' \
      /app/Hierarchical-Localization/requirements.txt && \
    grep -qx 'lightglue @ git+https://github.com/cvg/LightGlue@5a650c444718caffc2669dc0094cde908f42dd73' \
      /app/Hierarchical-Localization/requirements.txt
RUN --mount=type=cache,target=/root/.cache/pip python3 -m pip install packaging && \
    python3 -m pip install -c /opt/pins.txt --no-build-isolation -e /app/Hierarchical-Localization

# FastAPI (as upstream)
RUN --mount=type=cache,target=/root/.cache/pip python3 -m pip install -c /opt/pins.txt \
    "fastapi[standard]" pydantic-settings

# The pins hold, and the resolved environment is recorded
RUN python3 -c "import torch, torchvision, torchaudio, pycolmap; \
v = {'torch': torch.__version__.split('+')[0], 'torchvision': torchvision.__version__.split('+')[0], \
'torchaudio': torchaudio.__version__.split('+')[0], 'pycolmap': pycolmap.__version__}; \
assert v == {'torch': '2.4.1', 'torchvision': '0.19.1', 'torchaudio': '2.4.1', 'pycolmap': '3.13.0'}, v; print(v)" && \
    python3 -m pip freeze > /app/pip-freeze.txt

# Weights, from the addresses HLOC's NetVLAD and LightGlue's own code fetch them from: VGG16-NetVLAD-Pitts30K
# (Pitts30K_struct.mat) and superpoint_lightglue (LightGlue's release v0.1_arxiv). SuperPoint's came with HLOC.
# Each must match the sha256 pinned here, measured from a download on 2026-12-21, or the build stops: the addresses
# are not versioned, so a file changed there would otherwise go into the image unnoticed. They are saved under the
# names that code looks for in torch.hub's folder ($TORCH_HOME/hub), so it finds them and downloads nothing itself.
ENV TORCH_HOME=/app/weights/torch
ARG NETVLAD_SHA256=a67d9d897d3b7942f206478e3a22a4c4c9653172ae2447041d35f6cb278fdc67
ARG LIGHTGLUE_SHA256=6ff7040d0a497fc6639337946d7538dae07428c18f77a067a0b5a960e7cc551a
RUN set -eu; \
    netvlad="${TORCH_HOME}/hub/netvlad/VGG16-NetVLAD-Pitts30K.mat"; \
    lightglue="${TORCH_HOME}/hub/checkpoints/superpoint_lightglue_v0-1_arxiv.pth"; \
    mkdir -p "$(dirname "$netvlad")" "$(dirname "$lightglue")"; \
    curl -fsSL -o "$netvlad" https://cvg-data.inf.ethz.ch/hloc/netvlad/Pitts30K_struct.mat; \
    curl -fsSL -o "$lightglue" https://github.com/cvg/LightGlue/releases/download/v0.1_arxiv/superpoint_lightglue.pth; \
    printf '%s  %s\n' "${NETVLAD_SHA256}" "$netvlad" "${LIGHTGLUE_SHA256}" "$lightglue" | sha256sum -c -
RUN python3 -c "from hloc.extractors.netvlad import NetVLAD; NetVLAD({})" && \
    python3 -c "from hloc.matchers.lightglue import LightGlue; LightGlue({'features': 'superpoint'})" && \
    cd /app && find weights Hierarchical-Localization/third_party -type f \( -name '*.pth' -o -name '*.mat' \) \
      -exec sha256sum {} + | sort -k2 > /app/weights/SHA256SUMS && cat /app/weights/SHA256SUMS

FROM deps AS upstream

# OpenVPS at the pin, patched (work/openvps, from prepare.mjs): only these two folders. Never
# mapbuilder/Backend, mapbuilder/Frontend, mapaligner or FusionAuth.
COPY --from=openvps LICENSE /app/openvps/LICENSE
COPY --from=openvps maplocalizer/ /app/openvps/maplocalizer/
COPY --from=openvps mapbuilder/scripts_mapping/ /app/openvps/mapbuilder/scripts_mapping/

# MapLocalizer reads server/.env from its working directory, /app/openvps/maplocalizer. Later
# lines win over upstream's. debug=False keeps query images off the disk; three resident maps is
# ADR 0018's candidate limit (adopted, not measured).
ENV MAPS_DIR=/app/vps-worker/work/maps
RUN cd /app/openvps/maplocalizer && printf '%s\n' \
      "appName=OpenVPS-MapLocalizer" \
      "uploadsDir=${MAPS_DIR}" \
      "debug=False" \
      "maxLoadedMaps=3" \
      "workerId=vps-worker" >> server/.env && \
    mkdir -p "${MAPS_DIR}"

FROM upstream AS worker

# This subsystem, last, so a change to it rebuilds only these layers
WORKDIR /app/vps-worker
COPY package.json pin.json ./
# The torch and pycolmap installed above are the versions pin.json names, where the pin is written
RUN python3 -c "import json, torch, pycolmap; from packaging.version import Version; \
p = json.load(open('pin.json'))['python']; \
assert Version(torch.__version__.split('+')[0]) == Version(p['torch']), (torch.__version__, p); \
assert Version(pycolmap.__version__) == Version(p['pycolmap']), (pycolmap.__version__, p)"
COPY patches/ ./patches/
COPY py/ ./py/
COPY server/ ./server/

# LISTEN_HOST is the container's own interface: the container publishes no port, and only the
# private network it joins reaches it. MapLocalizer stays on the loopback inside the container.
ENV OPENVPS_DIR=/app/openvps \
    HLOC_DIR=/app/Hierarchical-Localization \
    LISTEN_HOST=0.0.0.0 \
    PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True

CMD ["node", "server/service.mjs"]
