import ARKit
import Capacitor
import SplatSolve

/// The LiDAR layer in the iOS app: the scanner's depth points, with the camera's colour at each, sent to the page as `lidar` events
/// for it to keep as a layer of the scan's 3D model (src/ar/native.ts, src/scene/lidar-cloud.ts, src/export/lidar-gltf.ts). The
/// person turns it on, on the start screen, and it is off until then (src/ar/lidar-layer.ts): the page asks for it in start(), with
/// `lidar: true`, and only where capabilities() says `lidar`. A session started without it asks ARKit for no scene depth on its
/// account, listens for nothing, and sends no event of this kind.
///
/// What an event holds is the batch SplatSolve's LidarLayer reads from one frame (a depth pixel every fourth column and row, medium
/// confidence or better, 0.2 to 5 m away, in the AR session's world frame) and the time of the frame, which is how the page files
/// it under the tracking epoch it was read in. The fields are the page's `NativeLidarEvent` (src/ar/native-bridge.ts).
///
/// Not run on a device: how many points a real depth map gives, where its pixels fall on the colour image, and what a long walk costs
/// in battery and heat are for a LiDAR iPhone or iPad to say.
extension ScanARPlugin {
    /// Reads the points of `frame` and sends them, or sends nothing when the frame has no scene depth or will not read as points. Call
    /// on the main queue, from the frame callback, with a frame of the running session.
    func sendLidar(from frame: ARFrame) {
        guard let depth = frame.sceneDepth, let confidence = depth.confidenceMap else { return }
        guard let batch = LidarLayer.batch(
            depthMap: depth.depthMap,
            confidenceMap: confidence,
            capturedImage: frame.capturedImage,
            intrinsics: frame.camera.intrinsics,
            imageResolution: frame.camera.imageResolution,
            // The camera's own transform, in ARKit's camera axes: not the display-oriented one the pose events carry, which turns
            // those axes for the page. The depth map and the intrinsics are in the sensor's orientation, which this transform is for.
            cameraToWorld: frame.camera.transform
        ) else {
            // Said once a session: a frame in a format the reader does not take, or one with no pixel in range, is not a failure to
            // report twice a second.
            if !lidarUnreadableLogged {
                lidarUnreadableLogged = true
                print("[ScanAR] a LiDAR depth frame gave no points (a buffer in another format, or nothing within range)")
            }
            return
        }
        notifyListeners("lidar", data: [
            "timestamp": frame.timestamp,
            "count": batch.count,
            "xyzBase64": batch.xyz.base64EncodedString(),
            "rgbBase64": batch.rgb.base64EncodedString(),
            "confidenceBase64": batch.confidence.base64EncodedString(),
            "stride": batch.settings.stride,
            "minConfidence": Int(batch.settings.minConfidence),
            "minDepthM": batch.settings.minDepthM,
            "maxDepthM": batch.settings.maxDepthM,
            "depthWidth": batch.depthWidth,
            "depthHeight": batch.depthHeight,
        ])
    }
}
