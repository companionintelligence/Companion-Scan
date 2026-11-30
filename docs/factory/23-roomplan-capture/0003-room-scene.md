# 0003 — Room scene from RoomPlan

> **Type:** Frontend
> **Wave:** 23-roomplan-capture
> **Branch:** `feat/roomplan-scene`
> **Commit style:** `feat(roomplan): summary`
> **Design:** [wave README](README.md)
> **Dependencies:** 0002 (types and events); 0001 (surface axes).

## Goal

The native provider turns RoomPlan's room into the scan's room scene, so floor plans, Things and the editor use it, and
the finished room is in the scan that Stop saves.

## Non-goals

- No server change (0004 and 0005) and no guidance or outline (0006).
- No new scene type, Thing type or storage.

## Pinned conventions

- [ADR 0001](../../adr/0001-reuse-existing-domain-model.md): extends `NativeScene` (`src/ar/native-scene.ts`),
  `SceneSource`, `ScenePlane` and `SceneVolume`. Object volumes become Things through the existing
  `src/scene/scene-objects.ts`.
- `SceneSource` gains `'roomplan'` (`src/world/manifests.ts`).
- `ScenePlane` and `SceneVolume` gain optional `confidence?: 'high' | 'medium' | 'low'` (`src/world/types.ts`).
- Surface to plane: `wall`, `door`, `window` and `floor` keep their names as `semanticLabel`; `opening` is
  `semanticLabel: 'door'` with `rawSemanticLabel: 'opening'` (the mapping `src/shared/scene-labels.ts` already uses).
  `rawSemanticLabel` is otherwise the kind.
- Pose: a `ScenePlane`'s local +Y is the normal. With the axes 0001 confirms (width x, height y, normal z), the plane
  rotation is the surface rotation followed by a local rotation of +90° about x, and the corners are
  (x, z) = (±width/2, ∓height/2), or RoomPlan's corners moved into that frame.
- Object to volume: `center`, `rotation` and `size` as sent; `semanticLabel` from `normalizeSceneLabel`, with
  `washerDryer` sent as `washer dryer`. Add `'washer dryer': 'appliance'` and `'television': 'tv'` to the label table.
- Merge: while the latest room has at least one wall, `snapshot()` gives the room's planes plus ARKit planes labelled
  `ceiling`, the room's volumes, and `source: 'roomplan'`; `floorY` is the room floor's height when it has one. Without a
  wall, ARKit's planes as today. A stopped room (`roomStopped`) keeps what it had. `clear()` drops the room.
  Surfaces and objects carry the epoch of the event's frame, as planes do.
- `ARProvider` gains optional `finishRoom?(): Promise<void>` and `startRoom?(): Promise<void>`. `NativeARProvider`
  calls the plugin and records the final room in `NativeScene`.
- `src/main.ts`: Stop awaits `provider.finishRoom?.()` before the export in `createScanHost`'s `exportScan`. If the save
  fails and the scan is kept open, it calls `provider.startRoom?.()`.
- Setting: `ROOM_MODEL_KEY = 'companion-scan-room-model'` in `src/shared/storage-keys.ts`, on unless the stored value is
  `'off'`, read and written like `AUTO_CAPTURE_KEY`. A **Room model** row beside auto-capture under More in
  `index.html`, shown only when the plugin reports `roomPlan`. A change applies from the next scan start.

## Before implementation

- `src/ar/native-scene.ts`, `src/ar/native.ts` (the planes wiring), `src/ar/provider.ts` (`SceneCapability`).
- `src/scene/scene-objects.ts` and `volumesStillInScan` in `src/export/gltf.ts`.
- `src/ar/reanchor-host.ts` (`finishScan`) and the Stop handler in `src/main.ts`.

## Open questions & answers

- Q: Should ARKit table planes stay beside RoomPlan's table volumes? — A: no, volumes replace them (proposed
  2026-11-29).
- Q: Should low-confidence surfaces be dropped? — A: no, keep them with their confidence (proposed 2026-11-29).

## Files impacted

New: none.
Changed: `src/ar/native-scene.ts`, `src/ar/native.ts`, `src/ar/provider.ts`, `src/world/types.ts`,
`src/world/manifests.ts`, `src/shared/scene-labels.ts`, `src/shared/storage-keys.ts`, `src/main.ts`, `index.html`,
`tests/unit/node/native_scene.test.ts`, `tests/unit/node/scene_labels.test.ts`,
`tests/unit/node/native_provider.test.ts`.

## Schema required

`SceneSource` value `'roomplan'`; optional `confidence` on `ScenePlane` and `SceneVolume`. Both extend existing types.

## Definition of Done

- [ ] A room event gives planes and volumes as pinned; ARKit ceiling planes remain.
- [ ] Object volumes appear as Things and camera sightings merge into them.
- [ ] A saved scan carries the finished room.

## Tests

Use a synthetic 4 m × 3 m room (four walls, a door, a window, an opening, a floor, a sofa and a washer dryer).

- [ ] Each wall's plane normal points into the room and its outline matches its size.
- [ ] Labels, raw labels, confidence and `source` are as pinned.
- [ ] With walls: ARKit wall planes are gone and a ceiling plane remains. Without walls: ARKit planes only.
- [ ] `clear()` drops the room.
- [ ] Stop calls `finishRoom` before the export; a kept-open scan calls `startRoom`.

```
npx tsc --noEmit
npm run typecheck:tests
npm run test:native-ar
npm run test:native-provider
npm run test:scene-labels
```

## Acceptance Criteria

- [ ] On a LiDAR iPhone, a scanned room saves a floor plan whose walls, door and window come from RoomPlan.
- [ ] With **Room model** off, the scan is as it was before this ticket.

## Risks / potential issues

- **Risk:** a wrong axis gives mirrored or flat walls. **Mitigation:** the normal-direction test, and 0001's axes.
- **Risk:** `finishRoom` delays Stop. **Mitigation:** the plugin's 15 s limit; the export goes ahead with the live room.

## Subtasks

1. [ ] Types and labels.
2. [ ] Conversion and merge in `NativeScene`, with tests.
3. [ ] Provider methods and the Stop flow.
4. [ ] The setting and its row.
