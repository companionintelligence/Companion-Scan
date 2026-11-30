> **Type:** Backend and Refactor
> **Wave:** 21-spatial-map-agent-tools
> **Branch:** `feat/agent-map-image`
> **Commit style:** `feat(agent-mcp): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** 0003

## Goal

Let an agent look at a Place from above.

- `get_map_image` draws a frame of the spatial map as a PNG, with the same drawing the editor's schematic map makes:
  walls, floors, doors, windows, raised surfaces and objects with their footprints.
- The spatial map is also offered as an MCP resource, for clients that read resources rather than call tools.

## Non-goals

- Do not change what the editor's map draws, or how. The editor keeps its own scan-graph reader (`scanMapData`).
- Do not send camera pixels. This is a drawing, not a photo.
- Do not draw routes, free space or grids yet. A later ticket may add a layer once 0009 and 0011 exist.
- Do not add a setting. Do not tie the image to `AGENT_MCP_PHOTOS` (see the Open questions).
- Do not add a route, a file or a cache. The image is drawn per request.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies, and there is one drawing.
  - `buildSchematicMap` and `schematicMapSvg` move from `src/viewer/schematic-map.ts` to `src/shared/schematic-map.ts`,
    together with the types and view helpers they use: `SchematicScanInput`, `ScanMapData`, `MapPlane`, `MapObject`,
    `SchematicMap`, `MapMarker`, `MapSegment`, `MapPolygon`, `MapScan`, `SchematicView`, `viewToFit` and
    `scaleBarMeters`.
  - The viewer file keeps `scanMapData`, which reads a three.js graph, and the pointer helpers (`objectAt`,
    `scanForPoint`, `scanPointAt`, `planPointAtPixel`, `zoomView`, `panView`). It re-exports everything that moved.
  - `escapeHtml`, the editor's one HTML escape (FN-086), moves from `src/viewer/html.ts` to `src/shared/html.ts`.
    `src/viewer/html.ts` re-exports it, so the escape is still in one place.
  - No new map type. The server builds the same `SchematicScanInput` the editor builds.
  - Searched first: `src/viewer/map-panel.ts` (it shows the SVG), `src/viewer/floor-plan-layer.ts`, and the floor-plan
    SVG the job writes (`<base>.floor-plan.svg`). That SVG is one scan in its own frame, so it cannot draw a Place frame
    of several scans.
- **Module.** `server/agent_mcp/map_image.ts`:
  - `frameMapInputs(frame, scans)` returns `SchematicScanInput[]`. There is one input per scan in the frame:
    - `data.planes` comes from the sidecar's `sceneGraph.planes`, with `kind` mapped from `semanticLabel` as
      `scanMapData` maps a node's tag;
    - `data.objects` is empty;
    - `plan` is `readFloorPlanFile(input.planFile)`;
    - `toMap` is the scan's `localToWorld` in the Place frame, and absent in a scan frame.

    One more input, with `scanId: 'objects'` and no `toMap`, carries the frame's Things as `MapObject`s:
    - `id` is the `thingId`, and `label` the label;
    - `factsLine` is the name;
    - `position` is the box centre, else the position;
    - `box` is the eight corners of the `LevelBox`;
    - `measured` is `isMeasuredBasis`.

    So each Thing is drawn once, as the merged object the counts use.
  - `mapImage(frame, scans, options)` returns `{ png: Buffer; widthPx; heightPx; legend }`. It draws with
    `schematicMapSvg(buildSchematicMap(inputs), view)`, where `view` is `viewToFit(bounds, 1024, 768)` at
    `MAP_IMAGE_WIDTH_PX = 1024` by `MAP_IMAGE_HEIGHT_PX = 768`. It rasterises with
    `sharp(Buffer.from(svg)).png({ compressionLevel: 9 })`. sharp 0.35.5 reads SVG; it is checked on this PC.
- **Cut before drawing.** Text in a PNG cannot be redacted afterwards. So the frame's room names, Thing labels and names
  go through `source.redact(..., [world])` first, and the SVG is drawn from the cut copy. A failure to cut is a
  refusal, as in `answer()`.
- **The tool.** `get_map_image(place, frame?)`, with `READ_ONLY`. Its content is two items:
  - `{ type: 'image', mimeType: 'image/png', data }`;
  - a text legend, cut through `answer()`'s path. The legend gives the frame, its units, the scale bar's length with
    its units, each room's name or "walked area", the object count, the counts of measured and estimated boxes, and
    the map's `notes`.

  The legend also lists every label drawn, because the server may have no fonts and the image may then show markers
  without words.
- **The resource.**
  - It is registered with `ResourceTemplate('companion-scan://places/{place}/spatial-map', { list })`, with title
    "Spatial map" and `mimeType: 'application/json'`.
  - `list` enumerates `source.places()`, one entry per Place.
  - A read returns the same object `get_spatial_map` returns, with all frames, cut through `source.redact`.
  - A cut that fails throws, so the client gets an error and no content.
  - The URI holds the Place key (`shareSlug`), which `list_places` already gives. It holds no host, and no token.
- **Docs.** The `docs/operations/AGENT_MCP.md` tools table gains `get_map_image`. A new line says the resource exists
  and that Claude Code can attach it with `@`. "What an agent's model can see" adds the map drawing.

## Before implementation

- `src/viewer/schematic-map.ts`, all of it, with `src/viewer/map-panel.ts` and `tests/unit/node/wp-map-schematic.test.ts`.
- `tests/mock-editor-map.spec.ts`: the editor's map spec, which must behave as before.
- The MCP SDK's `registerResource` and `ResourceTemplate`, in `node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.d.ts`.
- 0003's `SpatialFrame`, `ScanInput.planFile` and `LevelBox`.
- `server/agent_mcp/mcp_server.ts`, for `answer()` and the `get_scan_photo` image content.

## Open questions & answers

- Q: Should `get_map_image` need `AGENT_MCP_PHOTOS=1`? — A (proposed): no. It holds no camera pixels, and its geometry
  and labels are the ones `get_spatial_map` already sends as text. Owner to confirm (wave README, decision 2).
- Q: Should text be drawn at all, given font trouble on servers? — A (proposed): yes, as the editor draws it. The legend
  carries every label too, so an image without words loses nothing.
- Q: Do agents read MCP resources? — A (proposed): Claude Code does, through `@` mentions. Others may not, which is why
  the same data is also a tool (0003). The resource costs one registration.

## Files impacted

- New:
  - `src/shared/schematic-map.ts`, `src/shared/html.ts`;
  - `server/agent_mcp/map_image.ts`;
  - `tests/unit/server/agent_mcp_map_image.test.ts`.
- Changed:
  - `src/viewer/schematic-map.ts`, `src/viewer/html.ts` (move and re-export);
  - `server/agent_mcp/mcp_server.ts`, `tests/unit/server/agent_mcp_server.test.ts`;
  - `docs/operations/AGENT_MCP.md`, `docs/factory/atlas.html`.

## Schema required

None stored. One answer type:

```ts
export interface MapImage {
  png: Buffer
  widthPx: number
  heightPx: number
  legend: {
    frame: string
    units: MapUnits
    scaleBar: { value: number; units: MapUnits; feet?: number }
    rooms: string[]
    objects: number
    measuredBoxes: number
    estimatedBoxes: number
    labels: string[]
    notes: string[]
  }
}
export const MAP_IMAGE_WIDTH_PX = 1024
export const MAP_IMAGE_HEIGHT_PX = 768
```

## Definition of Done

- [ ] `get_map_image` returns a PNG of the fixture flat, with both rooms, the door, the desk surface and the objects.
- [ ] A label holding a stored street address is cut before drawing. The SVG the PNG was drawn from does not contain
  it.
- [ ] The spatial map resource lists one entry per Place, and a read returns the cut map.
- [ ] The editor's schematic map and its tests behave exactly as before.

## Tests

- [ ] `agent_mcp_map_image`: `frameMapInputs` for a Place frame of two placed scans, with each scan's `toMap`
  applied and each Thing drawn once.
- [ ] The SVG has a wall segment, a door segment and a dashed estimated footprint.
- [ ] A redacted label is absent from the SVG text.
- [ ] The PNG starts with the PNG signature and is 1024 by 768.
- [ ] A frame with nothing to draw gives a refusal, not an empty image.
- [ ] `agent_mcp_server`: `get_map_image` is listed as read-only, and returns an image item and a text item.
- [ ] The resource list and read, and a read for a Place the key does not open, which errors.
- [ ] `tests/unit/node/wp-map-schematic.test.ts` passes unchanged, and so does the editor map spec.

```
npm run typecheck:server && npx tsc --noEmit
node --test --test-concurrency=1 tests/unit/server/agent_mcp_*.test.ts
npm run test:wave
npm start   # then, with test-data present:
npx playwright test --project=chromium-mock mock-editor-map
```

## Acceptance Criteria

- [ ] Given the fixture flat, when Claude Code calls `get_map_image`, then it shows a top-down plan an agent can
  describe: two rooms, a door between them, a sofa and a desk.
- [ ] Given a server with no fonts installed, then the tool still returns a PNG and a legend that names every object.

## Risks / potential issues

- **Risk:** the move changes what the editor draws. — **Mitigation:** a move with re-exports and no code edits, and
  both the schematic node test and the editor's map spec run.
- **Risk:** librsvg on the server lacks fonts, or renders a different font. — **Mitigation:** the legend carries every
  label, and the test checks only the PNG's signature and size.
- **Risk:** a drawing reveals a home's layout to the agent's model provider. — **Mitigation:** the same layout already
  goes as text from `get_spatial_map`, and PRIVACY.md names it (0003). Owner's decision 2.
- **Risk:** a large Place gives a crowded image. — **Mitigation:** one frame per call, and 0003's object cap.

## Subtasks

1. [ ] Move the drawing and `escapeHtml` to `src/shared/` with re-exports. Run the viewer tests.
2. [ ] `frameMapInputs`, `mapImage` and their tests.
3. [ ] The `get_map_image` tool.
4. [ ] The spatial map resource.
5. [ ] Docs and atlas.
