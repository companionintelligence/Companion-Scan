# Companion Scan Place-First Product Design

**Status:** current product contract. This document supersedes product-facing
uses of "world" as the top-level noun. `WorldProject` remains the compatible
internal scene and ENU-frame record until a storage migration is explicitly
scheduled.

[Compare Place and room layouts](DEVICE_PARITY.md) · [Phone and tablet examples](../ui-flow/README.md#phone-and-tablet) · [Selected Place tests](../../tests/mock-footprint-home.spec.ts)

## Product Promise

Companion Scan lets a person build a private, trustworthy spatial record of a
real place. They can capture it with AR, upload existing media, and return to a
desktop editor to inspect, align, process, share, and understand it over time.

Start with the selected Place. **Scan a room** opens capture there. The phone shell prefers its native AR runtime. Browser capture depends on the available engine. An upload adds existing media to the Place. **Companion Scan Editor** opens the saved workspace at `/editor`. [Home tests](../../tests/mock-footprint-home.spec.ts) · [Runtime selection](../../tests/unit/node/native_ar_runtime_select.test.ts) · [Editor opening](../../tests/mock-editor-opening.spec.ts)

Capture and upload never need to understand reconstruction tooling. The editor
is where a user decides how much processing to run and reviews its results.

## Canonical Vocabulary

| Term | Meaning | Durable identity |
| --- | --- | --- |
| **Place** | A site a user owns or manages: home, store, workshop, campus, or property. | `projectId` today; product alias `Place` |
| **Area** | A named part of a Place: building, floor, room, wing, zone, or outdoor region. Areas form a tree. | `areaId` |
| **Scan session** | One continuous AR capture or upload ingest event. | `sessionId` |
| **Scan segment** | A non-destructive frame/time range within a session. | planned durable record |
| **Scan** | The spatial/media output associated with a session or segment. | `scanId` |
| **Layer** | A typed, independently visible representation attached to a Scan. | layer manifest ID/type |
| **Thing** | A persistent physical object inferred from multiple observations. | `thingId` |
| **Observation** | One immutable sighting of a Thing or detection in a scan. | observation ID |

`Project` is the existing storage/API name for a Place. It is retained for
backward compatibility, not exposed as a competing user concept. Older
`Floor`/`Room` records are projected into the Area tree, so historical scans
do not need to be re-authored.

## Place Hierarchy

A building is one Place. A home or an office is a Building Place with one
metric frame, and its floors and rooms are Areas inside it. The scans of every
room then share that frame, and their Things are matched together
(`scanTakesPartInThingMatching` in `server/thing_match.ts`, covered by
`tests/unit/server/bypassed_scan_membership.test.ts`). The owner chose this
house model on 2026-11-29, which answers
[audit question Q1-6](../audits/2026-11-13-goal-readiness.md). The New Place
form already starts on Building ([ADR 0011](../adr/0011-frame-generations.md),
decision 9: `NEW_PLACE_DEFAULT_TYPE`, covered by
`tests/unit/node/wp-08s-frame-generations.test.ts`).

For example, a two-storey home is one Place, `Home`, with the Areas
`Ground Floor → Living Room`, `Ground Floor → Kitchen` and
`Upstairs → Bedroom`. An office across town is a second Building Place.

Places can still be linked into an optional cross-Place hierarchy. A Place
declares whether it represents a **Building**, **Floor**, or **Room**. A
Building only needs its name; a Floor adds a Building name; a Room adds both a
Floor and Building name. These text values autocomplete from earlier Place and
Area names, and automatically link to a matching prior Place when one exists.
The server rejects self-links, missing parents, cycles, and deletion of a Place
that still has linked children.

Use a Floor or Room Place only for a part of a building that needs its own
share boundary or owner, such as a tenant's floor in a shared office building.
Each linked Place keeps its own frame and scan workspace, and the link to its
parent is containment only. The two frames relate only through each Place's
georeference, whose accuracy floor is 3.5 m when it is typed or clicked on a
map (`ACCURACY_FLOORS` in `src/world/georef.ts`). The editor shows one Place at
a time, and Things are matched within one Place.

Use the Place hierarchy to connect independently managed workspaces; use Areas
to break one Place into scan regions such as a wing, floor, room, or outdoor
zone.

## Capture And Upload

1. The user chooses **Scan a Place** or **Upload Content from a Place**.
2. The next screen opens the Place picker; it is not a separate control on the
   landing screen.
3. GPS and recent history suggest Places. The user always confirms or creates
   the Place because consumer GPS is not reliable enough to auto-assign rooms.
4. The user optionally chooses or creates an Area.
5. Before AR opens, calibration checks that this device session can align to
   the Place frame. Upload follows equivalent post-ingest alignment.
6. Raw media, poses, hit points, and quality data are retained before inference
   or reconstruction begins.
7. The user can return to the editor immediately. Processing is asynchronous,
   additive, and never overwrites capture source material.

## Spatial Alignment Contract

Each Place has one metric local coordinate system: **right-handed, Y-up, meters**.
Placed on the map it is the scene of [ADR 0015](../adr/0015-scene-convention-and-georeference.md):
x east, y up, z south, so a local east, north, up offset is (E, U, -N). Its origin
is the landmark on the floor and its +Z is the landmark-to-heading-marker
direction. It is anchored to a geographic pose by the Place's georeference (the
origin's latitude and longitude, the true bearing of +Z, and optionally a height
with what it is measured from) once one is set, but indoor accuracy comes from
calibrated local references, not GPS.

- GPS, altitude, and compass provide a global suggestion and map anchor.
- A repeatable in-place calibration uses measured raycast reference points to
  calculate `sessionToProject` and a residual error.
- The UI shows calibration state: verified, provisional, or uncalibrated. It
  never implies one-foot precision when the residual does not support it.
- A user can refine a scan transform in the editor and save the correction as
  an append-only patch.
- Alignment jobs may refine a scan after capture, but retain raw AR pose and
  user transform as separate provenance.

The target for repeat captures is less than one foot (0.305 m) relative error
inside a calibrated Area. This is an acceptance target, not a promise based on
GPS alone.

## Editor Information Architecture

The editor route is `/editor`, branded **Companion Scan Editor**.

### Top Bar

- The current Place's name, which opens the list of places and the Place's settings.
- **Find a thing**, in every room.
- One line for what the server is making, or what didn't build. It isn't there when nothing is being made.
- **Undo**, while there is something to undo. Edits save themselves, so there is no Save. **Not saved** is there while a
  change hasn't reached the server.
- **Help** and, on a server with sign-in, **Account**.
- **Share**: a link to look, comment or edit, Companion Memory and the whole Place's files. The link to the scanner
  for this Place (it names the Place and, with sign-in on, holds no key) is under Add a room in the left panel. The
  owner link is not in the sheet. Capability links are scoped to the current Place. **Ask an AI** opens the setup page for
  the agent MCP server (`/agents.html`, [AGENT_MCP.md](../operations/AGENT_MCP.md)).
- From a link that can only look or comment: **Can look** or **Can comment** in place of Share. **Sign in** is where
  Account is if nobody has signed in. Whatever that person can't do is left out of the whole page, not greyed out.

### Tools

One row over the foot of the view: **Plan**, **Measure**, **Add a thing**, **Show** and **Recenter**. A strip over the
row says what to click next while one is on.

**Show** is the one place that decides what is drawn: outlines, 3D dots, a solid home, the 3D model or photo-real, a switch for each thing over
them, which scans and the rarer layers under **More layers**. A switch that can't do anything here is disabled and says why.

### Left Panel

The left panel is the way around the Place: its plan, then one list at a time.

- For the whole Place the lists are **Rooms**, **Things**, **Photos** and **Notes**.
- In a room they are **Things**, **Scans**, **Photos** and **Notes**, under the room's
  name, when it was scanned and what can be done with it.
- **Add a room**, at its foot, has the ways to scan one: a phone, files from this
  computer or a headset.

Places are in the menu under the Place's name. In a window of any size the panel
closes to a rail of its lists, and its edge drags to another width.

### Right Panel

The right panel is there while something is picked. It says what that is.

- **A thing**: its photo, what it is and when it was last seen, with Move, Rename and Remove.
- **A scan**: whether it is lined up, what can be made from it, its room, its files and, under
  Advanced, the engines and the queue.
- **A photo**: what is in it and where it was taken.
- **The place's settings**: its name, type and address, where it is on the map and the fixes a scan's
  walls suggest.

Move and Line up have the panel to themselves until Done or Cancel.

### Main View

The viewport renders only the current Place workspace. The map is a separate
GIS overlay used to choose Places; it renders above the 3D canvas, never under
tags or geometry. A geographic map is a 1:1 map projection tied to the Place
ENU origin, not a fake room-size texture placed under the scan.

### Right Panel

The right panel is closed until something is picked. It has the selected thing's or
scan's controls and follows four outcomes for the selected Scan:

1. **Prepare** indexes media, extracts layers, and checks alignment.
2. **Understand** runs semantic analysis and Thing correspondence.
3. **Reconstruct** produces a dense reconstruction and/or Gaussian splat from
   posed keyframes.
4. **Publish** syncs Place and Thing context to Companion Memory and prepares
   an export.

An advanced queue remains available for experts, but is subordinate to this
guided flow.

## Layer Contract

Layers are source-preserving and individually toggleable.

| Layer | Purpose |
| --- | --- |
| Camera trail | Ordered camera poses through a session. |
| Image frustums | Pyramids showing where captured images were taken. |
| Scanned images | RGB thumbnails/textures associated with posed keyframes. |
| Hit points | Raw or filtered SLAM feature points: the GLB's `point-cloud` node. No depth map is written into the GLB. |
| Ground planes | Detected floors and other planar surfaces. |
| Scanned objects | Source mesh or object geometry. |
| Things and tags | Detections, persistent Things, labels, and optional bounds. |
| Semantic masks | Per-pixel/panoptic outputs linked to source frames. |
| Reconstruction | Dense mesh/point cloud, Gaussian splat, and related sidecars. |

A trained Gaussian splat is a sidecar file beside the scan (`<base>.splat.ply`;
Splat finish adds `.compressed.ply` and `.sog`). The editor shows it through
**Show trained splat** under Splat tools (Advanced, on a scan's page), whose switch starts on (its box is ticked only over a splat that loaded and is
not covered by the scan's own Scan layers splat, since a scan shows one of the two), and
**Photo-real** in Show drives the same setting
(`tests/unit/node/wp-splat-panel-wiring.test.ts`,
`tests/unit/node/editor_tools.test.ts`). The manifest's splat row says the same:
`visibleByDefault` is true (`tests/unit/server/layers.test.ts`). It is never a
layer inside the GLB: the nodes the exporter writes are listed in
`tests/unit/node/glb_provenance.test.ts` (a kept LiDAR layer adds its own group,
`tests/unit/node/lidar_layer_glb.test.ts`), and none of them is a splat.

The manifest knows these layer types (`LAYER_ORDER`, `src/world/layers.ts`):
`points`, `mesh`, `floor`, `detections`, `labels`, `cameraPath`,
`cameraFrustums`, `rgbFrames`, `depth`, `semanticMasks`, `splat`, `splat4d` and
`anchor`. With no LiDAR layer it marks six as encoded in the GLB (`points`,
`mesh`, `floor`, `detections`, `labels`, `cameraPath`), and `depth`,
`semanticMasks` and `splat` start as reserved entries, with source `future` and
no count. A scan that kept the LiDAR layer has a seventh: its `depth` entry is in
the GLB, with source `glb` and a count (`tests/unit/server/layers.test.ts`). Show
has no switch for `semanticMasks`, because nothing draws them and one for LiDAR points
only in a Place with a scan that kept that layer
(`tests/unit/server/editor_layer_rows.test.ts`). New processors add a layer or
sidecar; they never replace raw capture.

## Processing Contract

Processing is reversible and provenance-rich:

1. Validate quality, media completeness, keyframes, and camera poses.
2. Align the scan to the Place frame.
3. Extract source layers and build a usable preview.
4. Run image understanding: panoptic segmentation, depth, pose, and object
   detection through the configured local vision provider.
5. Match observations to durable Things across scans.
6. Run LingBot-Map, photogrammetry, and/or Gaussian splatting.
7. Review outputs, publish approved layers, and export when needed.

SenseNova Vision, LingBot-Map, splat tools, and the local job queue are
processors. The editor must report input requirements, produced artifacts,
error state, and next action rather than exposing worker names alone.

## Sharing, Identity, And Companion Memory

Portal OIDC identifies the human in the editor. It is distinct from the service
connection that writes Place, Scan, Thing, and Observation records to Companion
Memory.

- **Viewer:** inspect the Place without changing it.
- **Commenter:** inspect and add review notes without altering source geometry
  or processing configuration.
- **Editor:** change Areas, scan placement, annotations, and processing.
- **Scanner:** capture into the scoped Place.
- **Owner:** manage sharing and destructive operations.

Share URLs include the current Place scope and capability token. They must not
open a broad, cross-Place scene by accident. Sync records retain Place, Area,
Scan, Thing, time, global geo anchor, local ENU pose, and source artifact
provenance so CI-server can resolve them in memory and GIS views.

## Implementation Rules

- Keep `WorldProject`, `projectId`, `floors`, and `rooms` readable while
  product copy transitions to Place and Areas.
- Add `areaId` alongside existing `floorId` and `roomId`; do not delete legacy
  fields from old sidecars.
- Treat session segmentation as non-destructive ranges of original media and
  poses. A segment can be reassigned or reprocessed without duplication.
- Store raw media, keyframes, poses, calibration result, and source-model
  versions before creating derived layers.
- Resolve Things from immutable observations. A Thing may move or disappear,
  but historical observations must not be rewritten.

## Delivery Checkpoints

| Checkpoint | Product outcome | State |
| --- | --- | --- |
| Place selection | Confirm a suggested/new Place before scan or upload | implemented flow, continue field validation |
| Area model | General Area hierarchy while preserving floors/rooms | compatibility model implemented |
| Calibration | Reference-based session alignment with visible confidence | implemented baseline, needs field tolerance validation |
| Guided processing | Prepare, Understand, Reconstruct, Publish | editor implementation in progress |
| Layer visibility | Independent spatial-view toggles | implemented baseline |
| Sharing | View, comment, edit, scanner, owner links | append-only review comments are available in the editor; the server enforces the commenter role |
| CI sync | Place/Thing/Observation records with provenance | memory-push foundation exists; entity schema integration remains |

## Related Documentation

- [UX and FTUE flow](UX_FLOW.md)
- [UI manual](UI_MANUAL.md)
- [Architecture](../architecture.md)
- [Places and Things implementation wave](../factory/08-places-and-things/README.md)
