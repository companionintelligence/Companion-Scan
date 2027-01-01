# Check a phone photo against its depth grid

A camera image and a depth grid can have the same shape even when they show different parts of the room. The [phone depth tests](../../tests/unit/node/wp-keyframe-depth.test.ts) exercise the following checks before a new capture can be used as a registered photo.

- The iPhone bridge takes the JPEG and scene depth from one tracked AR frame. Both the session and the capture must request depth. The frame timestamp identifies that AR frame. It cannot establish the hardware exposure time of each sensor.
- The JPEG and depth grid must use the same clockwise quarter turn and the full camera view. The image and depth dimensions must fit the same sensor after rounding. The projection must agree with the JPEG lens, including its principal point, within half a pixel.
- When the phone supplies confidence, the bridge rotates it with the depth samples. The app turns low-confidence readings into holes before encoding. A corrupt confidence grid or a grid with no usable samples costs the depth map. The JPEG stays available. Confidence bytes stay on the phone.
- A capture from an older iOS bridge without this evidence and an ARCore image without the CPU photo registration remain unverified. Existing files are unchanged. The [WebXR point sampler](webxr-depth.md) is separate.

## Physical verification

Use a test build configured for depth on a LiDAR iPhone. Place a high-contrast panel in front of a second surface with a measured separation. Keep the scene clear of private material. Capture at each screen orientation, then repeat with the JPEG resized. Compare the depth edge with the visible panel edge near the center and near each corner. Record depth-edge offset in pixels and distance error in centimeters for each orientation. Repeat after rotating mid-walk and under dim light. Check that rejected frames still have their color pictures.

Run `node tests/unit/node/wp-keyframe-depth.test.ts` for the bridge fixtures. These fixtures test the app's rejection rules. They cannot measure a camera's accuracy or establish that the native build runs on a physical device.
