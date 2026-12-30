# Take a measured room into Pascal Editor

This is a local, optional file handoff for design review. The [export checks](../../tests/unit/server/pascal_handoff.test.ts) exercise a copied floor plan. The [MCP check](../../tests/support/check-pascal-scene.py) loads a copy in Pascal, changes one wall and undoes the edit. There is no sign-in to Pascal, hosted upload, automatic project update or write back to Scan.

## Review before exporting

1. In the web editor, select the scan and open **Floor plan → Check floor plan**. Use a single, closed metric plan in scan coordinates. Regenerate it after the scan changes. Check the scale against a known distance.
2. In **Wall height & saved revisions**, pick a wall. Use **Set height** to preview an alternative. A dashed outline marks the original dimensions. Check omitted openings in the source. Download the SVG for that wall or save a named revision file. Reopen the revision on the exact original plan. Changing a wall does not change the measured storey height.
3. In **Pascal Editor**, inspect every suggested fit. The default leaves these adjustments off. An optional fit projects an almost parallel opening onto its assigned wall when it lies beyond the IFC worker's 120 mm tolerance and within 150 mm. It can also trim a door that extends up to 30 mm below the wall. A fit is a proposal, never new evidence. Export both ways if uncertain.
4. Choose **Prepare Pascal scene**. Review missing or changed walls, mesh copies, inferred boundaries, verified openings and any omissions. Then choose **Download scene**. Retain the original plan, revision and IFC alongside it. Treat all of these files as private.
5. Load the scene with the local Pascal MCP server below. Check wall ends, axis, corners, floor datum, opening centres and vertical offsets before drawing. The wall view is an orthographic projection. It omits unsupported heights. Verify dimensions on site before ordering materials.

See [browser replay](../../tests/support/replay-pascal.mjs), [floor plan tests](../../tests/unit/server/floor_plan_review.test.ts) and [wall and opening checks](../../tests/unit/server/pascal_handoff.test.ts). Scan uses metres and Y up. Plan coordinates are X and negative Z. IFC uses Z up. Thickness is assumed at 100 mm for walls and 40 mm for panels. A wall centred on an assumed thickness can differ from its measured face by 50 mm. The converter checks length and endpoint displacement separately, restores opening centres in the host's local axis and copies the measured level height. A graph check cannot establish physical accuracy.

## Configure a development server

Install the normal Scan dependencies, use an existing Bun runtime and set up the IFC worker as described in [building geometry](scan-tags.md#building-geometry). An isolated Python environment with the pinned IfcOpenShell from [requirements](../../scripts/requirements-scan-tags.txt) and NumPy also works for this export. The review tests additionally use Shapely and ezdxf. From the repository root run

```sh
npm ci --prefix scripts/pascal --ignore-scripts --no-audit --no-fund
export SCAN_PASCAL_BUN="$(command -v bun)"
export SCAN_TAGS_PYTHON=/absolute/path/to/venv/bin/python
SCAN_PLAN_REVIEW_E2E=1 node --test tests/unit/server/pascal_handoff.test.ts tests/unit/server/floor_plan_review.test.ts tests/unit/server/floor_plan_scene.test.ts
```

Start the Scan service with those two environment variables. The default image includes the worker source. Enabling it also needs Bun, the locked worker dependencies and the IFC environment in the runtime image. With the worker disabled, use the existing export formats. The [review route](../../server/floor_plan_review.ts) uses the existing access controls and exact plan digest, and generates a temporary IFC. The [isolated worker](../../server/pascal_export.ts) accepts no remote service, project ID or user-selected executable. Install packages during setup. Conversion has a deadline and runs with Bun auto-install disabled.

## Replay and check a handoff

Use local simulator inputs only. The [two-browser exercise](../../tests/support/replay-pascal.mjs) uses a temporary Scan server and a new output directory. Each room needs `room.json` and `sess-meta-posed/keyframes.jsonl` in the simulator input tree, and `room.glb` under the matching room name in the [fused output](../../tests/support/replay-fused-depth.py). Use the same snapshot for both. Run from the Scan repository with Playwright Chromium and WebKit available.

```sh
node tests/support/replay-pascal.mjs "$ROOMS" "$FUSED" "$OUT"
tools="$(mktemp -d)"
npm install --prefix "$tools" --ignore-scripts --no-audit --no-fund @pascal-app/mcp@1.1.6
python3 tests/support/check-pascal-scene.py --mcp "$tools/node_modules/.bin/pascal-mcp" "$OUT"/*.pascal.json
```

The [MCP test](../../tests/support/check-pascal-scene.py) checks imported node IDs, opening hosts and positions, and verifies that a 100 mm change can be undone without modifying the source. Pascal can recompute inferred space separators on load. For a local stdio client use an isolated data directory and a copy of the chosen graph. Keep the MCP process separate from ordinary Scan question answering because it has design write tools.

```sh
sandbox="$(mktemp -d)"
cp "$OUT"/chromium-Bedroom.pascal.json "$sandbox/room.json"
PASCAL_DATA_DIR="$sandbox" bun --no-install "$tools/node_modules/.bin/pascal-mcp" --stdio --scene "$sandbox/room.json"
```

## Separate capture reference

The [optional adapter](../../scripts/pascal/reference.mjs) accepts a trusted metric, untextured Scan GLB from a single capture frame. It checks the point cloud, fused triangles and optional camera trajectory against Pascal's capture schemas. Use the matching pose file only when its provenance is known. Count and epoch checks cannot detect every mismatched file. Omit the final option to exclude motion. The result contains geometry, colours and optional relative movement. It can disclose a room layout. Keep it private.

```sh
bun --no-install scripts/pascal/reference.mjs "$FUSED/Bedroom/room.glb" "$OUT/Bedroom.reference.json" --same-scan-path "$INPUTS/Bedroom/first/keyframes.jsonl"
```

This descriptor requires a capture source consumer. Load the editable `.pascal.json` file with `--scene`. A visual reference overlay in the hosted Editor and registration to a second walk remain separate checks. See [Pascal IFC converter](https://github.com/pascalorg/editor/blob/main/packages/ifc-converter/README.md) and [Pascal MCP](https://github.com/pascalorg/editor/blob/main/packages/mcp/README.md).

## Comparing a published design

In Check floor plan, open the Pascal export section and choose **Compare with a public Pascal project**. Paste an existing public Pascal viewer link, then choose **Preview** to contact Pascal. The read-only frame sends no Scan room identifier, referral URL or model. It cannot publish a design or save changes. The [two-browser replay](../../tests/support/replay-pascal.mjs) uses an intercepted [Pascal viewer](https://editor.pascal.app/docs/developers/embedding) to check the link, request, ready signal and teardown. No public project is required to run it.

The [export regression](../../tests/unit/server/pascal_handoff.test.ts) keeps a distinct ID for each measured scene plane during private IFC conversion. Check nearby faces on site, particularly Office walls 3 and 7. The 100 mm bodies can overlap even when both source faces are real. The [replay](../../tests/support/replay-pascal.mjs) checks this warning, the source and editable wall counts, fallbacks and opening attachment. Standard IFC files are unchanged.

## Edit a copy locally

The optional [local editor](../../scripts/pascal-studio/app.jsx) is a dedicated desktop tool. Build it separately so ordinary mobile, headset and server packages do not include the editor or its optional dependencies. Use a supported Node release with npm.

```sh
npm ci --prefix scripts/pascal-studio --ignore-scripts
npm run build --prefix scripts/pascal-studio
npm run preview --prefix scripts/pascal-studio
```

Open the loopback address printed by Vite on a trusted computer. Use a fresh browser profile and a trusted Scan export. Select the downloaded scene to open the metric floor plan. Rename the level or adjust the design. Choose **Download edited copy** before closing the tab. Reopen the copy to continue. No cloud save or write-back to a survey is provided. The export audit describes the original handoff. It does not certify later changes.

The [local browser check](../../scripts/pascal-studio/check.cjs) opens a Scan plan, edits a level, tests the saved wall references and heights, and checks for outgoing requests. It needs a local Playwright Chromium install, an exported scene with a Wall 1, and a new output directory. The folder will contain a private screenshot and an edited copy.

```sh
node scripts/pascal-studio/check.cjs "$OUT/chromium-Office.pascal.json" "$OUT/local-review"
```

Keep this preview on loopback. Its content policy blocks remote resources. Online catalog, material and plugin features may be missing. Only local 2D plan editing was exercised. The public Pascal comparison above is independent of this editor.
