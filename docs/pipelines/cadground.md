# Review measured surfaces in CADground

1. Open the whole Place in the web editor with edit access. Show the scans to include and save pending edits.
2. In the Place menu choose **Prepare for CADground**. Select the scans, check the overhead preview and compare its X, Z and height spans with the room. Spans are axis-aligned bounds. A rotated room can have a larger span than its wall length.
3. Use **Plane OBJ** first if you want a separate design reference. Each triangulated plane is a separate face group in metres, with no assumed wall depth. Then **Save GLB** for the measured surfaces. Neither action changes the Place.
4. In a separate [CADground project](https://github.com/flatlogic/cadground/blob/70798f64579238852cae25a0122c22382b7f1ed6/README.md), open the GLB as **Scan**. Use metres, Y up and scale 1. Check a known physical length, such as the distance between two marks on the same wall, before relying on measurements. Import the OBJ as **Model** with the same origin. It is an editable starting surface for an external mesh editor. It contains no parametric solids.
5. Treat the two files as the same observation. For an independent fit test, use a separate visit or a separately measured design.

To check a separate draft, [compare the design](surface-fit.md#compare-a-draft) locally and preview a plane offset. Use the original Place frame and Y-up metre coordinates.

For a closed room envelope, [make a connected draft](surface-fit.md#make-a-connected-room-draft) instead. Use **draft-place.obj** with the aligned Place export. **draft-scan.obj** is local to one walk. The [optional importer replay](../../tests/support/room-draft-replay.mjs) checks shared OBJ corners, opposing edges, part counts and dimensions after adjusting each wall, floor and ceiling by ±50 mm. The [editor replay](../../tests/mock-editor-surface-fit.spec.ts) downloads two versions from each recorded simulator room. The first moves wall 1 out by 50 mm. The second also moves wall 2 out by 25 mm and lowers the ceiling by 20 mm, then undoes and redoes the last step. The importer replay checks both downloads against those edits. This measures file compatibility. Check physical accuracy separately.

## What leaves the editor

The [editor replay](../../tests/mock-editor-cadground.spec.ts) checks explicit selection, edit access, local file creation and exclusion of names. The files reveal the room layout. Review them before sharing with anyone, including a hosted agent. Copies include room meshes and triangulated planes even when their layers are off. They omit photos, GPS, scan names, labels and point clouds. An individual captured mesh can still include a person or private object as geometry.

[Geometry tests](../../tests/unit/node/cadground_mesh.test.ts) cover local metre coordinates, stale marks, manual moves, mixed tracking segments, invalid geometry and the separate drafting file. An unverified visit with matching marks is available alone. Combining visits requires a verified fit from at least three marks in the same current Place reference. Use at most 750,000 triangles per selection and 50,000 plane faces per OBJ.

## Check the file interchange

With a local Vite server running, set VITE_URL and run the following commands from the repository. The optional last check loads code from a trusted local copy of the compiled CADground 0.5.0 npm package with its Three dependency. It calls the actual Scan and Model importers on synthetic files. No CADground server or account is used.

```sh
node --test tests/unit/node/cadground_mesh.test.ts
node_modules/.bin/playwright test --project=chromium-mock mock-editor-cadground --output /tmp/scan-cad-import
node tests/support/cadground-import.mjs "$CADGROUND_PACKAGE" "$(dirname "$(find /tmp/scan-cad-import -name handoff.glb -print -quit)")"
```

The [import check](../../tests/support/cadground-import.mjs) expects a 4 × 3 × 2.5 metre room and a 4 × 3 metre floor with zero thickness in CADground's Z-up coordinates.

For all nine simulator reference rooms, append the simulator rooms directory, the RGB-D replay directory and a new output directory to the last command. The optional test uses recorded planes and synthetic single-visit registration. It compares the imported files with the source plane bounds and saves the results to `rooms.json`. This checks orientation and scale during interchange. Use held-out observations to evaluate reconstruction itself.
