# Companion Scan — single-container image for CI-Hub marketplace installs.
#
# Stage 1 builds the Vite static bundle (scanner + editor UI); stage 2 is the
# API server on Node, which also serves that bundle via the STATIC_DIR
# fall-through in server/main.ts — one container, UI + API, on HTTP 8000 and on
# HTTPS 8443 for phones, whose browsers give a page the camera only over HTTPS.

# Stage 1 — build the static viewer bundle (vite)
FROM node:26.15.1-alpine AS web
WORKDIR /web
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund --ignore-scripts
COPY tsconfig.json vite.config.ts ./
# Root .ts is now only vite.config.ts/playwright.config.ts (thing_tags moved to
# src/shared/, which COPY src/ already covers). Kept as a glob rather than
# deleted: it costs nothing and it is what stops the next browser-imported root
# module from silently failing the bundle, which is how this line was earned.
COPY *.ts ./
# Every root HTML file. Also a glob: vite.config.ts's `input` map grew
# ar-hittest-sphere.html (#115) and ar-ground-anchor.html (wave 09) after this
# line was written, and Vite fails the build with UNRESOLVED_ENTRY when an
# entry it names is missing from the context. Same failure mode the server
# module copy below avoids, one stage earlier.
COPY *.html ./
COPY src/ ./src/
COPY public/ ./public/
COPY scripts/copy-draco.mjs ./scripts/copy-draco.mjs
COPY scripts/copy-ort-wasm.mjs ./scripts/copy-ort-wasm.mjs
# vite.config.ts imports the HTTPS certificate check it shares with the device preflight; without it the config does
# not load. tests/unit/node/wp-docker-server-imports.test.ts holds this stage to vite.config.ts's imports.
COPY scripts/lib/check-runtime-assets.mjs ./scripts/lib/check-runtime-assets.mjs
COPY scripts/lib/tailscale-cert.mjs ./scripts/lib/tailscale-cert.mjs
# And the start-up warning for an open page port, which Vite shares with the API server. It imports only node:net.
COPY server/listen_host.ts ./server/listen_host.ts
# Companion Scan's licence, which the build writes to /LICENSE.txt for Legal notices (scripts/lib/app-licence.mjs).
COPY LICENSE ./LICENSE
COPY scripts/lib/app-licence.mjs ./scripts/lib/app-licence.mjs
RUN node scripts/copy-draco.mjs && node scripts/copy-ort-wasm.mjs && npx vite build

# Stage 2 — the API server, on Node 26 (the version .node-version names; see ADR 0016)
# Debian, not Alpine: onnxruntime-node ships glibc builds only.
FROM node:26.15.1-trixie-slim
WORKDIR /app

# ffmpeg powers the /ingest-video and /ingest-photos routes (server/main.ts
# spawns `node scripts/ingest-*.mjs`, which shell out to ffmpeg/ffprobe).
# openssl makes the self-signed certificate of the HTTPS port (server/https_listen.ts).
# The private photo-review worker uses CPU OpenCV and NumPy.
# tini is the container's first process, so the server is not (ENTRYPOINT below).
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg openssl tini python3-opencv python3-numpy \
  && rm -rf /var/lib/apt/lists/*

# The server's packages, from the lockfile, before the source: a source change
# then reuses this layer. --omit=dev leaves out the build and test tools.
# --ignore-scripts skips the root package's postinstall (it copies browser
# assets that the bundle from stage 1 already holds) and its git-hook setup
# (there is no checkout here); onnxruntime-node's CPU libraries ship in its
# package, and its install script only fetches the CUDA ones, which this image
# does not use.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# Server modules. `COPY server/ ./server/` grabs the whole directory rather than
# a hand-maintained file list — the previous approach (an explicit COPY list,
# then a *.ts glob at the repo root) twice fell behind as server/main.ts grew
# new static imports the list didn't name, so the image failed to load
# server/main.ts without anyone noticing (publishing is workflow_dispatch-only).
# A directory copy can't have that failure mode: it structurally cannot omit a
# file that exists under server/. `*.ts` at the root now only matches
# vite.config.ts and playwright.config.ts (everything server-side now lives
# under server/), so it's kept as a harmless glob rather than deleted, for the
# same reason: it's what stops the next root-level module from silently missing
# the build instead of failing it.
COPY *.ts ./
COPY server/ ./server/
COPY src/world/ ./src/world/
COPY src/shared/ ./src/shared/
# The scoped surface-fit tools use the same geometry filters as the web editor.
COPY src/viewer/fit-source.ts src/viewer/measure-area.ts src/viewer/scene-nodes.ts ./src/viewer/
COPY src/viewer/twin/types.ts ./src/viewer/twin/types.ts
# server/nanodet.ts loads the same offline preview detector as the Quest client.
COPY meta/app/src/main/assets/nanodet.onnx ./meta/app/src/main/assets/nanodet.onnx
COPY meta/app/src/main/assets/NANODET-LICENSE.txt ./meta/app/src/main/assets/NANODET-LICENSE.txt
# server/inference.ts imports ../src/inference/lfm-driver.ts; omitting this broke
# the image's module load (Module not found) in the 2026-09-06 publish run.
COPY src/inference/ ./src/inference/
# server/main.ts imports ../src/geo/tile-source.ts (the map tile setting, which the browser reads
# too). One file, not src/geo/: the rest of that folder is browser code the image has no use for.
# tests/unit/node/wp-docker-server-imports.test.ts fails when a file the server imports from
# src/ is not copied by a line here, so this list cannot fall behind unseen again.
COPY src/geo/tile-source.ts ./src/geo/tile-source.ts
# server/agent_mcp/place_facts.ts imports ../../src/ar/scene-geometry.ts, for the AR scene's own polygon test on floor
# outlines. One file, not src/ar/: the rest of that folder runs in the browser.
COPY src/ar/scene-geometry.ts ./src/ar/scene-geometry.ts
COPY src/agents/mcp-call.ts ./src/agents/mcp-call.ts

# Runtime worker scripts. The Python workers (lingbot-map, splat-detect) and
# the Brush trainer need GPU-capable hosts — install them on the host and point
# LINGBOT_MAP_PYTHON / SPLAT_DETECT_PYTHON / BRUSH_BIN at them; the jobs
# degrade gracefully (skippedReason) when the binaries are absent.
# NOTE: these are spawned by server/main.ts at runtime, so their own imports must be
# here too — ingest-{video,photos}.mjs both `import './ingest-quality.mjs'`.
# A miss here is invisible at build time and only shows up as a 500 from the
# ingest routes in a real install. server/splat/splat_frame_selection.ts imports
# ingest-quality.mjs as well, so without it the server does not start.
COPY scripts/lingbot_map_worker.py ./scripts/lingbot_map_worker.py
# Code only. The optional local worker runtime and weights are supplied separately.
COPY scripts/mapanything_worker.py scripts/mapanything_geometry.py scripts/webxr_stereo.py ./scripts/
# Both Python workers import this sibling for device selection (NVIDIA/AMD/
# Apple/CPU). Omitting it does not fail the build — the workers degrade to
# 'skipped' with a copy hint at run time, which reads like a missing GPU tool
# rather than a missing file. Keep it beside the workers.
COPY scripts/_torch_device.py ./scripts/_torch_device.py
# Optional local converter. The default image adds no Bun runtime or Pascal packages.
COPY scripts/pascal/package.json scripts/pascal/package-lock.json scripts/pascal/convert.mjs ./scripts/pascal/
COPY scripts/requirements-yolo-onnx.txt scripts/yolo_masks.py scripts/scan_tag_models.py scripts/mask_geometry.py scripts/room_crosscheck.py scripts/room_furniture.py scripts/room_art.py scripts/indoor_sampling.py scripts/fuse_masks.py scripts/floor_plan_ifc.py scripts/requirements-scan-tags.txt ./scripts/
COPY scripts/requirements-mask-engines.txt ./scripts/
COPY scripts/setup-libreyolo26.mjs scripts/libreyolo26_export.py scripts/requirements-libreyolo26.txt ./scripts/
COPY scripts/grounded_sam2_worker.py scripts/grounding_dino_server.py scripts/mask_recovery.py ./scripts/
COPY scripts/inat_species.py scripts/inat-field-v1.json ./scripts/
COPY scripts/megadetector.py scripts/object_mesh.py scripts/generate_object_mesh.py ./scripts/
COPY scripts/open3d_geometry.py scripts/open3d_detail.py scripts/open3d_budget.py scripts/open3d_floor.py scripts/open3d_ceiling.py scripts/open3d_completion.py scripts/open3d_sweep.py scripts/open3d_parallax.py scripts/open3d_occlusion.py scripts/open3d_clearance.py scripts/open3d_return_edges.py scripts/open3d_silhouette.py scripts/open3d_rescan.py scripts/requirements-open3d.txt ./scripts/
COPY scripts/vps_rgbd.py scripts/requirements-vps-cpu.txt ./scripts/
COPY scripts/setup-grounded-sam2.mjs scripts/requirements-grounded-sam2.txt ./scripts/
# The repo's Python workers import this sibling to stop when the server is gone. Without it they still run, and say
# on stderr that they will not stop if the server is killed.
COPY scripts/_exit_with_parent.py ./scripts/_exit_with_parent.py
# The floor-plan job runs this on LINGBOT_MAP_PYTHON over the cloud LingBot-Map wrote. It needs only numpy, and of
# its siblings only _exit_with_parent.py.
COPY scripts/floor_plan_worker.py ./scripts/floor_plan_worker.py
COPY scripts/ingest-video.mjs ./scripts/ingest-video.mjs
# Portable room job. Geometry works with Node alone. Training is an optional local PyTorch worker.
COPY scripts/reconstruct-room.mjs ./scripts/reconstruct-room.mjs
COPY scripts/room-field.py ./scripts/room-field.py
COPY scripts/wildtrack3d.py ./scripts/wildtrack3d.py
COPY scripts/room-export.py ./scripts/room-export.py
COPY scripts/photo_review/review.py scripts/photo_review/recover.py scripts/photo_review/compare.py ./scripts/photo_review/
COPY scripts/scan-blender.py scripts/scan-blender.mjs ./scripts/
COPY scripts/simulator-nerf/field.py ./scripts/simulator-nerf/field.py
COPY scripts/lib/simulator-surface.mjs ./scripts/lib/simulator-surface.mjs
COPY scripts/lib/simulator-gltf.mjs ./scripts/lib/simulator-gltf.mjs
COPY scripts/lib/mesh-inpaint.mjs ./scripts/lib/mesh-inpaint.mjs
COPY scripts/lib/embedded-field.mjs ./scripts/lib/embedded-field.mjs
COPY scripts/lib/room-geometry.mjs ./scripts/lib/room-geometry.mjs
COPY scripts/lib/room-photo-atlas.mjs ./scripts/lib/room-photo-atlas.mjs
COPY scripts/lib/room-return.mjs ./scripts/lib/room-return.mjs
COPY scripts/lib/room-patches.mjs ./scripts/lib/room-patches.mjs
COPY scripts/lib/room-solved.mjs ./scripts/lib/room-solved.mjs
COPY src/explore/embedded.ts ./src/explore/embedded.ts
COPY scripts/ingest-photos.mjs ./scripts/ingest-photos.mjs
COPY scripts/ingest-quality.mjs ./scripts/ingest-quality.mjs

# Static viewer bundle from stage 1
COPY --from=web /web/dist ./dist

# Model files must be mounted at runtime — DO NOT bake 1.5 GB into the image:
#   docker run -v /path/to/models:/app/public/models ...
#
# Persist scans (uploads + optimized artifacts + keyframe sessions), worlds and the walk summaries (SUMMARIES_DIR). The
# Places registry is in the worlds folder (worlds/places/projects.json, server/places_file.ts):
#   docker run -v scans:/app/scans -v worlds:/app/worlds -v summaries:/app/summaries ...

# Every interface of the container, so the published port reaches the server. Outside a container it listens on
# 127.0.0.1 unless LISTEN_HOST says otherwise (server/listen_host.ts). With sign-in off it prints a warning at start
# and serves anyway: publish the port on 127.0.0.1 or a private network (docker run -p 127.0.0.1:8000:8000), or turn
# sign-in on (docs/operations/DEPLOY.md).
ENV LISTEN_HOST=0.0.0.0
EXPOSE 8000

# HTTPS for phones on the same network (server/https_listen.ts): docker run -p 8443:8443, then open
# https://<this machine's address>:8443/. The certificate is self-signed unless TLS_CERT_FILE and TLS_KEY_FILE name one
# of yours; keep it across restarts with -v cscan-tls:/app/.runtime/tls, and put the machine's address in TLS_HOSTS.
ENV HTTPS_PORT=8443
EXPOSE 8443

# The server runs as the image's node user (uid 1000), not root. The entrypoint starts as root only to give node the
# data folders, which images before this one left to root on every install that keeps them in bind mounts. Then it
# drops to node with setpriv. Where it cannot give them (a mount that refuses chown), the server runs as root as before
# and the log says why. No USER line: the entrypoint needs root for that first step. scripts/docker-entrypoint.sh says
# more.
#
# tini runs first, as PID 1. It hands a stop on to the server, which stops its tools and then ends itself by the
# signal it was sent (server/subprocess.ts, stopProcessGroupsOnExit). PID 1 ignores a signal it has no listener for,
# so as PID 1 the server lived on after a docker stop or docker restart. It recorded the stopped tool's exit as the
# job's failure and was killed 10 s later, so the job it was running was never run again (recoverStuckWorldJobs,
# server/world/world_job_pump.ts). -s keeps tini reaping when it is not PID 1 itself, as under docker run --init.
COPY scripts/docker-entrypoint.sh ./scripts/docker-entrypoint.sh
ENTRYPOINT ["/usr/bin/tini", "-s", "--", "/bin/sh", "/app/scripts/docker-entrypoint.sh"]

# Node runs the TypeScript as it is, stripping its types: there is no build step.
CMD ["node", "server/main.ts"]
