# Companion Scan — System Architecture & Trace Documentation

> **Product model note:** the user-facing hierarchy is **Place → Area → Scan
> session/segment → Scan → Layer → Thing/Observation**. `WorldProject` is the
> compatible internal ENU scene record for a Place, not a competing product
> concept. The full contract and migration rules live in
> [product/PLACE_SCAN_DESIGN.md](product/PLACE_SCAN_DESIGN.md).

Companion Scan is a mobile-first, privacy-respecting Augmented Reality (AR) application designed to capture, reconstruct, and index physical rooms into a structured **4D map**. It leverages SLAM tracking, frame capture, vision-language models (VLMs), spatial coordinate resolution, an anchored multi-scan world model, asynchronous reconstruction jobs, and persistent client-server storage.

> **Companion documents.** This file is the technical system-design authority: diagrams, data model, the complete API surface, deployment topology, and known shortcomings. The everyday-user experience — first-time-user onboarding (FTUE), the happy-path capture story, and the mental model separating manual capture vs. auto-capture vs. keyframe streaming vs. live WebRTC — lives in **[`product/UX_FLOW.md`](product/UX_FLOW.md)**. Read the two together: section 2's sequence diagram below is the *technical trace* (what the code does, frame by frame), while `product/UX_FLOW.md` is the *experience design* (what the person holding the phone sees and decides). Timelines and shipped-vs-planned status live only in [`roadmap.md`](roadmap.md).

---

## 1. High-Level System Architecture

The following block diagram represents the modular structure of the Companion Scan system, showing the boundary between client-side components running in the mobile browser and server-side components running on the local host.

Inference is **engine-agnostic**: the server exposes one `/infer` contract and `INFERENCE_MODE` selects the backend. The default is `ollama` (running whatever `OLLAMA_MODEL` is set to — `qwen3-vl:4b` out of the box; see `npm run setup:models`); `onnx` runs the bundled `LiquidAI/LFM2.5-VL-1.6B-ONNX` via `onnxruntime-node`; `mock` is a deterministic colour-blob CV engine for CI and tests; `grounding-dino` sends the frame to the detection service (`scripts/grounding_dino_server.py`, `POST /detect`) at `GDINO_URL`. There is no `llama.cpp` in the system.

```mermaid
graph TB
    subgraph mobile ["Mobile Client — HTTPS Browser"]
        ARProvider[AR Provider Abstraction]
        EW[8th Wall Provider]
        XR[WebXR Fallback]
        Scanner[SLAM Point Scanner]
        Capture[Capture Module]
        Router[Inference Router]
        Resolver[Spatial Resolver]
        Store[Detection Store]
        Overlay[AR HUD Overlay]
        Panel[UI Side Panel]
        History[History Drawer]
        Exporter[GLTF Exporter]

        ARProvider --> EW
        ARProvider --> XR
        EW --> Scanner
        Scanner --> PointCloud[(PointCloud Voxel Grid)]
        Capture --> Router
        Router --> Resolver
        Resolver --> Store
        Store --> IndexedDB[(IndexedDB Store)]
        Store --> Overlay
        Store --> Panel
        Store --> History
        Exporter --> ClientGLB[Download GLB]
    end

    subgraph host ["Host Server — Node + Ollama"]
        Vite[Vite Dev Server/Proxy :5173]
        Api[Hono HTTP Backend on Node :8000]
        Infer[Inference Engine ollama / onnx / mock]
        JobQ[World Job Queue]
        Storage[(Scans, Sessions & Worlds folders)]
        ProjectsDB[(projects.json)]

        Vite --> Api
        Api --> Infer
        Api --> JobQ
        Api --> Storage
        Api --> ProjectsDB
    end

    %% Network Connections
    Capture -- "POST /infer (proxied)" --> Vite
    Exporter -- "POST /upload-scan (proxied)" --> Vite
    Panel -- "POST /process-scan (proxied)" --> Vite
    History -- "POST /upload-summary (proxied)" --> Vite
```

### The 4D Map Data Model (framing)

Everything the system captures composes into a single anchored **world**. The addressable hierarchy is:

```
Project ─▶ Floor ─▶ Room ─▶ Session ─▶ { Detections + PointCloud + Splat + … } over Time
```

- **Project / Floor / Room** — the human-scale organization of a place you own (see the ER diagram in section 3).
- **Session** — one capture pass (`ScanManifest`): a time-stamped, geo-anchored bundle of typed layers.
- **Detections + PointCloud + Splat** — the *structured* payload. Rather than one flat mesh, geometry, semantics, and provenance are separated into addressable **layers** (points, mesh, floor, detections, labels, cameraPath, cameraFrustums, rgbFrames, depth, splat, semanticMasks).
- **Time (the 4th dimension)** — is not a mesh property; it lives in the per-frame observation stream (each `FrameObservation` carries a `timestamp`, `pose`, `intrinsics`, and `frustum`), in `ScanManifest.capturedAt`, and in the append-only `EditPatch[]` edit log (each patch stamped `createdAt`). This is what lets a world hold **multiple scans of the same place captured at different moments** and replay the camera's trajectory. The map is 4D because it is a *time-series of posed observations composed into one anchored frame*, not a static snapshot.

The multi-scan world model and its ENU frame are detailed in section 4; the reconstruction/detection jobs that populate the layers are detailed in section 4 as well.

---

## 2. Detailed User Flow

The following sequence diagram traces the user flow from initializing the AR scanner to uploading a finished room scan and summary to the server. This is the technical trace; for the experience-design narrative of the same journey (onboarding, the "am I done?" question, the four capture modes), see [`product/UX_FLOW.md`](product/UX_FLOW.md).

```mermaid
sequenceDiagram
    autonumber
    actor User as User (Mobile Phone)
    participant UI as Client UI & Overlay
    participant AR as AR Provider (SLAM)
    participant Inf as Inference Router
    participant Res as Spatial Resolver
    participant Store as Detection Store
    participant Server as API Server (via Vite Proxy)

    User->>UI: Loads Webapp over HTTPS
    UI->>UI: Read localStorage 'infer-mode' (server default, WebGPU opt-in)
    User->>UI: Taps "Start AR" (Camera + Motion Permissions)
    UI->>AR: Start SLAM Session
    loop Frame Rate (30-60 FPS)
        AR->>UI: Update pose, camera intrinsics, and world points
        UI->>UI: Accumulate points in voxel PointCloud
        UI->>UI: Update AR HUD overlays & pins
    end
    User->>UI: Taps "Capture" Button
    UI->>AR: Lock camera pose & capture frame
    UI->>UI: Create JPEG blob & thumbnail
    UI->>Inf: router.infer(blob)
    alt WebGPU mode (opt-in via localStorage 'infer-mode')
        Inf->>Inf: Run on-device ONNX in Web Worker
    else Server mode (Default)
        Inf->>Server: POST /infer (image/jpeg)
        Server->>Server: Inference engine (INFERENCE_MODE): ollama / onnx / mock / grounding-dino
        Server-->>Inf: RawDetection[] (JSON bboxes & labels)
    end
    Inf-->>UI: RawDetection[]
    UI->>Res: resolveDetections(RawDetections, pose, PointCloud)
    Res->>Res: Compute NDC coordinate centroids
    Res->>Res: Raycast PointCloud & ignore hits closer than 0.3m
    Res-->>UI: WorldDetection[] (Resolved 3D positions)
    UI->>Store: upsert(WorldDetections)
    Store->>Store: Dedup labels within 0.3m radius
    Store->>Store: Persist session to IndexedDB
    Store-->>UI: Emit change event (Update UI state)
    UI->>UI: Render 3D Pins & update Side Panel cards
    User->>UI: Click "Export Scan / Summary"
    UI->>UI: Construct Three.js GLB buffer
    par Trigger download
        UI->>User: Download GLB / Markdown Summary files
    and Upload to server
        UI->>Server: POST /upload-scan (GLB + metadata JSON)
        UI->>Server: POST /upload-summary (Markdown file)
        Server-->>UI: 200 OK (Filename persisted)
    end
    User->>UI: Taps "Object Count" / "Floor Plan"
    UI->>Server: POST /process-scan (sessionId & action)
    Server->>Server: Read metadata.json for sessionId
    Server-->>UI: JSON processing response
    UI->>User: Display processing result modal
```

### Flow Phase Details
The end-to-end flow is divided into five stages:

| Stage | Process | Execution | Details |
|---|---|---|---|
| **1. Init** | AR & AI Setup | Client-Side | Reads the `infer-mode` localStorage key to choose server-side vs. on-device WebGPU (server is the default; WebGPU is opt-in, not auto-detected). Requests camera and motion permissions on the Start AR tap. |
| **2. Scan** | Continuous SLAM | Client-Side | Processes feature points, filters out degenerate points, projects 3D pins onto the camera frustum. |
| **3. Capture** | Object Detection | Hybrid | Grabs frame buffer, encodes JPEG, passes to Local Web Worker (WebGPU/ONNX) or POSTs to `/infer` (server engine selected by `INFERENCE_MODE`: ollama / onnx / mock). |
| **4. Resolve** | Spatial Mapping | Client-Side | Resolves pixel-space bounding boxes to 3D coords by casting ray from NDC through camera, filtering distance, and deduping. |
| **5. Save / Export** | Persistence & Sync | Client-Server | Writes to IndexedDB. Generates `.glb` & `.md`. POSTs files to the server via Vite proxy, saving files to `scans/` and `summaries/`. |

---

## 3. Data Model

The data model connects ephemeral tracking variables, client-side session records, and server-side metadata-rich scans.

```mermaid
erDiagram
    Project ||--o{ Floor : contains
    Floor ||--o{ Room : contains
    Room ||--o{ ScanSession : maps_to
    ScanSession ||--o{ StoredDetection : contains
    ScanSession ||--|| PointCloud : records
    ScanSession ||--o{ PoseHistory : logs

    Project {
        string projectId PK
        string name
        string address
        string notes
        timestamp createdAt
        timestamp updatedAt
    }

    Floor {
        string floorId PK
        string name
        int level
    }

    Room {
        string roomId PK
        string name
    }

    ScanSession {
        string sessionId PK
        timestamp startedAt
        int captureCount
        float floorY
    }

    StoredDetection {
        string objectId PK
        string label
        float confidence
        string description
        string thumbnailDataUrl
        timestamp captureTimestamp
        json worldPos
        json worldRot
        json bbox
        json dimensions
        boolean reviewedByUser
        boolean ignored
    }

    PointCloud {
        int pointCount
        float32array positions
        float32array colors
    }

    PoseHistory {
        timestamp timestamp
        json position
        json rotation
    }
```

### Data Fields Specification

#### StoredDetection
```typescript
interface StoredDetection {
  label: string;              // Class name returned by VLM
  confidence: number;         // Float [0.0, 1.0]
  description: string;        // Visual features/description from VLM
  bbox: [number, number, number, number]; // [x1, y1, x2, y2] normalized bounds
  worldPos: { x: number; y: number; z: number }; // 3D coordinates relative to SLAM origin
  worldRot: { x: number; y: number; z: number; w: number }; // Quaternion camera rotation
  captureTimestamp: number;   // Epoch timestamp of frame capture
  thumbnailDataUrl?: string;  // Base64 thumbnail data url
  captureIndex?: number;      // Sequence ID of capture
}
```

#### IndexedDB Session Store
The client-side persistence uses IndexedDB (via a custom wrapper) named `ci-xr-scan`.
- **Store name**: `sessions`
- **Key path**: `sessionId` (String formatted as `session-<timestamp>`)
- **Payload**: `{ sessionId: string, startedAt: number, detections: [string, StoredDetection][] }` (Map entries serialized as an array of tuples).

#### GLB Scene Node Hierarchy (`room-scan`)
When exporting, the Three.js scene graph is converted to a binary GLTF buffer. The nodes include custom metadata written to `node.userData`, which translates to the GLTF `extras` schema:
- **Scene Root**: `generator`, `pointCount`, `detectionCount`, `boundingBox`, `floorY`, and optional coordinates (`geoLat`, `geoLng`, `geoBearing`, `geoAddress`).
- **Floor Group**: Named `Floor_<ID>`, carries `{ type: "floor", floorName }`.
- **Room Group**: Named `Room_<ID>`, carries `{ type: "room", roomName, floorName, scanName }`.
- **Point Cloud Node**: Named `point-cloud`, contains raw positions and RGB height-color gradients.
- **Camera Path Node**: Named `camera-path`, contains the full camera trajectory positions.
- **Floor Plane Node**: Named `floor-plane`, carries `{ objectType: "estimated_floor", tag: "floor", widthM, depthM }`.
- **Detections Group**: Named `detections`, contains bounding meshes named `<label>_NNN`.
  - **Detections Mesh**: Contains box dimensions (`dimensions`), `objectId`, `label`, `class` (e.g. `furniture`), `description`, and `sourceScanIds`.

---

## 4. Client-Server Model

Communication is routed through Vite's dev server proxy to prevent Mixed-Content warnings in browser runtimes.

```mermaid
graph LR
    subgraph client ["Browser Client"]
        UI[AR UI/JS App]
    end

    subgraph vite ["Vite Dev Server"]
        Vite[Vite Proxy :5173]
    end

    subgraph api ["API Server (Node)"]
        Api[Hono App :8000]
        Storage[(Local Filesystem scans/ sessions/ worlds/ summaries/)]
        DB[(projects.json)]
        JobQ[World Job Queue]
    end

    subgraph engine ["Inference Engine — INFERENCE_MODE"]
        Infer[ollama qwen3-vl:4b / onnx LFM2.5-VL / mock CV / grounding-dino service]
    end

    UI -- HTTPS POST/GET --> Vite
    Vite -- HTTP Proxy rewrite --> Api
    Api -- Local IPC --> Storage
    Api -- File I/O --> DB
    Api -- dispatch --> JobQ
    Api -- HTTP / in-process API --> Infer
```

### Inference Engine (engine-agnostic)

The server exposes one `/infer` contract; `INFERENCE_MODE` picks the backend at startup:

| Mode | Backend | Model | Purpose |
|---|---|---|---|
| `ollama` (**default**) | Local Ollama daemon over HTTP | `OLLAMA_MODEL`, defaults to **`qwen3-vl:4b`** (install candidates with `npm run setup:models`, pick with `npm run bench:models`) | Production inference on the host GPU. |
| `onnx` | `onnxruntime-node`, in-process | Bundled **`LiquidAI/LFM2.5-VL-1.6B-ONNX`** (~1.5 GB via `download_models.py`) | Self-contained inference with no external daemon. |
| `mock` | Deterministic colour-blob CV | none | CI, unit tests, and offline development. |
| `grounding-dino` | The detection service over HTTPS (`POST /detect` at `GDINO_URL`, bearer `GDINO_TOKEN` if set; `server/grounding_dino.ts`) | Whatever the service runs, `IDEA-Research/grounding-dino-base` by default | Open-vocabulary boxes for the scanner's own labels (`CORE_LABELS`) on a GPU box, about 0.25 s a frame (docs/operations/GPU_BACKENDS.md). |

On the client, WebGPU (on-device ONNX in a Web Worker) versus server inference is **opt-in via the localStorage key `infer-mode`** (`src/inference/router.ts`); server-side is the default. It is not auto-selected by pinging `/health` or probing `navigator.gpu`.

### API Routes & Interface Specification

Routes are registered at the top level of `server/main.ts`. (Server-side modules live under **`server/`** — `main.ts`, `inference.ts`, `jobs.ts` (legacy type shapes only), and grouped subdirectories `server/world/` (`world_job_pump.ts` and friends), `server/lingbot-map/`, `server/splat/`, and `server/migrations/`; `pipeline.ts` sits directly under `server/`. `server/repo-root.ts` exports `REPO_ROOT` for resolving paths outside `server/` — `scripts/`, `public/models/` — since a caller-relative `../` breaks the moment a file's nesting changes.)

| Endpoint | Method | Payload | Success Response | Notes |
|---|---|---|---|---|
| `/health` | GET | None | `{"status":"ok","model":"..."}` | Liveness, inference engine and [capture protocol](#native-capture-receipts). |
| `/infer` | POST | Multipart Form `{ image: File }` | `RawDetection[]` | Routes to the engine selected by `INFERENCE_MODE`. |
| `/process-scan` | POST | JSON `{ filename, action, sessionId }` | `{"action":"...","result":"..."}` | **Synchronous** scan-analysis actions: `object-count`, `scene-description`, `floor-plan`. Distinct from the async world job queue. |
| `/upload-scan` | POST | Multipart `{ file: File(.glb), metadata?: JSON }`; optional `Idempotency-Key` header | `{"filename":"...","size":N,"job":"..."}` | Saves `.glb` to `./scans/` and persists a `.json` metadata sidecar. A client that may send an upload again names it with `Idempotency-Key` (at most `UPLOAD_KEY_MAX_CHARS`, 200 printable characters; companion-unity sends `<session id>:<SHA-256 of the GLB>`). A repeat with the same key, file and metadata within 15 minutes of the first reply (`UPLOAD_REPLAY_WINDOW_MS`) gets that reply with `Idempotent-Replayed: true`, and nothing is stored or queued again; one that comes while the first is still being stored waits for it. The keys are kept in memory, at most 256 (`server/scan_upload_replay.ts`), so a restart forgets them (`tests/unit/server/scan_upload_replay.test.ts`, `tests/unit/server/scan_contract.test.ts`). |
| `/scans` | GET | None | `[{ filename, size, uploadedAt }]` | Lists uploaded files, newest first. |
| `/scans/:filename` | GET | Filename param | Binary stream (`model/gltf-binary`) | Serves the GLB as an attachment with `private, no-store`: the route is behind the session guard once sign-in is on, so no shared cache may keep it. |
| `/scans/:filename/manifest` | GET | Filename param | `ScanManifest` JSON | Optimization artifact index (optimized + LODs + stage log). 404 until the job runs. |
| `/scans/:filename/unsplat.zip` | GET | Original scan filename | `application/zip` | [Unsplat workspace](pipelines/unsplat.md) with the trained PLY and Blender preparation script. The [route test](../tests/unit/server/unsplat.test.ts) checks session access and the exported metadata. |
| `/scans/:filename/point-cloud.las` | GET | `?source=lingbot-map\|live` | LAS 1.2 (`application/vnd.las`) | The scan's stored point cloud, made on request (`server/point_cloud_las.ts`), estimated, not surveyed; a record in the file says whether its units are metres. Behind the session guard when it is on, `private, no-store` (`tests/unit/server/point_cloud_las_server.test.ts`). See [LAS download](pipelines/lingbot-map.md#las-download). |
| `/scans/:filename/capture-review` | GET | Filename param | `CaptureReview` JSON | Read-only review of one scan's recorded evidence (see [Capture review](#capture-review) below). Behind the session guard when it is on. `400` for a name that is not a scan's, `404` when no file, sidecar or capture session holds the scan. |
| `/scans/:filename/optimize` | POST | Filename param | `WorldJob` (202) | Manually (re-)enqueue the optimization job (dedupes against an in-flight one). |
| `/scans/:filename/splat-layer` | POST | `application/octet-stream`: a splat's PLY as SplatKit writes it; `?trained=scan-session\|own-session`, `&background=<rows>`, `&session=<id>`; `&check=1` with the header alone | `{ layer, replaced, bytes }`: 201, or 200 when it replaces the scan's splat layer (`check=1`: `{ ok, gaussians, bytes }`) | A splat made on a device (the Mac's "Solve on this Mac", the iPhone's solved splat) made into the scan's splat layer, `<base>.splat.glb`, with its record in `<base>.layers.json` (`server/layers/device_splat_route.ts`). Owner only: with sign-in on, the session of the Companion Account the scan records as its owner (any allowlisted account for a scan that records none; another account is a 403 `not-owner`); with it off, an owner token of the scan's own world, its Place's or `default` for a scan filed under none, and never of a world the request names. A 401 names what is missing: `code: 'needs-session'` with sign-in on, `'needs-owner-token'` with it off (`tests/unit/server/server_core_device_splat.test.ts`). One at a time (503 with `Retry-After` while another is made), so the upload is bounded while it holds that slot: 408 when nothing arrives for 2 minutes (`timeout`), when it averages under 128 KiB a second once those 2 minutes have passed (`too-slow`), or when it takes over an hour (`too-long`) (`tests/unit/server/device_splat.test.ts`). It is written in one turn with splat-finish's and splat-align's writes of the same layer file, so a move never writes back a layer replaced meanwhile. Refuses an SPZ, or a PLY that is ASCII, compressed or not all float (415), a PLY without SplatKit's frame comment (422), more than the desktop splat budget (413, by `Content-Length` before the body is read), a size that does not match its count (400) and a value that is not finite (422), and then writes nothing (`tests/unit/server/device_splat.test.ts`, `tests/unit/server/server_core_device_splat.test.ts`). |
| `/scan-locations` | GET | None | `[{ filename, lat, lng, bearing, bearingReference, source, world, placedBy, accuracyM, geopose, address, capturedAt, pointCount, detectionCount, scanName }]` | Where each stored scan is on Earth, for the phone's history map (G28, `server/world/scan_locations.ts`): its world row's placement when a world puts it on the map (`source: 'world'`, `world` the world's slug, `placedBy` what placed it, `geopose` its OGC GeoPose), else the phone's fix from its sidecar (`source: 'capture'`, `world`, `placedBy` and `geopose` null). `bearing` counts clockwise from the north `bearingReference` names: `'true'` for a world row's heading, and for a capture fix the sidecar's `geoBearingReference`, `'magnetic'` unless it says `'true'` (G31); null with no bearing. Behind the session guard when it is on. It reads the worlds and writes none. A scan whose deletion has been asked for is not listed, also while it waits for a job to stop (`tests/unit/server/keyframe_routes.test.ts`, `tests/unit/server/scan_locations.test.ts`). |
| `/upload-summary` | POST | Multipart `{ file: File(.md) }` | `{"filename":"..."}` | Saves a summary document to `./summaries/`. |
| `/sessions` | POST | None | `{"sessionId":"sess-..."}` (201) | Opens a keyframe capture session (`scans/sessions/<id>/`). |
| `/sessions` | GET | — | Session records | Inspect capture sessions. |
| `/sessions/:id` | GET | — | Session record plus `keyframeIndices` | One capture session. `keyframeIndices` are the indices of the frames it holds, ascending: a keyframe whose upload failed leaves a gap, so a viewer asks for these and not for 0 to `keyframeCount - 1` (`tests/unit/server/scan_contract.test.ts`). |
| `/sessions/:id/grounded-sam2.json` | GET | Session id | JSON with PNG masks | Latest successful [Grounded SAM 2 result](pipelines/grounded-sam2.md) under the [session guard](../tests/unit/server/grounded_sam2.test.ts). |
| `/sessions/:id/keyframes` | POST | Multipart `{ image: JPEG, meta: JSON, depth?, depthMeta? }` | `{"ok":true,"index":N}`, plus `depth` (the depth file's name) or `depthDropped` (why it was not kept) for a frame sent with depth | Streams pose+intrinsics-tagged keyframes — raw input for dense reconstruction. A repeated index (a retry) overwrites its frame and adds no second line to `keyframes.jsonl`. `413` when the session would pass `KEYFRAME_SESSION_MAX_BYTES` (default 2 GiB), judged from the frames and depth files on disk. A frame may bring a depth map: the phone's grid (`depthMeta`; opt-in build, `VITE_ENABLE_KEYFRAME_DEPTH`; format in `src/shared/keyframe-depth.ts`), kept as `kf-NNNNN.depth`, or a measured PNG (`meta.depth`; [pipelines/keyframe-depth.md](pipelines/keyframe-depth.md)), kept as `kf-NNNNN.sensor-depth.png`. One that is invalid or does not fit is dropped and the keyframe kept (`tests/unit/server/keyframe_depth.test.ts`, `tests/unit/server/keyframe_sensor_depth.test.ts`). |
| `/sessions/:id/finalize` | POST | JSON `{ glbFilename?, registerScan?, pointCount?, … }` | Session record | Links a session to its exported scan; enqueues optimization if needed. With `registerScan` and no export (a headset's walk) it registers the walk as a scan and queues its `colmap-poses` solve, or, under eight keyframes, records that solve as skipped and marks the scan `needs-rescan`. |
| `/sessions/:id/lingbot-map.manifest.json` | GET | — | Manifest JSON | LingBot-Map reconstruction sidecar. |
| `/sessions/:id/*.point-cloud.ply` | GET | — | Binary PLY | Reconstructed point-cloud sidecar. |
| `/sessions/:id/*.poses.json` | GET | — | Poses JSON | Per-frame camera poses sidecar. |
| `/ingest-video` | POST | Multipart `{ video: File, name?, fps? }` | `202 { sessionId, scanId, jobId, frameCount, durationSeconds, coveredSeconds, truncated }` | Video-upload → keyframe session (no `.glb` on disk); extracts frames via `scripts/ingest-video.mjs`, at most 300 of them, spread over the whole clip. The script is killed after `INGEST_VIDEO_TIMEOUT_MS` (default 30 min) and the request fails with that reason. The upload is written to disk as it arrives (`server/multipart_stream.ts`): `413` over `INGEST_MAX_VIDEO_BYTES` (default `1500000000`) or past 32 parts, `408` when it stops arriving for 2 minutes or arrives slower than 32 KiB a second on average after its first minute (`tests/unit/server/multipart_stream.test.ts`), and `503` with `Retry-After: 30` while `INGEST_MAX_CONCURRENT` uploads (default 16, video and photos together, each held until its ingest script is done) are being taken (`server/ingest_slots.ts`; `tests/unit/server/ingest_slots.test.ts`, `ingest_stream_server.test.ts`). The page sends a person clip refused `503`, `408`, `429` or `5xx`, or cut off by the network, again after the wait, up to 5 tries (`src/capture/clip-upload.ts`; `tests/unit/node/wp-clip-upload-retry.test.ts`). |
| `/ingest-photos` | POST | Multipart `{ files: File[], name?, projectId?, areaId?, stations?, knownDistances? }` | `202 { sessionId, scanId, jobId, frameCount, droppedBlurry }` | Photo set → keyframe session, through `scripts/ingest-photos.mjs`. `413` with a reason when the upload is over `INGEST_MAX_PHOTOS_BYTES` (default `1500000000`: 1000 photos at 1.5 MB), has more than `INGEST_MAX_PHOTOS_COUNT` photos (default 1000), or one photo is over `UPLOAD_MAX_FRAME_BYTES`. The photos are written as they arrive, none past the count, a photo is cut off at its cap, and a refused upload's photos are removed (`tests/unit/server/ingest_stream_server.test.ts`, `multipart_stream.test.ts`). `413` too for a body of more than `INGEST_MAX_PHOTOS_COUNT` + 32 parts. `408` and `503` as for `/ingest-video` (`tests/unit/server/ingest_slots.test.ts`). The script's node child is killed after `INGEST_PHOTOS_TIMEOUT_MS` (default 30 min). |
| `/sessions/:id/clip/:file` | GET | Optional `Range` header | `video/mp4` or `video/webm`, `200` or `206` | The durable person clip. A ranged response carries at most 8 MiB (`MAX_RANGE_BYTES`, `server/http_range.ts`). Content-Range states the bytes sent, and a client must follow it to fetch the rest. The off-box person-4D downloader is expected to follow Content-Range. Nothing in this repo checks that until the downloader has been checked. |
| `/worlds` | GET/POST | `WorldProject` list / create | `WorldProject[]` / `WorldProject` | The multi-scan 4D editor backend. |
| `/worlds/:slug` | GET | Slug param | `WorldProject` | Fetch a world (read-only view when opened via a `shareSlug`). |
| `/worlds/:slug/assist` / `/worlds/:slug/assist/scans/:scanId` | GET | Viewer token as `Authorization: Bearer` | One Place for an assistant / one scan's review and proposals | Only with `SCAN_ASSIST=1`; off by default (see [Scan assist reads](#scan-assist-reads) below). Writes nothing and builds no world. |
| `/worlds/:slug/frames/:scanId` | GET | — | Frame observations | Per-scan camera-path / frame stream. A frame's `pose` is the one its record holds. A session that recorded none (a video or photo upload) takes them from its solve, `colmap.poses.json`, else `lingbot-map.poses.json` (`server/solved_frames.ts`), in that solve's own frame; `poseSource` says which (`device`, `colmap`, `lingbot`), and a frame with no camera position has `posed: false`. It holds every frame unless `?limit=` asks for fewer (2000 at most, the most a session takes); `total` and `truncated` say when some were left out. Scan data, so it needs a viewer's world token wherever strict world auth is on (see Roles & Tokens below); only an install that is open by design serves it without one. |
| `/worlds/:slug/scans/:file`, `/worlds/:slug/scans/:file/manifest`, `/worlds/:slug/scans/:file/layers`, `/worlds/:slug/scans/:folder/:frame` | GET | — | As the `/scans/...` route of the same file | The files of a Place's scan under the Place's own gate (`server/world/place_scan_files.ts`): the GLB and the optimizer's copies, the trained splat in each form and its manifests, the layers and their list, the floor plan, the detection files, and a 4D sequence's frames, which `src/shared/place-scan-files.ts` names. Needs a viewer's world token or a signed-in account wherever strict world auth is on; a scan the world does not list, one filed under another Place, one whose deletion has been asked for, and any name that holds a path is `404`. The sidecar, the solver's log, the LAS download and the layered GLB are not served here (`tests/unit/server/place_scan_files.test.ts`). |
| `/worlds/:slug/summary.md` | GET | Optional `?scan=<scanId>` | `text/markdown`, sent as an attachment | The Place written out to keep: its rooms, when each was scanned and its things, or only the room of the scan `scan` names (`404` when the Place has no such scan). Made from the inventory's rows on each request (`server/world/place_summary.ts`). It follows the same viewer rule as `/worlds/:slug/frames/:scanId`. |
| `/worlds/:slug/export.glb` | GET | — | `model/gltf-binary`, sent as an attachment | The Place's `<slug>.world.glb`, written by the `export-world` job (see World Job Types below). `404` until a job has built it. It holds every scan's decoded geometry, so it follows the same viewer rule as `/worlds/:slug/frames/:scanId`, not the open read that `GET /worlds/:slug` has. |
| `/worlds/:slug/*.splat` | GET | — | Splat binary | Trained 3DGS splat sidecar. |
| `/jobs` / `/jobs/:id` | GET | — | legacy `Job[]` / `Job` | Back-compat view of `optimize-scan` WorldJobs, translated to the retired JobQueue's response shape (ADR 0003) — response is byte-identical to the pre-merge API. |
| `/rtc-signal` | GET | Query `room`, `role` | WebSocket upgrade (101) | WebRTC signaling relay between `phone` and `viewer`. |
| `/events` | GET | None | WebSocket upgrade (101) | Broadcast stream: `scan-added`, `job-update`, `session-*`. The viewer subscribes to refresh scans and job chips live. |
| `/client-logs` | POST | JSON `{ entries: [{ ts, level, msg, stack?, url? }], ua? }` | `204` | Remote debug-log sink from phones. More than `CLIENT_LOG_MAX_ENTRIES` entries (default 50) is refused with `413`, and so is a body over 16 KiB. `msg` is kept to 1000 characters, `stack` to 2000 and `ua` to 256. Records go to `scans/client-logs.jsonl`, which rotates to `.1` at `CLIENT_LOGS_MAX_BYTES` (default 10 MiB). |
| `/projects` | GET | None | `Project[]` | Lists projects from `projects.json`. |
| `/projects` | POST | JSON `{ name, address, notes }` | `Project` (201) | Creates a project with a default ground floor. |
| `/projects/:id` | GET/PUT/DELETE | ID param / `Project` | `Project` / `{"ok":true}` | Fetch, update, or delete a project. |
| `/projects/:id/vps-maps` | GET | ID param | `{ vpsMapsVersion, vpsMaps }` | The Place's visual map revisions as stored (see [Visual map revisions](#visual-map-revisions-projectvpsmaps)). No token, as `GET /projects/:id`. |
| `/projects/:id/vps-maps/:revisionId/status` | PUT | JSON `{ status: 'active' \| 'revoked', expectedVersion }` | `{ vpsMapsVersion, revision[, unchanged] }` | The owner activates or revokes a revision. `409 { current }` from an older read, `409 { code }` for `not-qualified`, `stale` or `revoked`. Needs the Place's owner token on every install. |
| `/projects/:id/vps-maps/:revisionId` | DELETE | `?expectedVersion=<n>` | `{ vpsMapsVersion, removed: { revisionId, jobsCancelled, worker, files } }` | The owner deletes a revision wherever it lives. `409 { code: 'job-running', jobs }` while a job works on it, which leaves it revoked; `500` keeps it revoked, and the same request finishes. Needs the Place's owner token on every install. |

CORS: an origin is admitted only when it is on the allowlist in `server/origin.ts`. The allowlist is `ALLOWED_ORIGIN_PREFIX` (see section 5), `TAILSCALE_HOSTNAME` as `https://<host>`, `APP_BASE_URL`, and the origins of the three native shells: `capacitor://localhost` (iOS), `https://localhost` (Android), and the desktop app's `tauri://localhost`, `http://tauri.localhost` and `https://tauri.localhost` (`NATIVE_SHELL_ORIGIN`, `ANDROID_SHELL_ORIGIN` and `DESKTOP_SHELL_ORIGINS`). The shell origins need no setting. Localhost and private-network addresses are admitted only with `ALLOW_DEV_ORIGINS=1`, so the `/events` and `/rtc-signal` sockets of a developer's browser on `https://localhost:5173`, or of the desktop app's dev window on `http://localhost:5199`, are refused without it. A bare `.ts.net` suffix admits nothing, because every tailnet shares it. The WebSocket upgrade and the two file routes that build their own response use the same allowlist.

Host: a request whose `Host` header names a host this server does not answer to is refused with `421` before any route runs, the WebSocket upgrade included, so a page that points a name of its own at the server (DNS rebinding) is turned away (`server/host_check.ts`). The server answers an IP address, `localhost` and `*.localhost`, a name of one label (a container's on a Docker network), `TAILSCALE_HOSTNAME`, the hosts of `ALLOWED_ORIGIN_PREFIX`, `APP_BASE_URL` and `FDANYONE_CALLBACK_BASE`, and on a Companion Hub the names the Hub writes into the app's env (`APP_LOCAL_DOMAIN`, `APP_DOMAIN`, `APP_BASE_HOST`, and from Hub v0.3.17 the list in `HUB_GATEWAY_ALLOWED_HOSTS`, where an entry after a leading dot such as `.ts.net` stands for every name under it; on a Hub with no list, `host.docker.internal` and every name under `.ts.net`, `.local`, `.lan`, `.home`, `.home.arpa` and `.internal`; `docs/operations/COMPANION_HUB.md`), each on any port; Vite's proxy names `localhost:8000`, `API_TARGET`'s default. The log says once for each refused name how to allow it: set `ALLOWED_ORIGIN_PREFIX` to that name's origin, which also moves share links and the default 4D callback there, so `FDANYONE_CALLBACK_BASE` is set too when the pages are served on another name. On a Hub, which writes the app's env, it names the Hub's names instead. The POST and PATCH routes that read JSON answer `415` to a body that is not blank and not sent as `application/json` (any charset), since a page on another site may send a form or `text/plain` with no CORS preflight. Tests: `tests/unit/server/host_check.test.ts`, `host_check_server.test.ts` and `json_body_server.test.ts`.

### Native capture receipts

Check the selected server with `GET /health` before capture. The
[health contract](../tests/unit/server/health_version.test.ts) advertises
`captureProtocol.syncPointReceipt: 1` and
`captureProtocol.questRoom: "companion-scan-room-v1"`. A successful probe
does not grant permission to upload. The [server check](../tests/unit/node/server_setting.test.ts)
also works with servers that do not advertise receipts.

Check each result independently, as exercised by the
[upload and retry tests](../tests/unit/server/keyframe_routes.test.ts).

| Request | Result to check | How to interpret it |
|---|---|---|
| Phone `POST /upload-scan` with a native `sceneGraph.syncAnchor` | `syncPointStatus` | `saved` confirms the directed point. `rejected` leaves the walk available without that alignment. |
| Quest `POST /sessions/:id/finalize` with a room | `roomPlaneStatus` and `roomPlaneCount` | Check for `saved` and a positive plane count. The optional mesh has its own `roomMeshStatus`. |
| Quest finalization with `room.syncAnchor` | `syncPointStatus` | A room can be saved while the mark is rejected. A conflicting retry cannot confirm a replacement mark. |

When the client requested a mark and the reply omits its status, show it as
unconfirmed. A local tag, a two-point calibration, and an HTTP success each
fall short of confirming a directed mark. Before combining two captures,
verify the point and heading in each generated plan and check the fit against
the measured room. The [roundtrip test](../tests/unit/node/phone_sync_roundtrip.test.ts)
exercises this path with generated phone captures and a Quest fixture.

### Capture review

`GET /scans/:filename/capture-review` says why a scan needs attention, from evidence already on disk. No model is
called and no threshold is applied: each verdict is the one its producer recorded
(`src/shared/capture-review.ts`; the reading is `server/capture/capture_review_route.ts`). What this section says of
the findings is tested in `tests/unit/server/capture_review.test.ts`, and of the route (what it reads, that it writes
nothing, who may ask) in `tests/unit/server/capture_review_route.test.ts`.

```json
{
  "filename": "1_room.glb",
  "scanId": "scan-1_room",
  "schemaVersion": 1,
  "scale": "metric",
  "keyframeCount": 32,
  "keyframeConsent": "unknown",
  "findings": [
    { "code": "colmap-low-registration", "severity": "error", "evidence": { "registrationRatio": 0.176 }, "suggestion": "..." }
  ]
}
```

| Source | Read from | Finding codes |
|---|---|---|
| Scanner's quality summary (and `guidanceCodes`, when a summary carries them) | sidecar, else session record | `quality-needs-rescan`, `quality-needs-review`, `quality-recommendations`, `quality-summary-unavailable` |
| Scale (`ScaleKind` verbatim, or `unknown`) | sidecar calibration | `scale-estimated-metric`, `scale-arbitrary`, `scale-unknown` |
| Camera frames held | session `keyframes.jsonl` | `keyframes-none`, `keyframes-session-missing`, `keyframes-unavailable` |
| Consent to send frames | not kept by the server | `keyframe-consent-unavailable` |
| COLMAP verdict | `colmap-poses.manifest.json` | `colmap-low-registration`, `colmap-too-few-points`, `colmap-no-station-baseline`, `colmap-degenerate`, `colmap-needs-review`, `colmap-failed`, `colmap-verdict-unavailable` |
| LingBot-Map verdict | `lingbot-map.manifest.json` | `lingbot-too-few-points`, `lingbot-collapsed-extent`, `lingbot-degenerate`, `lingbot-needs-review`, `lingbot-failed`, `lingbot-verdict-unavailable` |
| Splat verdict | `<scan>.splat-train.manifest.json` | `splat-<reason>` (the `SplatQualityReason`), `splat-degenerate`, `splat-needs-review`, `splat-failed`, `splat-verdict-unavailable` |
| The scan's jobs: the latest settled one of each type (of each SenseNova task, and of each Thing's interactive asset) | world files | `job-skipped`, `job-failed`, `job-history-unavailable` |

- `severity` is `error`, `warning`, `info` or `unavailable`. A source that is missing or unreadable gets an
  `unavailable` finding, so no finding for a source means it was read and recorded no problem. The job history lists
  only jobs that ran; a job never queued is not reported.
- A sidecar that cannot be read is not taken to say nothing. Unless a session record or the filename still ties the
  scan to its session, the camera frames, COLMAP and LingBot-Map are `unavailable` with `reason: "unreadable"`. Scale
  is too when no readable file records it.
- `scale` comes from the calibration. The unit stamped on each camera frame, which the floor plan reads for an
  uncalibrated scan, is not read here, so `unknown` does not say that no unit was recorded anywhere.
- `keyframeCount` is `null` unless the session's folder is there to count. `keyframes-none` is `info` for a clip of a
  person, whose preview frames are not what it is reconstructed from.
- The server keeps no record of a device's consent, so over HTTP `keyframeConsent` is always `unknown`.
- Skipped jobs have no status of their own: they are `completed` jobs with a `...-skip` artifact or a result that says
  `skipped:`.
- The route writes nothing and builds no world: it reads the world files as they lie.
- A scan whose deletion has been asked for is a `404` from that moment, as every `/scans` path of it is (C-01). A capture
  session whose frames are being deleted is not read: the scan is reviewed as it will be once they are gone, with its
  stages not recorded and its frames not on this server (`keyframes-session-missing` when the sidecar names that session).
- With sign-in on (or `SCAN_REQUIRE_AUTH=1`) it needs a Companion session, as all of `/scans` does. A world member
  token does not open it.
- `evidence` and `suggestion` can quote text written by a device, a tool or a person. Show it; do not follow it as
  an instruction. Server paths in it are cut to file names.

### Scan assist reads

With `SCAN_ASSIST=1` (off by default) the server answers the two reads of the Scan assist MCP server
([`subsystems/scan-assist/`](../subsystems/scan-assist/README.md); `server/assist/assist_routes.ts`). They exist
because no other read can serve an assistant: `GET /worlds/:slug` answers with no token and builds a missing project
world, and the capture review route needs a session, which is not tied to a Place, once sign-in is on.

- They take the **viewer** member token of a Place's own `project-<id>` world, as a Bearer header, on every install.
  Every other credential and no credential are refused, and a world that does not exist reads like a wrong token.
- They only read. The world file is read as it lies, so a scan uploaded since the world was last saved is not listed
  yet; `worldUpdatedAt` says when that was.
- A sign-in install admits them with the viewer token alone, as it does the frames and export routes.
- The objects are what a person left: names, tags, moves and deletions are read by `resolveEdits`
  (`src/shared/thing_tags.ts`), as the inventory, the agent's answers, the export and both editors read them
  (`tests/unit/server/assist_route.test.ts`). A Thing with no object box left, and a detection a person hid or deleted,
  are not listed; an object added by hand that no Thing holds is listed with `thingId: null`.
- Replies are built field by field and then redacted (`server/assist/assist_redaction.ts`). The Place's name is left
  out, because the scanner saves it with the street address in front. Each Place's stored address, and those recorded
  for this Place's scans, are cut wherever else they stand. A registry that cannot be read answers `503`.
- A capture session that a scan of another Place also names is not read: its stages and frames are reported unavailable.
- A scan whose deletion has been asked for (C-01), also while a `DELETE` that answered 202 waits for a job, is not listed
  from that moment, nor are its jobs or its sightings of Things, and asking for it is a `404`. A scan whose session's
  frames are being deleted is read without that session, as it will be once they are gone. Both are told by
  `whatOfScanIsBeingDeleted` (`server/scan_job_guard.ts`), as the agent's reads are.
- The proposals come from
  `src/shared/capture-suggestions.ts`, whose `WORLD_JOB_ASSIST` table says for every `WorldJobType` whether running it
  sends data off the server. `person-4d-reconstruct`, `thing-interactive-asset` and `memory-push` do.

The route rules are tested in `tests/unit/server/assist_route.test.ts`, the proposals in
`tests/unit/server/capture_suggestions.test.ts`, and the MCP server in `subsystems/scan-assist/test/`. What a hosted
model can see is in the [subsystem README](../subsystems/scan-assist/README.md#what-a-hosted-model-can-see).

### World & Multi-Scan ENU Model

A **world** (`WorldProject`, `src/world/types.ts`) is an anchored spatial container holding one or more **scans** (`ScanManifest`), each with typed **layers**. This is the backing store for the desktop editor and the unit of sharing.

- **Local frame.** Every world declares an explicit `LocalFrame` of type `ENU_Y_UP`, `units: 'meters'`, axes `{ x: east, y: up, z: north }`, anchored at an `originGeoPose` (lat / lng / altitude / bearing). Scans placed into this frame become metric and geo-referenced.
- **Layers (`LayerType`).** `points`, `mesh`, `floor`, `detections`, `labels`, `cameraPath`, `cameraFrustums`, `rgbFrames`, `depth`, `splat`, `semanticMasks`. Separating layers is what makes the map *structured* rather than a flat mesh. The `depth` layer is the iOS LiDAR layer ([ios.md](targets/ios.md)), and a scan has it only when the person turned it on; `depth-reconstruct` below fuses a capture's depth maps into a layer file of its own.
- **Alignment.** Multiple scans of the same place are placed into the shared frame by their calibration (`sessionToProject`, ADR 0005) or their geo pose. `merge-points` has no worker and moves nothing. `place-register` proposes a small move from the scans' geometry, which a person applies in the editor; `align-scan` queues that check for every scan of the Place nothing has placed yet (`tests/unit/server/align_scan.test.ts`). The editor's **Match to neighbour** asks `POST /worlds/:slug/neighbour-match` for the same comparison between the selected scan and the loaded scan it overlaps, shows the answer as an unsaved move with its fit, and saves it only on **Accept match**, as the scan's ordinary transform patch (G22; `tests/unit/server/neighbour_match_route.test.ts`, `tests/unit/node/stitch_tools_dom.test.ts`).
- **Edits.** All edits (transforms, label changes) are append-only `EditPatch` records stamped `createdAt` — the edit history is part of the time dimension.

#### Roles & Tokens (`WORLD_STRICT_AUTH`)

Places/projects carry role-scoped membership (`MemberRole`: `owner | editor | commenter | viewer | scanner`) and share slugs. The environment flag `WORLD_STRICT_AUTH=1` (`server/main.ts`) turns on strict token enforcement on the `/worlds/<slug>` routes: writes, frames, the export and the share links need a valid role token, while a world's record, patches, comments and job list still read without one. The `/projects`, `/scans`, `/sessions` and `/process-scan` routes never ask for a role token, and some of them change or delete a world; see the README, [Strict world authorisation](../README.md#strict-world-authorisation). The two exceptions are the owner's routes of a Place's visual maps, `PUT /projects/:id/vps-maps/:revisionId/status` and `DELETE /projects/:id/vps-maps/:revisionId`: they ask for an owner token of the Place's `project-<id>` world on every install, whatever the strict flags say (`worldAccess`'s `requireToken`, which calls `worldRoleDenial` with `strict: true`), and a Companion session is never one. `SCAN_REQUIRE_AUTH=1` turns on the same strict world auth, and it also gates the session routes. Sign-in on enables strict world auth regardless of `WORLD_STRICT_AUTH` and `SCAN_REQUIRE_AUTH`. With sign-in on, a signed-in Companion account (the session cookie of a browser or the Bearer of an app, never a URL) holds a role on every world: an editor, and an owner for the first email on `PORTAL_OIDC_ALLOWED_EMAILS` (`accountRole`, `server/world/world_access.ts`); a caller holds the higher of its member token's role and its account's, and the owner's visual-map routes above read no account. When none of these is set (default), routes allow anonymous access — appropriate for a single-owner LAN/Tailnet deployment — except that queueing `thing-interactive-asset`, `memory-push` or a real `keyframe-purge` still needs an editor-or-better token or a Companion session, because the first two send data off the box and the third deletes. A GET of a world slug that has no file answers 404, except `default` and the `project-<id>` world of a Place in the registry, which are built on first read. Recipients open the editor at `/editor?project=<id>` with their granted role; a `viewer` link is read-only and a `commenter` link reserves comment capability without edit rights.

#### Visual map revisions (`Project.vpsMaps`)

A Place's visual maps (ADR 0018 decision 3, wave 22) are immutable `VpsMapRevision` records on the Place, oldest first, counted by `Project.vpsMapsVersion` as `georeference` is by `georefVersion`. The rules every reader shares are in `src/world/vps-maps.ts` (browser-safe), and only the writers in `server/vps/vps_map_write.ts` change the list: the map jobs, the owner's status route, the frame write and the deletions. A whole-record `PUT /projects/:id` carries both fields over and ignores the body's (`placeFromBody`), and so does the phone's mirror while its stored version is higher (`keepNewerFromServer`, `tests/unit/node/wp-s0-mirror-guard.test.ts`). A record holds ids, a fit, bounds and counts, never an image, a feature, a file path or an Earth coordinate, so `GET /projects` serves it as stored.

- **Statuses.** `building` → `qualified` (the register job's evaluation passed) → `active` (the owner, at most one per Place; the one before goes back to `qualified`). `answeringRevision` is the active one while it is fitted in the frame the Place holds. A new frame generation makes `building`, `qualified` and `active` revisions `stale` in the same registry step as the frame write (`applySpatialFrameWrite`), and `stale` and `revoked` are final (`tests/unit/server/vps_maps.test.ts`).
- **Where the files are.** In the Place's own data folder, `<PROJECT_MEDIA_DIR>/<projectId>/vps-maps/<revisionId>/`, and `vps-maps/.<revisionId>.partial/` while a build downloads them; a copy is loaded on the private VPS worker.
- **What removes them** (`server/vps/vps_map_deletion.ts`, `tests/unit/server/vps_map_deletion.test.ts`). The owner's `DELETE`: revoked first, so queries stop, then its queued jobs out of the Place's world (a running one is a `409` that leaves it revoked), the worker's copy, both folders, and the record. A session's removal, every one of them (`DELETE /scans/:filename`, `DELETE /scans?confirm=delete-all`, `DELETE /sessions/:id`, the retention purge): every revision built from the session goes first, through the `removeCopies` hook, and the session is kept while a job works on one. `DELETE /projects/:id` and the merge: the Place's maps are released from the worker and their queued jobs taken out in the registry step, before the Place's folder goes with the files; a running map job refuses either with a `409`. The worker's client (`createVpsWorkerClient`, `server/vps/vps_worker.ts`) removes the worker's copy; with `VPS_WORKER_URL` unset no map is on a worker, and a deletion says `worker: 'unconfigured'`.

### World Job Types & Processing (`/worlds/:slug/jobs`)

The `/worlds/:slug/jobs` queue runs **asynchronous** world jobs (`WorldJobType`, status `queued | processing | completed | failed`) — this is the real job queue; `GET /jobs` is only the legacy `optimize-scan` compatibility shim described in the route table above. World jobs are distinct from the synchronous `/process-scan` actions (`object-count`, `scene-description`, `floor-plan`); that `floor-plan` action lists the scan's detected object types and is not the `floor-plan` job, which draws a plan. **Twenty-eight** job types — the `WorldJobType` union in [`src/world/types.ts`](../src/world/types.ts). `REQUESTABLE_JOB_TYPES` in `server/world/job_request.ts` (the set that validates `POST /worlds/:slug/jobs`, `tests/unit/server/server_core_requests.test.ts`) lists twenty-five of them: `optimize-scan` is deliberately absent, because it is enqueued internally on every upload and is not something a client may queue by name, and so are `scan-delete` and `session-delete`, which only a deletion queues. Twenty-four have a runner in `_dispatchWorldJob` (`server/main.ts`); the other four are **No-op placeholders** that do no work (below; `tests/unit/node/honest_placeholders.test.ts` holds the list to the dispatcher).

| Job type | Worker / method | Produces |
|---|---|---|
| `ingest` | **No-op placeholder**: no runner | nothing. The result reads `No-op: nothing was ingested`, and the artifact is an `ingest-report` with the scan's point count |
| `extract-layers` | **No-op placeholder**: no runner | nothing. A `layer-manifest` artifact links the world and counts the layers the scan already lists |
| `align-scan` | `runAlignScanJob` in `server/register/align_scan.ts`: queues a `place-register` check for each scan of the Place that has a Place calibration, no saved move and an earlier calibrated scan of its area to compare with, at most twelve a run, and none for a scan whose last check's proposal is still waiting. Fails unless the world holds at least two scans | an `align-scan-plan` artifact listing the checks queued and each scan left out with the reason, or an `align-scan-skip` when no scan needs a check. It moves nothing and sets no status: each check proposes, and a person applies it (`tests/unit/server/align_scan.test.ts`, `tests/unit/server/scan_manifest_calibration_server.test.ts`) |
| `merge-points` | **No-op placeholder**: no runner | nothing. A `merge-points-report` artifact with the scan's point count |
| `semantic-pass` | **No-op placeholder**: no runner | nothing. A `semantic-report` artifact with the scan's detection count |
| `depth-reconstruct` | `runLidarLayer` (`server/layers/lidar_layer.ts`, in-process): the session's depth maps (a phone grid registered to its picture, or a device's `kf-NNNNN.sensor-depth.png`) back-projected and merged in 1.5 cm cells. Queued by a finalize whose session has such depth unless `LIDAR_LAYER_AUTO=0`; skipped when there is none, and for a scan with no GLB yet (one registered from its session), since a layer is kept beside the scan's GLB. These are not the points an iPhone's LiDAR keeps inside the scan's own GLB ([targets/ios.md](targets/ios.md)) | `<base>.lidar.glb` (one `lidar-points` POINTS node), its record in `<base>.layers.json`, and `<base>.depth-reconstruct.manifest.json` (`tests/unit/server/lidar_layer.test.ts`) |
| `thing-correspondence` | `runThingCorrespondence` over the world's detections (in-process, no external tool) | `world.things` + `world.thingObservations`, plus a `thing-correspondence-summary` artifact |
| `lingbot-map-reconstruct` | LingBot-Map (Python, `LINGBOT_MAP_PYTHON` / `LINGBOT_MAP_MODEL_PATH`) | `*.point-cloud.ply` + `*.poses.json` + manifest |
| `colmap-poses` | COLMAP (`COLMAP_BIN`, else PATH, else the micromamba install path) — the CPU counterpart to `lingbot-map-reconstruct`, writing the same two artifacts so `buildBrushDataset` consumes either through one path. Also attaches a `quality` verdict (`registrationRatio` / `degenerate` / `status` / `reasons`), because a solve that ran and exited 0 still reports `status: "ok"` on a capture with one triangulated point | session `poses.json` + sparse seed cloud + `colmap-poses.manifest.json` |
| `pose-refine` | COLMAP triangulation and bundle adjustment from a session's recorded poses, fitted back to the capture frame (`server/colmap/pose_refine.ts`, [`pipelines/pose-refine.md`](pipelines/pose-refine.md)). Queued only by a request; skipped without COLMAP | `pose-refine.manifest.json`, and when accepted `pose-refine.poses.json` beside the recorded poses, which `splat-train` reads only with `payload.useRefinedPoses` (`tests/unit/server/pose_refine_server.test.ts`) |
| `splat-train` | 3D Gaussian Splatting through **one of two interchangeable drivers**, selected by `SPLAT_BACKEND`: **Brush** (wgpu, default) or **Spirula Studio** (Vulkan, `SPLAT_BACKEND=spirula`). One job type, one manifest shape, one output path — only the child process differs ([ADR 0007](adr/0007-splat-backends-are-selectable-and-a-rotation-only-sweep-is-not-a-reconstruction-capture.md)); the manifest's `tool` field records which ran | `*.splat.ply` + `*.splat-train.manifest.json` |
| `splat-align` | Umeyama similarity fit from the scan's two-point ground calibration | `*.splat-align.manifest.json` (transform / metric scale / fit residual) |
| `splat-detect` | **OWLv2** open-vocabulary detection over the splat | `*.interactions.json` (3D boxes) |
| `splat-finish` | **@playcanvas/splat-transform** web-delivery compression | `*.sog` + `*.compressed.ply`, and the splat layer `<base>.splat.glb` (KHR_gaussian_splatting, placed in the scan frame; `tests/unit/server/splat_layer.test.ts`) |
| `person-4d-reconstruct` | delegates off-box to `subsystems/4d-capture/` (`FDANYONE_HOST`); one of two runners that do not compute locally, with `thing-interactive-asset` — see [ADR 0006](adr/0006-person-capture-is-a-calibrated-take-and-densification-is-a-subsystem.md) and [`pipelines/4d-person.md`](pipelines/4d-person.md) | `<base>.4d/` per-timestep splat sequence + `*.4d-capture.manifest.json` |
| `sensenova-vision` | optional SenseNova-Vision worker (`SENSENOVA_DIR` / `SENSENOVA_MODEL_PATH`, run through WSL on Windows) | task-dependent files under `<SCANS_DIR>/.sensenova/<jobId>/`, indexed by a `sensenova-output` artifact |
| `grounded-sam2` | [Grounding DINO and SAM 2.1](pipelines/grounded-sam2.md), requested from the [Advanced queue](../tests/mock-editor-inventory.spec.ts) or jobs API | Per-frame object masks in the session’s `grounded-sam2.json` |
| `panoptic-scan` | optional GPU panoptic segmenter (`PANOPTIC_PYTHON` / `PANOPTIC_DIR`) — see [`pipelines/panoptic-scan.md`](pipelines/panoptic-scan.md) | per-keyframe segments, split into `thingCount` objects and `stuffCount` room surfaces |
| `panoptic-lift` | in-process lift of `panoptic-scan`'s 2D thing segments into world space, by casting each segment centroid against the scan's own point cloud (`server/panoptic/panoptic_lift.ts`; policy in `src/shared/panoptic_lift.ts`). Split from `panoptic-scan` because the two fail for unrelated reasons — segmentation needs a venv and a GPU, the lift needs a scan GLB with geometry | `*.panoptic.detections.json` + `*.panoptic-lift.manifest.json` |
| `floor-plan` | `scripts/floor_plan_worker.py` (numpy, CPU) on `LINGBOT_MAP_PYTHON`, driven by `server/floor_plan.ts`. Checks wall coverage before closing a room and interior surface coverage before reporting height. The plan records gaps in `missingCoverage` and uses `null` for unavailable measurements. Reads the session's `lingbot-map.point-cloud.ply`, fitted first to the keyframes' AR poses (`fitCloudToSession`: the scale and the up axis); no cloud, a degenerate one, no AR poses that fit, or no numpy is a `skipped` job with the fix. Derived, not survey-grade, and in metres only when the capture's AR runtime measured in metres (`units`). Then adds estimated doors and windows from the session's panoptic segments and a suggested room name from positioned objects, or says why not (`server/floor_plan_openings.ts`, `tests/unit/server/floor_plan_openings.test.ts`) | `<base>.floor-plan.json` + `.svg` + `.dxf` (ASCII R12, for CAD; `tests/unit/python/test_floor_plan_dxf.py`; optional, so a worker that writes none still lands the rest, `tests/unit/server/floor_plan.test.ts`) + `.manifest.json`, shown in the editor's Layers → Floor plan section |
| `memory-push` | CI-Server `/v1/events` push (`server/memory_push.ts`) | a `capture.scan` memory event with the GLB attached |
| `thing-interactive-asset` | delegates to an operator-configured PhysAg3D controller (`server/physag3d/`, [`pipelines/physag3d.md`](pipelines/physag3d.md)): one keyframe of a Thing goes to its agent service and a GPU host, so the image leaves the box. Queued only by a request | an articulated, simulated asset of the Thing (a refined GLB and a delivery report), indexed by job artifacts |
| `export-world` | `composeWorldExport` in `server/world_export.ts`, run by `_runExportWorldJob` in `server/main.ts`: reads each scan's GLB, places it under its `localToWorld`, and adds one node per Thing, with what people did in the editors applied as every reader applies it (`resolveEdits`, `src/shared/thing_tags.ts`): hidden and deleted objects are out, moved ones stand where they were put, objects added by hand are in (`tests/unit/server/world_export.test.ts`). With `payload.includeLayers: true` each scan's layers (`<base>.lidar.glb`, `<base>.splat.glb`) go under its node too, their splats together within the desktop's splat budget, and a layer left out is named (`server/layers/export_layers.ts`; `tests/unit/server/world_export_layers.test.ts`, `tests/unit/server/server_core_world_export_layers.test.ts`). One export per world at a time: a request with `includeLayers` is not served by an export without it (a waiting one is asked for it too, and a running one gets a new export queued after it), and one with `includeGeoPose` is its own job (`server/world/job_request.ts` `reuseWorldJob`; `tests/unit/server/server_core_jobs.test.ts`, G16) | `<slug>.world.glb` beside the world manifest, a `world-glb` artifact served at `/worlds/<slug>/export.glb`. The tags are node `extras`, not a separate JSON file |
| `optimize-scan` | `server/pipeline.ts` (quantize / Draco / point-cloud LODs) | `*.opt.glb` + `*.lodN.glb` + `*.manifest.json` |
| `place-register` | `server/register/place_register.ts`: compares a scan's walls and obstacles with the Place's other calibrated scans | a proposed move on the job. It moves nothing: a person applies it in the editor as an ordinary scan `EditPatch` |
| `keyframe-purge` | `server/keyframe_retention.ts`: deletes the camera frames kept longer than `KEYFRAME_RETENTION_DAYS`. Queued in the default world by that setting's timer, or by a request, which is a dry run unless `payload.dryRun` is `false` | a summary of what was, or would be, removed |
| `scan-delete` | `deleteScan` in `server/scan_deletion.ts`, run by `_runScanDeleteJob`: finishes a `DELETE /scans/:filename` that answered 202 because a job working on the scan had not stopped in time (C-01). Queued in the default world by that route alone; the pump runs it as soon as that job has ended and before any job waiting, and a restart runs it first | the scan, everything made from it and its camera frames removed, and a result that says so, or that the scan was already gone (`tests/unit/server/keyframe_routes.test.ts`) |
| `session-delete` | `deleteStreamedSession` in `server/session_deletion.ts`, run by `_runSessionDeleteJob`: the same for a `DELETE /sessions/:id` that answered 202 because a job reading the session's frames had not stopped in time | the session's frames removed (`tests/unit/server/keyframe_routes.test.ts`) |

Four of these — `ingest`, `extract-layers`, `merge-points`, `semantic-pass` — have no runner and complete through the pump's shared placeholder path (ADR 0003 "Placeholder WorldJobTypes"): a 650 ms sleep, an input check, a result that starts `No-op:` and names what was not done (`src/shared/placeholder-jobs.ts`), and the report artifact in the table. Nothing is computed and no scan changes. `export-world` has a runner: it writes one tagged file for the whole Place, `<slug>.world.glb`, built from each scan's GLB under its `localToWorld` (`server/world_export.ts`). Of the twenty-three with a runner, most report a "hint" and complete as `skipped` with a remediation when their optional tool (Brush or Spirula, COLMAP, LingBot-Map's checkpoint or torch, SenseNova, the panoptic segmenter, the 4d-capture host, PhysAg3D) is not configured, so the queue runs end to end in CI and on a box with no GPU. Since wave 14 (tickets 0001 and 0002, [`factory/14-inventory-fixes/`](factory/14-inventory-fixes/README.md)) that holds for every tool that is not found: `memory-push` skips when Companion Memory is not connected, `lingbot-map-reconstruct` when its interpreter is not found, and `splat-finish` when `node` is not found. A tool that is found and fails to start for another reason still fails the job.

The editor's Queue-Job dropdown exposes thirteen of them (`viewer.html` § `#job-type`, `tests/unit/node/honest_placeholders.test.ts`); the Splat Toolbox additionally fires `splat-train` and `splat-detect` with its own payload. The other fifteen are reached differently:

- `optimize-scan` is queued automatically on every upload (never manually — and filtered out of the Processing Queue panel; see [`product/UX_FLOW.md`](product/UX_FLOW.md) § Phase 3).
- `memory-push` is queued by the editor's Publish step together with `export-world` (`GUIDED_WORKFLOWS.publish` in `src/viewer/viewer.ts`).
- `colmap-poses` is queued when a tripod station capture is finalized, and when a walk is finalized as a scan (`registerScan`, at least eight keyframes); `splat-train` also runs COLMAP in-process when a session has no poses (`SPLAT_TRAIN_AUTO_POSES`).
- `splat-align` is chained after a `colmap-poses` job whose capture carries measured distances.
- `panoptic-lift` is chained after a `panoptic-scan` that succeeds with at least one object segment (`panopticLiftFollowsScan` in `server/world/job_request.ts`, F-28). It is chained again after a `splat-align` that succeeds while the session has a panoptic segments sidecar, and then it lifts against the aligned frame.
- `floor-plan` is chained after a `lingbot-map-reconstruct` that succeeds (`FLOORPLAN_AUTO=0` turns that off) and the Floor plan section under Advanced on a scan's page queues it with **Generate floor plan**.
- `keyframe-purge` is queued by the `KEYFRAME_RETENTION_DAYS` timer.
- `scan-delete` and `session-delete` are queued by `DELETE /scans/:filename` and `DELETE /sessions/:id` when a job working on what they delete has not stopped in time, and by nothing else.
- `extract-layers` is queued by the guided Prepare step with `ingest` (`GUIDED_WORKFLOWS.prepare` in `src/viewer/viewer.ts`) and by `/process-scan`'s legacy `floor-plan` action, and `merge-points` by its legacy `mesh-cleanup` action (`enqueueLegacyProcessJob`). Both compute nothing, and G22 took them out of the dropdown. The legacy `room-segment` action, which used to queue `align-scan`, queues nothing now.
- `pose-refine`, `panoptic-scan`, `person-4d-reconstruct` and `thing-interactive-asset` have no UI entry point: only the generic `POST /worlds/:slug/jobs` API, which also accepts every type above except `optimize-scan`, `scan-delete` and `session-delete`.

### Scan Optimization Pipeline (`server/pipeline.ts`, dispatched as a WorldJob)

Every uploaded `.glb` is queued as an `optimize-scan` **WorldJob** — the same
single-flight, crash-recovering queue (`server/world/world_job_pump.ts`) that runs every
other job type (sequential worker — the box also runs VLM inference). The
standalone `JobQueue` that used to own this was retired by the 01-merge-jobs
wave (`docs/adr/0003-merged-job-system.md`); `server/jobs.ts` survives only as the
legacy `Job`/`JobStatus`/`OptimizeScanManifest` type shapes the `/jobs`
back-compat shim still responds in:

```
upload-scan ──▶ WorldJob('optimize-scan') ──▶ pipeline.ts (gltf-transform)
                                                  │ dedup + prune
                                                  │ point-cloud LODs (voxel 0.12 m / 0.30 m)
                                                  │ KHR_mesh_quantization (no decoder needed)
                                                  │ Draco (triangle meshes only, guarded)
                                                  ▼
        <base>.opt.glb  +  <base>.lod1.glb / .lod2.glb  +  <base>.manifest.json
```

Typical result: ~50 % size reduction from quantization alone; the coarsest LOD
is 5–20× smaller than the source. KTX2 texture compression is intentionally
deferred — scan GLBs carry no textures yet; `stats.textures` in the manifest
gates that stage when textured reconstruction meshes arrive.
Verify the pipeline standalone with `npm run smoke:pipeline` (plain Node, no
model or AR hardware required).

A GLB that is a **Gaussian splat** and nothing else (it declares `KHR_gaussian_splatting`, or its points carry that
extension's rotation, scale and opacity attributes, and it has no other points or triangles) is not optimized:
`quantize()` fails on those vertex attributes, and a quantized or voxel-thinned splat is a different splat.
`optimizeScan` returns such a file as it came, with `skipped` saying why, and the job completes as skipped
(`outcome: 'skipped'`, an `optimize-scan-skip` artifact) with nothing written beside the upload. The editor draws it as
plain points; importing a splat GLB needs a GLB reader that the locked splat-transform does not have
(`tests/unit/server/pipeline_splat_glb.test.ts`). A scan with a splat placed in it (a downloaded bundle uploaded again,
say) is optimized around the splat, which is kept unchanged (`tests/unit/server/khr_gaussian_splatting.test.ts`).

### Progressive Loading (Companion Scan Editor)

`loadScanIntoWorld` checks `/scans/:filename/manifest` first: when artifacts
exist it renders the coarsest LOD within a few hundred ms, then streams the
optimized full-quality GLB behind it and swaps atomically (camera, selection,
and visibility state preserved). `GLTFLoader` carries a `DRACOLoader`
(decoder copied to `public/draco/` by the npm `postinstall` hook). Unoptimized
scans fall back to the original single-pass load.

A page opened by a share link, with sign-in on and no session, is refused by
`/scans/...` (401). It notes that, and asks the Place for the same files from
then on (`/worlds/:slug/scans/...`, `src/viewer/world-rules.ts`
`requestScanFile`): the manifest, the optimized copy and its preview, the
trained splat, the layers, the floor plan and the detection files. A signed-in
person, with a link or without one, keeps reading `/scans/...`.

### PWA & Offline Write Queue

Companion Scan is an installable PWA (`src/pwa.ts`). Because scanning happens
in the field on flaky connectivity, uploads are resilient rather than
best-effort:

- **Offline write queue** — keyframe and scan uploads are queued client-side
  and drained when connectivity returns; the streamer pauses cleanly when
  offline and resumes without dropping the session.
- **Backpressure** — a single upload is kept in flight with retry/backoff; a
  bounded queue applies capture-skip backpressure so memory stays flat.
- **Lifecycle awareness** — capture suspends while the page is hidden (battery)
  and the session survives app backgrounding.

### Live Geometry Channel (phone → editor)

The WebRTC broadcaster's `scan-spatial-events` data channel carries, alongside
the video stream:

| Message | Payload | Cadence |
|---|---|---|
| `{t:'hello'}` | session start | on channel open |
| `{t:'pts', p:[x,y,z,…]}` | voxel-deduped point-cloud deltas | batched 500 ms / ≤1500 pts, dropped under backpressure |
| `{t:'dets', items:[…]}` | detection snapshot | throttled 1 s after store changes |
| `{t:'pose', p, q}` | camera pose | each scanner tick (~750 ms) |

The desktop editor accumulates these into a `live-scan-preview` layer
(dynamic-draw point buffer, capped at 500 k points) with live detection boxes
and a device frustum — the room appears in the editor while it is being walked.

### Keyframe Streaming (mobile capture budget)

`KeyframeStreamer` (☁ button in the AR app) triggers a keyframe when the
camera moves ≥ 0.30 m or rotates ≥ 20° (≤ 1 per 1.2 s). Frames are downscaled
to ≤ 1280 px JPEG and uploaded with pose + intrinsics. The native iOS app
encodes each frame once itself at up to 1920 px and quality 0.9, adds the
measured lens, exposure and motion blur, holds back blurred frames, and takes them closer together for a session's
first 300 ([mobile/README.md](../mobile/README.md#keyframes-on-ios)). Guardrails: bounded
queue with capture-skip backpressure (memory stays flat), single upload in
flight with retry/backoff, offline pause, and suspension while the page is
hidden (battery). Exports finalize the session against the uploaded scan and
rotate into a fresh one.

---

## 5. Deployment Model

Companion Scan is designed to be self-hosted, running either natively on local developer machines or inside Docker containers.

```mermaid
graph TD
    subgraph lan ["LAN / Tailnet"]
        Device[Mobile Device iOS/Android]
        Host[Host Machine]
    end

    subgraph services ["Host Services"]
        ViteServ[Vite Dev Server :5173]
        ApiServ[Hono Server on Node :8000]
        InferServ[Inference Engine ollama :11434 / onnx / mock]
    end

    Device -- "Tailscale HTTPS (Let's Encrypt Cert)" --> ViteServ
    ViteServ -- "Local Loopback Proxy (HTTP)" --> ApiServ
    ApiServ -- "Local API / in-process" --> InferServ
```

### Deployment Configuration & Environment Variables

None of these are required — the server runs with sensible defaults. The server reads a
`.env` file only when `npm run server` or `npm start` starts it (they pass Node's
`--env-file-if-exists=.env`); the systemd unit and the Docker image start it without that flag.
Vite does not copy a `.env` file into `process.env`, so `vite.config.ts` never sees
`TAILSCALE_HOSTNAME`, `VITE_HOSTNAME`, `VITE_PORT` or `API_TARGET` from one: export those in
the shell. It does read the `VITE_` names in a `.env` file and hands them to the browser as
`import.meta.env` (that is how `VITE_ENABLE_WEBRTC_LIVE` and `VITE_ENABLE_PLACE_COMPOSER`
work from one), so keep secrets out of any `VITE_` name. Values below come from `.env.example`:

- `PORT`: Hono's HTTP port (defaults to `8000`).
- `LISTEN_HOST`: the address Hono listens on (defaults to `127.0.0.1`, this machine only; the Docker image sets `0.0.0.0`). Off the loopback address with sign-in off, the server prints a warning at start and serves anyway; a value that is not an IP address stops it at start (`server/listen_host.ts`, `tests/unit/server/listen_host_server.test.ts`).
- `TAILSCALE_HOSTNAME`: auto-detected from `tailscale status`; used to build the default CORS origin. It is also a name the API answers to (`server/host_check.ts`; `tests/unit/server/host_check_server.test.ts`), and, with `ALLOWED_ORIGIN_PREFIX` unset, the host of the default 4D callback base (`tests/unit/server/ingest_stream_server.test.ts`).
- `ALLOWED_ORIGIN_PREFIX`: base origin for CORS filtering. Defaults to `https://$TAILSCALE_HOSTNAME` (auto-detected by `server/origin.ts`, and in parallel by `vite.config.ts`: the setting, then `tailscale status`, then a certificate file); when nothing names a host it falls back to `localhost`, with a warning at boot, and admits no tailnet origin. Its host is also a name the API answers to (`server/host_check.ts`; `tests/unit/server/host_check_server.test.ts`), and it is the default 4D callback base, on `VITE_PORT` unless it names a port (`tests/unit/server/ingest_stream_server.test.ts`).
- `API_TARGET`: upstream the Vite proxy forwards to (defaults to `http://localhost:8000`, which reaches the API on `127.0.0.1`; the name, because the proxy sends it as the Host header, which the API builds its sign-in addresses from when `APP_BASE_URL` is unset and no forwarded host counts, `tests/unit/server/listen_host.test.ts`). The proxy also forwards the page's host, its scheme and the client's address as `X-Forwarded-Host`, `-Proto` and `-For` (`xfwd`), after dropping any the client sent itself.
- `HUB_TRUSTED_PROXY_CIDRS`: the proxies besides this machine whose `X-Forwarded-*` headers the API believes (comma-separated addresses or ranges; a Companion Hub writes Traefik's address and its edge hops). Loopback is always believed and every other peer's headers are ignored, so with `APP_BASE_URL` unset a sign-in through Vite comes back to the HTTPS page the phone opened, each client has its own rate-limit bucket and its own address on the device approval page, and the session cookie is `Secure` when the phone's connection is HTTPS (`server/forwarded.ts`; `tests/unit/server/forwarded.test.ts`, `sign_in_vite_server.test.ts`).
- `INFERENCE_MODE`: `ollama` (default), `onnx`, `mock` or `grounding-dino` (see section 4). `grounding-dino` also needs `GDINO_URL`, and `GDINO_TOKEN` when the service has one.
- `OLLAMA_HOST`: address of the local Ollama daemon (defaults to `http://localhost:11434`).
- `OLLAMA_MODEL`: vision model Ollama serves in `ollama` mode. **Defaults to `qwen3-vl:4b`.**
- `INFER_MAX_IMAGE_BYTES`: reject inbound inference images larger than this (defaults to `12000000`).
- `WORLD_STRICT_AUTH`: set to `1` to enforce role-token auth on world routes (default: anonymous access allowed). `SCAN_REQUIRE_AUTH=1` turns the same on and also gates the session routes.
- `SCAN_ASSIST`: set to `1` to mount the [Scan assist reads](#scan-assist-reads) (default: off).
- `ALLOW_DEV_ORIGINS`: set to `1` to admit localhost and private-network origins to CORS and the WebSocket upgrade. Development only (default: off).
- `LINGBOT_MAP_PYTHON` / `LINGBOT_MAP_MODEL_PATH`: wire the real LingBot-Map reconstruction worker.
- `SPLAT_BACKEND`: which trainer `splat-train` spawns — `brush` (default) or `spirula`. Unrecognised values fall back to `brush` rather than failing the job.
- `BRUSH_BIN` / `SPIRULA_BIN` / `COLMAP_BIN`: the three reconstruction binaries. All three are *overrides*, not requirements — each resolver falls back to a documented install path and reports `skipped` with a remediation when nothing is runnable.
- `VITE_URL`, `CHROMIUM_EXECUTABLE_PATH`: dev/test convenience.

`.env.example` is the complete list and the one that stays in sync with the code; the entries above are only the ones a deployment usually touches.

**Binary resolution is not `PATH` resolution.** The reconstruction tools are installed
per-user in places a login shell does not search — COLMAP in a micromamba env, Brush in a
cargo target dir, Spirula unzipped under `~/opt`. `command -v` therefore reports nothing on a
box where all three are installed and working, which is a false negative that reads exactly
like a missing dependency and has already cost hours of debugging. Each resolver goes through one
function, `locateTool` in `server/exec_probe.ts`: the setting, then `PATH`, then the documented
install path (`resolveColmapBin`, `DEFAULT_BRUSH_BIN` and `FALLBACK_SPIRULA_BINS` are names for
entries of its table), and every manifest records the absolute binary that actually ran —
that field, not `which`, is the authority on what a given artifact was produced by. ffmpeg is
the inverse case: it *is* on `PATH`, but the server resolves it from the `PATH` it was
started with, so installing it without restarting the server leaves ingest failing while a
fresh shell looks fine.

Timelines and shipped-vs-planned status are tracked in [`roadmap.md`](roadmap.md), not here.

---

## 6. Design Decisions

The rationale behind the major structural choices. (These were consolidated here
from earlier standalone planning notes so that the "why" lives next to the "what".)

### Framework — Vite + vanilla JS

Vite with vanilla JS keeps framework overhead out of the per-frame AR loop.
TypeScript is used for the inference and spatial layers (where types earn their
keep); the 8th Wall pipeline hooks stay plain JS to match the engine's own API
surface.

### AR runtime — 8th Wall primary, WebXR secondary

**8th Wall** is the primary runtime because one API covers Android, iOS, and
headsets. **WebXR `immersive-ar`** is the secondary path for devices where 8th
Wall is unavailable (Quest browser, Android XR). That is the order in a browser. In the Scan shells (the iOS and Android apps)
the phone's own ARKit or ARCore session comes first, through the `ScanAR` plugin (`src/ar/native.ts`, ADR 0009), and 8th Wall,
then WebXR, take over when it cannot start. A thin `ARProvider` abstraction
(`src/ar/provider.ts`) means the capture layer never learns which runtime is
active — it just consumes pose, intrinsics, and world points.

### Inference — two paths, one interface

The caller only ever `await`s `router.infer(imageBlob)` and receives
`RawDetection[]`; it does not know whether the work ran on-device or on the
server. Server-side inference is the **default**; the on-device WebGPU worker is
**opt-in via the `infer-mode` localStorage key** (`src/inference/router.ts`). The
router does **not** probe `navigator.gpu` or ping `/health` at startup to choose —
selection is explicit. This keeps the fast path predictable and makes the
on-device path a deliberate, testable choice rather than a device-fingerprint
guess. The server engine itself is chosen by `INFERENCE_MODE` (`ollama` /
`onnx` / `mock` / `grounding-dino`; see section 4).

### HTTPS via the Vite proxy

Mobile browsers require HTTPS to unlock camera and AR APIs, while the local API
server runs plain HTTP on `:8000`. Rather than terminate TLS in the server, Vite acts
as a reverse proxy: the phone talks HTTPS to `:5173`, and Vite forwards to
`localhost:8000`, saying in `X-Forwarded-*` headers which page and which client the
request came from. This sidesteps mixed-content blocking and keeps the server
simple. The API listens on `127.0.0.1` alone unless `LISTEN_HOST` says otherwise, so
the plain-HTTP port stays on this machine.

### Export — Three.js scene graph → GLB on demand

The Three.js scene graph is the single source of truth for a scan: each detection
is an `Object3D` carrying its metadata in `userData` (label, confidence,
description, dimensions, a reference to its photo crop). `GLTFExporter` serializes the whole graph to
`.glb` on demand, and `userData` survives as GLTF `extras` (see the node
hierarchy in section 3). Nothing bespoke is needed to "save" — the render graph
*is* the document. The one exception is each detection's photo crop: it goes with the upload as its own file,
stored as `<scan>.crops/<objectId>.jpg`, and the node's `thumbnailUrl` points at it, so the GLB stays the size of
its geometry (`src/shared/scan-crops.ts`; `tests/unit/node/crops_export.test.ts`). A GLB from before that carries
the crop as `thumbnailDataUrl`, which readers still take.

### Canonical inference prompt

The server and WebGPU paths share one structured-output prompt contract so both
return the same JSON shape:

```
You are a spatial object detector. Analyze this image and respond with
ONLY a JSON array. No other text. Format:
[{"label": "chair", "bbox": [x1,y1,x2,y2], "confidence": 0.92,
  "description": "wooden dining chair, brown"}]
Where bbox values are 0–1 normalized to image dimensions.
```

Vision models tuned for structured/OCR-style output (e.g. `moondream`,
LFM2.5-VL) follow this reliably; `server/prompt.ts` parses and validates the array.

### Splat trainers are a selectable backend, not a second job type

`splat-train` picks between Brush and Spirula Studio with one `SPLAT_BACKEND` ternary
(`server/main.ts:230-232`, `:3547-3549`) rather than gaining a `splat-train-spirula` job type.
Nothing downstream differs — both land `<base>.splat.ply` and `<base>.splat-train.manifest.json`,
and `splat-finish` / `splat-detect` consume those by name — so a second job type would have
duplicated the whole chain to change one argv list (ADR 0001). Backend choice becomes a
deployment variable instead of a code change, and the manifest's `tool` field carries which
driver produced an artifact so a later "why does this look different" is answerable.

Spirula is GPL-3.0 and this repo is not. The only coupling is process invocation — a
separately-downloaded prebuilt binary, argv in, files out, exactly as Brush and COLMAP are
already invoked. No Spirula source is vendored, adapted, or linked, and no binary is bundled
into the image. That boundary, the deferred licence review, and the facts that would change
the analysis are in [ADR 0007](adr/0007-splat-backends-are-selectable-and-a-rotation-only-sweep-is-not-a-reconstruction-capture.md);
do not re-derive them here. Brush stays the default until an A/B on our own data says otherwise.

### Reconstruction quality is measured, not assumed

Monocular SfM needs the camera to be in two different *places* to triangulate anything; a
rotation-only sweep leaves the rays collinear and the geometry degenerate (COLMAP's own name
for it is `PLANAR_OR_PANORAMIC`). Measured on this repo's own sessions: a translating
walkthrough registered **32 / 32** frames with 9362 points, while a near-in-place handheld
capture of the same room class registered **3 / 17** with a single triangulated point — and
*both* reported `status: "ok"`, because COLMAP ran every step and exited 0 in both.

`'ok'` was not the wrong value; the missing thing was never a status. So rather than widen the
status vocabulary to cover a claim nothing backs, `colmap-poses` attaches the measurement:
`quality.registrationRatio`, a derived `quality.degenerate` boolean, a `quality.status` reusing
`ScanReviewStatus` from `src/world/types.ts` (ADR 0001 — this repo already has a word for "how
usable is this capture"), `quality.reasons`, and `quality.thresholds` so a manifest explains
its own verdict. Defaults are a 0.6 registration ratio and a 100-point floor, both overridable;
the ratio is the load-bearing gate, because on a weak capture COLMAP's stochastic RANSAC
initialisation makes the point count irreproducible while the ratio stays low across re-runs
(`server/colmap/colmap_poses.ts:204-256`). The capture-side consequence — walk the camera,
don't spin it — is in the README under *Capture geometry*.

### Privacy & CI positioning

The on-device WebGPU path is **zero-data-exfiltration by design** — frames never
leave the phone — which matches Companion Intelligence's privacy-first stance.
The `.glb` output plus the raw detection JSON (`label`, `worldPos`,
`description`, `timestamp`) are intended to feed **Digital Memory**, where rooms
and objects become first-class entities in a personal database. The API server
can run on Companion Core hardware so the whole pipeline stays on infrastructure
the user owns.

---

## 7. Implementation Notes

Load-bearing engineering details worth preserving — the non-obvious fixes and
wire formats behind the components above.

### WebXR camera math

The stock WebXR fallback hardcoded a 60° vertical FOV, which distorted the pin
projection. The real values are extracted from the `XRView` projection matrix at
runtime:

$$\text{fovY} = 2 \cdot \arctan\!\left(\tfrac{1}{\text{projectionMatrix}[5]}\right) \cdot \tfrac{180}{\pi}
\qquad
\text{aspect} = \frac{\text{projectionMatrix}[5]}{\text{projectionMatrix}[0]}$$

### Hit-test through NDC centroids

Centroid hit-testing originally queried only the center viewer ray, so every
detection resolved to the middle of the frame. The resolver instead builds an
`XRRay` from the camera origin through the **normalized device coordinates** of
each VLM bounding-box centroid, requesting transient hit-test sources on the fly —
so each object resolves to its own surface.

### 8th Wall capture

8th Wall provides visual-inertial odometry in WASM. It performs native feature
mapping, populating the client-side voxel `PointCloud` from `reality.worldPoints`
at ~5 cm resolution. Camera frame bytes are pulled via `XR8.CameraPixelArray` and
compressed to JPEG for inference and keyframe streaming.

### Native libraries for ONNX

`INFERENCE_MODE=onnx` uses `onnxruntime-node`, a Node addon that loads native dynamic
libraries. Node loads it as it loads any addon: no flag is needed. (Under Deno, until wave 18,
it needed the `--allow-ffi` permission flag.)

### CORS matching

Allowed origins are the allowlist in `server/origin.ts`: `ALLOWED_ORIGIN_PREFIX`
(default `https://$TAILSCALE_HOSTNAME`, auto-detected from `tailscale status`),
`TAILSCALE_HOSTNAME` as an origin, `APP_BASE_URL`, and the origins of the three native
shells: `capacitor://localhost` (iOS), `https://localhost` (Android), and the desktop
app's `tauri://localhost`, `http://tauri.localhost` and `https://tauri.localhost`.
Localhost, private networks and the `100.64.0.0/10` CGNAT range are admitted only with
`ALLOW_DEV_ORIGINS=1`. Each entry matches whole, so `https://host` admits
`https://host:8443` and never `https://host.example.com`, and each shell origin is
accepted as it is, with no port or longer host. Vite answers no CORS of its own
(`server.cors: false` in `vite.config.ts`), so a page that calls the server through Vite's
proxy, in `vite` or `vite preview`, gets this answer (`tests/unit/node/wp-vite-cors.test.ts`).
`projects.json` is written atomically to survive concurrent client writes.

### WebRTC data-channel wire format

Beyond the message table in section 4, the `scan-spatial-events` channel encodes
camera **pose at 30 Hz as a `Float32[7]` array** (`[x, y, z, qx, qy, qz, qw]`),
streams incremental voxel points as they are captured, and pushes object upserts
(label, confidence, position, dimensions) to the viewer. The channel is
**bidirectional**: tag/label edits made in the desktop editor are transmitted
back to the phone and merged into its IndexedDB session.

### Desktop LOD

Dense point clouds drop frame rate, so the editor decimates far point clouds
(rendering every N-th vertex by camera distance) and uses `THREE.LOD` to swap
detailed meshes for bounding boxes past a distance threshold. Assets load
asynchronously so the main thread never blocks on a scan download (see also the
progressive LOD-first loading in section 4).

---

## 8. Project Roadmap

The full, phase-framed roadmap — what has shipped versus what is planned — lives
in **[`roadmap.md`](roadmap.md)**, which is the single owner of status and
timelines. In brief:

- **Shipped:** AR SLAM capture, engine-agnostic inference (ollama / onnx / mock),
  spatial resolver, IndexedDB + GLB export, the Companion Scan Editor (ENU
  multi-scan model, layers, measure, transform, progressive LOD), the scan
  optimization pipeline (quantization / Draco / LODs), keyframe streaming, the
  WebRTC live-geometry channel, the async world job queue, the splat toolbox
  (Brush training / OWLv2 detection / view / compress), video ingest,
  LingBot-Map reconstruction, the PWA + offline write queue, onboarding +
  accessibility, and the house-validation kit.
- **Near-term:** surface the capture-completion verdict on the phone, close the
  export loop, optional token auth, shared-world-link polish, loop-closure /
  drift correction, and the Open3D multi-scan align/merge worker.
- **Later:** semantic/vector search over worlds, multi-device collaboration,
  cloud sync, distributed job workers, and AR-glasses support.


---

## 9. Shortcomings & Mitigations

The following matrix documents the architectural limitations of the current design and details their respective near-term and long-term mitigations.

| Shortcoming | Impact | Near-Term Mitigation | Long-Term Mitigation |
|---|---|---|---|
| **CORS Origin Fragility** | A browser on a hostname that is not configured is refused. | Origins match the configured allowlist whole (`ALLOWED_ORIGIN_PREFIX`, `TAILSCALE_HOSTNAME`, `APP_BASE_URL`). Localhost and LAN addresses need `ALLOW_DEV_ORIGINS=1`. | Implement token-based authentication session handshakes. |
| **Silent Backend Failures** | Uncaught route crashes return a generic response or drop connection without logging details. | Register Hono's `app.onError` to log full stack traces, and add handler-entry logs (Done). | Integrate central logger service (Winston or pino, on Node). |
| **Newest Scan Race Condition** | `/process-scan` processes wrong file if uploads fail or occur out of order. | Implement `sessionId` matching in companion JSON files to lookup scans (Done). | Require explicit `scanId` parameter in API request payloads. |
| **SLAM Coordinate Drift** | Detections lose alignment over long scanning durations (>10 mins). | Advise user via HUD to return to the origin/loop closure points. | Integrate visual-inertial loop closure (ORB-SLAM / WebXR anchor APIs). |
| **Completion Verdict Hidden on Phone** | The quality verdict (`ready` / `needs-review` / `needs-rescan`) is computed but only surfaced in the editor — the phone user cannot tell if they have captured enough. | Surface `qualityMonitor.summary()` as a status chip plus a Done/Finish affordance (planned; see `product/UX_FLOW.md`). | Close the export loop with an in-app "Open Place in 3D" link. |
| **Placeholder Reconstruction Jobs** | Some job runners emit plan/placeholder artifacts unless the real worker is wired via env vars; the distinction is invisible to the user. | Runners report a "hint" when a worker is unset. | Surface planned-vs-real status per job in the editor; ship default workers. |
| **GLB File Size Overhead** | High point-cloud density leads to files exceeding 1 MB quickly. | Voxel downsample + KHR_mesh_quantization + guarded Draco in the optimization pipeline (Done). | KTX2 texture compression once textured reconstruction meshes arrive. |
| **No Authentication (default)** | With `WORLD_STRICT_AUTH` unset, anyone on the LAN/Tailnet can view or delete stored scans and worlds. | Namespace uploads behind generated session identifiers; opt-in `WORLD_STRICT_AUTH=1` role tokens. | Implement JWT-based auth gate on all state-modifying endpoints. |
