# Room packages

In the private editor open a saved walk, choose **3D room**, then **Cutaway** for an overhead view or **Room package** to download a ZIP. The export uses the original tracked room, so return from comparisons and surface points first. The [package tests](../../tests/unit/node/room_package.test.ts) cover the following contract.

- Use one textured capture with a measured floor contour, a level ceiling and an explicit tracking segment. The manifest records whether scale is metric or estimated. A tape measurement is still needed to verify accuracy.
- Import `room.glb` or `cutaway.glb` at identity in right-handed, Y-up metres. The cut interpolates UVs at the chosen height above the floor. Use `collision.glb` as a static collision mesh. The perimeter follows concave floors and closes doors. It omits stairs and obstacles. It cannot verify that a route is safe to walk.
- Inspect `cameras.svg` from above. The first camera is green. `cameras.json` maps each retained keyframe to its camera-to-room matrix in column-major order. Cameras look down local −Z. Keyframe photos are omitted. The shared texture atlas, camera path and optional splat still reveal the room. Keep the ZIP private.
- Opt in to `gaussians.ply` for a compatible, nondegenerate fit. A solved path must reproduce every recorded pose. Mixed frames and partial PLY files fail closed. Omit the splat to export geometry separately.
- To include `simulation.usda`, review the boundary and scale. Select individual floor-supported boxes and enter mass in kilograms, friction and restitution. Recheck after edits. Selected upright boxes can be seated by up to 2 cm. Unsupported, colliding or out-of-room proxies are rejected. The checks use conservative axis-aligned envelopes. The physics stage contains the static shell and movable box proxies. The separate object GLBs contain only visible triangles inside each selected box in room coordinates, with the full room texture. These crops can include nearby surfaces. They do not infer hidden geometry, joints or physical properties.

## Replay

Run `node --test tests/unit/node/room_package.test.ts`. To test a [simulator sweep](META_SIMULATOR_REPLAY.md) and [fixed-pose fit](SPLAT_REPLAY.md) from separate captures, the CLI verifies identical simulator mesh and plane bytes, checks reconstructed plane corners and compares every solver pose to its recorded pose. Separate camera maps preserve which sweep contributed each layer. This replay exception is confined to synthetic inputs. The optional USD file exercises a static shell with no approved movable objects.

```sh
node scripts/package-simulator-room.mjs --session "$SWEEP" --surface "$TRACKED_REPLAY" \
  --arc "$FIT_SOURCE_SWEEP" --fit "$TRACKED_XR_FIT" --simulation --out room.zip
blender --background --factory-startup --disable-autoexec --python-exit-code 1 \
  --python scripts/check-room-package-blender.py -- room.zip
unzip -p room.zip simulation.usda > checked.usda
usdchecker checked.usda
```

The [replay](../../scripts/package-simulator-room.mjs) round-trips surface, cutaway and collision GLBs through glTF Transform. The [Blender check](../../scripts/check-room-package-blender.py) independently imports, exports and reopens them with a 0.1 mm bound tolerance and matching texture counts. Use test-generated archives only. Neither importer certifies visual fidelity or physics behavior.
