# Inspect two visits from the same viewpoint

Use the [local reconstruction guide](video-room.md) to make a separate framed proposal from each visit. Keep the output outside your checkout. Use a wide view with fixed features in common as visit B. If visit A consists of two separate sections, compare each to the same B. A and B describe your file choices. They do not establish chronological order.

## Prepare the files

1. For more texture-backed surfaces, try the [dense reconstruction option](dense-room.md). Compare the results on held-out views before choosing a proposal.
2. Optionally [draw and check furniture outlines](room-segmentation.md). Use each resulting GLB with its matching segment report.
3. [Align the chosen originals](visit-alignment.md). Repeat for a second A section if needed. Use the original GLBs that went into alignment, never the already transformed copy. Regenerate the reports if you change the inputs.

## Inspect the fit

In **Room proposal**, choose **Compare aligned visits**. Select the two original GLBs and their accepted alignment report in one operation. You can include the matching segment reports and a second section of A with its own alignment to B. To simplify selection, put the files together in a private folder and give each a distinct name. The [bundle tests](../../tests/unit/node/visit_comparison.test.ts) cover file fingerprints, proper rotations, overlap, held-out evidence, section pairing and label consistency. Matching files do not prove that the source is trustworthy or the fit is correct.

- Pick a section. The [initial framing check](../../tests/unit/node/visit_framing.test.ts) favors the source camera with useful coverage on both sides of the divider. Use **Camera A** or **Camera B** to choose the viewpoint. Orbit, pan or zoom. **Fit both** gives an overview.
- Use **Split** to check fixed edges on either side of the handle. The arrow keys also work when the handle has focus. **Visit A** and **Visit B** keep the same camera. **Together** overlays only the selected pair. Near-coincident surfaces can flicker.
- Check how many independent held-out matches agreed. The viewer flags agreement below half. Residuals are relative to model span. Gaps, doubled edges and shifted labels can all come from bad registration or occlusion. A furniture category can cover a fragment or several objects. Verify identity and motion in the source frames.
- On a compatible secure WebXR origin, choose **VR** for a tabletop review. Use controller select to switch visits. Exit to restore the flat view. This view has no real-world anchor or verified physical scale.

The [viewer checks](../../tests/mock-room-compare.spec.ts) exercise imports, section switching, the slider, viewport sizes, closing and offline use. The [rendering code](../../src/viewer/proposal/compare-stage.ts) applies the transform for display. It leaves source files alone.

## Pin a miniature in your space

Use the hosted comparison with a secure connection on an AR headset. The [browser test](../../tests/mock-room-compare.spec.ts) covers selecting a point, reopening the same comparison, switching visits and removing a device pin in emulated WebXR.

1. Choose a section. If **AR miniature** is available, optionally check **Remember on this headset**. Leave it unchecked for one session. Choose **Place in AR** and grant the requested headset permissions.
2. Aim by looking at an open spot. Select once to pin the floating model and again to switch visits. Wait for **Saved pin** before exiting if you want to come back. **Session only** means the headset could not retain it or you chose temporary placement. If tracking drops the miniature disappears until the anchor is located again.
3. On the same browser profile, reopen the same models and transforms. Choose **Restore in AR**. To remove the pin, choose **Forget pin** and confirm. This may briefly open AR. Retry if the runtime refuses removal.

The placement is for a miniature. It gives no room scale or physical furniture position. A saved pin uses a runtime handle and a local identifier derived from the active profile boundary, the exact model bytes and their transforms. It is separate from Memory room marks. Anyone with access to the same browser profile, active scope and files may restore it. The [state tests](../../tests/unit/node/compare_pin.test.ts) cover mismatches, tracking loss, refusal and late account changes. On a browser without the necessary capabilities keep using the flat comparison or VR.

## Package an offline review

Run this from the repository root with dependencies installed. Choose a fresh output path. Append optional segment reports or another original GLB and its alignment to the command.

```sh
node scripts/room-editor.mjs --compare "$HOME/Compare.html" \
  "$HOME/first/room.glb" "$HOME/second/room.glb" "$HOME/comparison/alignment.json"
```

Open the HTML directly in a WebGL browser. Keep it private. The file contains the room geometry and textures. It does not require a server and has no immersive mode. Use the [single room editor](../product/ROOM_PROPOSALS.md) for edits and export a copy. The [offline test](../../tests/mock-room-compare.spec.ts) checks refusal to replace a file, report filtering and startup without a network connection.

See [Room appearance](room-appearance.md) for the optional surface splat preview.
