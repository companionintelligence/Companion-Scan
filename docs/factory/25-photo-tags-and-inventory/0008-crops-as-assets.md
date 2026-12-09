> **Type:** Frontend + Backend
> **Wave:** 25-photo-tags-and-inventory
> **Branch:** `fix/crops-as-assets`
> **Commit style:** `fix(export): summary`
> **Design:** this ticket is the spec
> **Dependencies:** None

## Goal

A detection's photo crop is a file beside the scan, referenced from the GLB, not a data URL inside the GLB's node
extras, so a scan's GLB stays the size of its geometry.

## Non-goals

- Do not move provenance extras off the glTF nodes (the `server/pipeline.ts` header keeps them there).
- Do not rewrite stored GLBs; old ones keep their data URLs and stay readable.

## Pinned conventions

- **ADR 0001:** the crop travels as the existing multipart upload's extra part (the keyframe route's pattern), stored
  under the scan's base name (`<base>.crops/<objectId>.jpg`), served beside `/scans/`; the node extra becomes
  `thumbnailUrl` next to the existing `thumbnailDataUrl` (`src/export/gltf.ts`), which readers keep accepting.
- Measured before planning: one autosave went from 901 KB to 87 KB once thumbnails were stripped (earlier session).
- The upload route is in `server/main.ts`, covered by the `world-hand-over` spec: `npm run spec:world` must pass.

## Open questions & answers

- Q: The editor's object picture reads `thumbnailDataUrl` (`objectPicture`, `src/viewer/viewer.ts`). — A: it reads
  `thumbnailUrl` first, then the data URL.
- Q: What does `thumbnailUrl` hold, when the scanner cannot know the name the server will store the scan under? — A
  (built): `<stem>.crops/<objectId>.jpg`, relative to the GLB as glTF resolves a URI. The scanner writes it under the
  name it sends; the server rewrites it to the stored name when it claims the file (`glbWithCropsAt`), and takes out a
  reference whose crop did not arrive, so every `thumbnailUrl` in a stored GLB names a file that is there. The rest of
  the file, its binary chunk included, is kept byte for byte.

## Built (2026-12-08)

- `src/shared/scan-crops.ts`: the names, read by all three sides (ADR 0001: one definition).
- `src/export/gltf.ts`: each JPEG crop is a `crop:<objectId>` part of the upload; the node extra is `thumbnailUrl`.
- `server/scan_crops.ts`: reads the parts (a JPEG of at most 512 KB, at most 512 per scan; a refused crop never refuses
  the scan) and rewrites the GLB's references. `server/world/scan_store.ts` writes the crops before the `.glb` appears
  and removes them if it never does. `GET /scans/<stem>.crops/<objectId>.jpg` serves one.
- A crop is cut from a camera frame, so it goes with its scan: `DELETE /scans/:filename` and the delete-all sweep take
  the `.crops/` folder (`server/scan_deletion.ts`; `docs/operations/PRIVACY.md` says so).
- `objectPicture` fetches the crop file, then falls back to the data URL, then to a render.
- One consequence: the copy a phone downloads (`download: true`) has references and no crops. It had its crops inside
  before. The server's copy is whole.

## Files impacted

- Changed: `src/export/gltf.ts`, the upload route in `server/main.ts`, `src/viewer/viewer.ts` (`objectPicture`)

## Schema required

Node extra `thumbnailUrl?: string` beside `thumbnailDataUrl`.

## Definition of Done

- [x] New GLBs carry no data URL. [x] Old GLBs still show their crops.

## Tests

- [x] Export test: no `data:` in node extras (`tests/unit/node/crops_export.test.ts`, `npm run test:crops`).
- [x] Editor reads both shapes (`tests/mock-photo-tags.spec.ts`: Fill with AI sends the crop file, then an older
  scan's data URL).
- [x] Server: the parts, the rewrite, the store's order, the route, and deletion of one scan and of every scan
  (`tests/unit/server/scan_crops.test.ts`).

```
npm run test:server && npm run test:store && npm run test:crops && npm run spec:world
```

## Acceptance Criteria

- [ ] An autosave of a scan with detections is within 10% of its geometry's size. Shown by the export test (30 KB of
  crops add under 200 bytes to the GLB); not yet on a phone's real autosave.

## Risks / potential issues

- **Risk:** an offline-queued upload (the service worker queue) holds the GLB without its crops. — **Mitigation:** the
  crops go in the same multipart body the queue already stores.

## Subtasks

1. [x] Export. 2. [x] Upload route. 3. [x] Reader. 4. [x] Tests.
