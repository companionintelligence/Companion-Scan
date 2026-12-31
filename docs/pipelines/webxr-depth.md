# Check depth during a room scan

On a WebXR phone or headset, open Scan and turn on **WebXR depth points** on Home before **Scan a room**. The switch starts off. Saving or sharing the model also saves or shares any depth points in it. The choice applies to one session. The [browser test](../../tests/mock-xr-depth.spec.ts) checks the switch and a simulated wall.

- **WebXR depth active** means the walk has taken points. **No WebXR depth yet** means the browser has not supplied usable measurements. Continue with the usual tracking and room features. The first message can appear later if coverage improves.
- Check the note at Finish before sharing. A point is a sample of a surface. Its existence cannot establish a complete wall, a surveyed dimension or a persistent room anchor.
- On a compatible device, try a stationary wall at independently measured distances, rotate the device, and check the saved surface against those distances. Repeat after losing tracking and starting a new walk. Check that the switch starts off and that earlier points do not appear in the new walk. Record device, browser, camera orientation and observed errors without publishing room imagery.

## How to interpret a result

The [session request](../../src/ar/xr-session-features.ts) asks for optional CPU depth aligned to the current view. The [sampler](../../src/ar/xr-depth-points.ts) uses the tracked eye pose, including translation and rotation, and the off-centre perspective projection. As defined by the [WebXR Depth Sensing Module](https://www.w3.org/TR/webxr-depth-sensing-1/), the browser applies the view-to-grid transform and unit conversion during a depth read. The sampler checks the transform against the image boundaries first.

The [geometry tests](../../tests/unit/node/xr_depth_points.test.ts) exercise these limits with fixtures. Each batch checks up to 108 rays at most eight times a second. Five neighboring values must lie between 0.12 and 12 metres with a spread no larger than 4 cm or 2.5% of the nearest depth, whichever is larger. This is a local consistency filter. It cannot detect a uniform calibration bias. There is no device accuracy claim. The image-only comparison tool keeps its unknown scale.

The native camera path is separate. The [keyframe tests](../../tests/unit/node/wp-keyframe-depth.test.ts) check that conflicting photo and depth calibration drops the map while preserving the JPEG. An unregistered ARCore image cannot confirm visibility on a CPU photo. No consent or upload defaults change for native cameras.
