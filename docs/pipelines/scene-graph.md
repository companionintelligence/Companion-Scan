# Review objects and attach overlays

Open a Place in the Scan viewer and choose **Things → Spatial authoring**. Select a numbered pin or a row in the list. If two monitors look alike, expand **Source observations** and use **Show frame**. Check the numbered box before confirming the object. If another scan already shows the same object, select its confirmed identity. Keep uncertain matches separate. The viewer checks the source bytes against the saved hash and clears the frame when the selection changes. See the [editor checks](../../tests/mock-spatial-editor.spec.ts).

1. Choose **Confirm object** or **Link to this object**. Use a short, recognizable name.
2. Under **State & history**, record what you observed. Use **Parts & relationships** to record an explicit connection and its basis. A nearby keyboard is a candidate, and proximity alone does not establish which computer it controls.
3. Enter “Put a floating dashboard above this monitor” or “Add a label \"West desk\" above this object”. Choose **Preview**, check the object number and choose **Save overlay**. A dashboard displays recorded state. Its values depend on the observations you supply.
4. Choose how to align the overlays for this WebXR session.

**Camera match.** Use an owner link and enable the [CPU RGB-D worker](visual-positioning.md). Select a confirmed object from a retained metric scan. Choose **Locate with scan (VPS)** and grant camera access. Aim at a textured part of that scan, tap once and shift sideways slowly. Scan receives two JPEGs, their intrinsics and the tracked camera poses. The viewer checks the reply against the request, tracking epoch, source scan, matrix, timestamps and latest graph version before showing an overlay. A tracking reset clears the result. Tap to retry. The camera must be the tracked WebXR camera. See [camera and reset checks](../../tests/mock-scene-vps.spec.ts) and [recorded pose checks](../../tests/unit/server/scan_tags.test.ts).

**Landmarks.** For a manual preview, choose two reviewed, fixed landmarks in the same metric scene at least a metre apart. Aim at their centres in order. A chair that can move is a poor reference. This mode requires hit testing and uses no camera query. The app keeps the two modes separate. See [mode selection tests](../../tests/mock-spatial-editor.spec.ts).

The editor recognizes a short list of placement phrases for dashboards, labels and notes. The command parser cannot run code. See [browser tests](../../tests/mock-spatial-editor.spec.ts), [headset tests](../../tests/mock-xr-world.spec.ts) and the [command grammar](../../src/viewer/scene-overlay.ts).

## Read and edit the same Place

Use a viewer credential to read `GET /worlds/:slug/scene-graph`. Filters include `id`, `scanId`, `label`, `relation` and `limit`. An ID lookup also returns nearby objects where distances are meaningful. Numbered pins can change across revisions. Store the returned object ID and follow the target ID after linking. The latest sighting determines the centre. The graph retains the source scan and object ID of every sighting. Hidden, deleted and ambiguous duplicate observations cannot serve as fresh evidence.

Use an editor credential for `POST` on the same path. Send the current `version` and `revision` as `expectedVersion` and `expectedRevision` with every operation. Refresh and inspect again on 409. A successful edit returns the new graph. Use the new values before issuing the next operation. The example assumes the ID exists and the current revision is 1.

```json
{
  "op": "annotate",
  "id": "<confirmed object id>",
  "kind": "dashboard",
  "title": "Monitor",
  "offset": { "x": 0, "y": 0.25, "z": 0 },
  "expectedVersion": "<current version>",
  "expectedRevision": 1
}
```

| Operation | Additional fields |
| --- | --- |
| `confirm` | Optional `label`. To link a candidate, also send the confirmed target's `thingId`. |
| `state` | `key`, `value` and optional `evidence`. Earlier sightings stay in history. |
| `relate` | `to`, `relation` and `evidence`. Reassert a changed relationship after checking it again. |
| `annotate` | `kind`, `title` and scene-axis `offset` in metres. |
| `remove` | Supply the relationship or annotation ID as `id`. |

The server rebuilds the geometry from current scan data and validates edits under the world lock. It rejects cycles, stale edits and transient sightings as persistent anchors. State and relationships can become stale when an object moves. An overlay follows the current object in its original frame. A different frame requires review. See [schema](../../src/world/scene-graph.ts), [graph tests](../../tests/unit/server/scene_graph.test.ts) and [HTTP tests](../../tests/unit/server/scan_tags.test.ts).

## Follow a tag into an output

| Consumer | What to check |
| --- | --- |
| Tagged scan and Place GLB | Inspect `node.extras.sceneNodeId`, `thingId` and `sceneState` after saving. Read `scene.extras.sceneGraph` for the version, relations and annotation offsets. Ignore stale records. Rebuild a saved Place export after edits. Earth coordinates require the geographic export option. [Round trip](../../tests/unit/server/scan_tags.test.ts) |
| Compass | Connect through **Imported → Connect Companion Scan**. Set the trusted HTTPS origin and Place slug. Supply a viewer token when required. The Scan origin allowlist must admit the Compass page. `?projection=compass` supplies reviewed current objects with Earth positions and overlay titles. Missing ellipsoid heights stay absent. Check placement uncertainty before using GPS for closely spaced objects. [Projection test](../../tests/unit/server/scan_tags.test.ts) |
| MCP | With `AGENT_MCP=1`, call `query_scene_graph` using the Place key. Search by label or ID. Review flags distinguish candidates. This tool omits geolocation fields, source photos, session IDs, free-form evidence, transient sightings and the text of overlays. It returns a state value only when it is true, false, a number or one of on, off, open, closed, yes, no, locked and unlocked. [SDK tests](../../tests/unit/server/agent_mcp_server.test.ts), [note tests](../../tests/unit/server/agent_mcp_scene_notes.test.ts) and [file tests](../../tests/unit/server/agent_mcp_routes.test.ts) |
| SenseNova | A result must pass the format checks for its task. Only an exact input filename and SHA-256 match links an observation's `frameContextJobs` to `scanTags.senseNovaFrames` on its scan root. Matching a frame does not validate a model's pose or change a label. [Artifact checks](../../tests/unit/server/sensenova_artifacts.test.ts) and [context test](../../tests/unit/server/scan_tags.test.ts) |

## Reproduce the desk example

Follow the [CPU replay instructions](visual-positioning.md) with the corresponding Grounded SAM 2 masks. Set `SCENE_GRAPH_REPLAY=1` and `SCAN_TAG_RESULTS` to a fresh output directory when running the held-out RGB-D test. It uses scripted choices for the two displays, desk, keyboard and chair on this fixture. It checks the source hash, Place and scan downloads, GeoJSON, projected Compass IDs and an MCP answer through the SDK. The anchor is synthetic. A return visit and surveyed landmarks are separate field tests.
