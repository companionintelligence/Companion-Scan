# Wave 27 — Recognition provenance at capture

> **Label provenance.** Trace recognition evidence through [scan source fields](../../../tests/unit/server/scan_source_fields.test.ts) and [exported GLB provenance](../../../tests/unit/node/glb_provenance.test.ts).

Drafted as wave 23; renumbered 27 on rebasing onto main at `a65547f`, whose waves 21 to 24 are its own (wave 25's README).

Planned on 2026-12-08, split out of wave 25. Wave 25 links a tag to a photo geometrically, by projecting the thing's
position through each keyframe's pose and lens (`src/shared/frame-projection.ts`). That is right when the position and
the pose are right. It cannot say which photo the phone actually recognised the thing in, and it does not check that the
photo and the thing are in the same tracking epoch. This wave records that link at capture. First, it puts one tag
menu, with the same groups, on every scanner and in the server editor (0004).

## What is true today (2026-12-08)

| Fact | Where |
| --- | --- |
| A detection carries the model's normalised 2D `bbox` and `captureIndex`, the phone's own counter, into the sidecar. It does not say which keyframe (`kf-NNNNN`) the box is in, or which tracking epoch. | `WorldDetection` (`src/spatial/resolver.ts`), `src/export/gltf.ts` |
| Keyframes record their epoch. A reader that places frames together uses one epoch's. | `src/shared/keyframe-epoch.ts`, `src/ar/frame-epoch.ts` |
| `framesSeeing` ranks every frame by projection and ignores epochs. | `src/shared/frame-projection.ts` |
| The phone's Tag sheet and the headset's panel offer `LABEL_CHOICES` (labels only); the editor offers the same labels and, separately, Memory's 30 categories. No scanner offers a category. | `src/ui/add-tag.ts`, `src/ar/xr-session-panel.ts`, `src/viewer/xr-world-model.ts`, `src/shared/thing-categories.ts` |
| The scanner never hears about an edit made in the server editor, and will not: edits live with the past scans saved on the server. | the owner's decision 3 (2026-12-08) |

## Tickets

| # | Ticket | Needs | Status |
|---|---|---|---|
| 0001 | [A detection records the keyframe, box and epoch it was seen in](0001-detection-provenance.md) | — | planned |
| 0002 | [Photo markers use the recorded box, with projection as the fallback](0002-markers-from-provenance.md) | 0001 | planned |
| 0003 | [An epoch filter in `framesSeeing`](0003-epoch-filter.md) | — | planned |
| 0004 | [One tag menu everywhere: every scanner and the server editor, the same groups](0004-one-tag-menu-everywhere.md) | `26-memory-contract/0004` for the six shown first | merged 2026-12-10 in #375; phone and headset runs outstanding |
| — | ~~0005 Tag edits go back to the phone~~ | — | withdrawn: decision 3 is no (2026-12-08) |

## Order

0004 first: it is the owner's decision for every tag UI, and the scanners' tag UIs are the ones it changes. Then 0001
and 0003 in parallel: 0001 touches the capture and the sidecar, and 0003 touches a shared module. 0002 needs 0001.

## The owner's decisions this wave carries

- **One menu (2026-12-08):** "All the edit tag on all device scanners and in the server tagged object list should all
  use the same menu with the same groups" (0004).
- **Decision 3 (2026-12-08): edits don't go back to the phone.** In the owner's words: "Edits don't go back to the
  phone - they exist in past scans saved in the server." An earlier draft said yes; its ticket, 0005, is withdrawn.

## Atlas

A wave card. Diffs are planned on the `FrameObservation` row (an epoch filter) and on the detection provenance in the
"GLB scan export" card (keyframe id, epoch). The atlas has no card for the tag UIs, so 0004's diff is on the
`WorldDetection` row, where a tag's label and its `category` fact live.

## Test plan

- 0001: a detection captured in keyframe 7 of epoch 2 carries `keyframeId`, `bbox` and `epoch` into the sidecar. An old
  sidecar without them still reads.
- 0002: a marker sits on the recorded box's centre. A detection without one falls back to the projection. A box from a
  frame of another epoch is not used.
- 0003: projection fixtures across epochs. A frame from another epoch is not offered as a view of a thing placed in this
  one, and a record with no epoch is in epoch 0.
- 0004: every surface's options come from one `TAG_MENU`; a tag set on the scanner page arrives with `facts.category` in
  Memory's spelling, and the editor shows the same groups in the same order.
