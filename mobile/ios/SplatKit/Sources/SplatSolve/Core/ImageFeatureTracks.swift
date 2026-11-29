// Companion Scan. Multi-view feature tracks from the images, in place of the ARKit feature points a server session
// lacks. Bundle adjustment otherwise has only two-view matches between neighbouring frames, which leave each step's
// length free, so pose error from capture is not removed.
//
// ORB corners are matched between consecutive frames within the recorded poses' epipolar band, as bundle adjustment
// matches them, and chained. Each point seen from three or more frames becomes ARKitFeatureObservations, whose only
// use is where the point projects: CaptureBA measures it again by patch matching, and drops it where that fails.

import Capture
import Foundation
import Trainer
import simd

public enum ImageFeatureTracks {
    /// Keypoints per frame, as bundle adjustment takes.
    static let keypoints = 1500
    /// Frames a point has to be seen from (CaptureBA keeps no shorter track).
    static let minimumViews = 3

    public struct Summary: Sendable, Equatable {
        public var tracks = 0
        public var observations = 0
        public init() {}
    }

    /// `scene` with tracks as its frames' feature observations. A scene whose frames already carry ARKit's is returned
    /// as it is. Runs on the GPU, so call it on the solve's queue.
    public static func adding(to scene: CapturedScene) -> (scene: CapturedScene, summary: Summary) {
        let frames = scene.frames
        guard frames.count >= minimumViews, frames.allSatisfy(\.featureObservations.isEmpty) else {
            return (scene, Summary())
        }
        let features = frames.map { frame in
            autoreleasepool {
                ORBPipeline.extract(luma: CensusTransform.rgbToLuma(frame.imageFloat), maxKeypoints: keypoints)
            }
        }
        let longSide = Float(Swift.max(frames[0].width, frames[0].height))
        let band = Swift.max(24, 0.08 * longSide)
        let matches = ORBPipeline.matchBatch((0..<(frames.count - 1)).map { i in
            (a: features[i], b: features[i + 1], epipolar: ORBPipeline.EpipolarGuide(
                fundamentalAB: CaptureBA.fundamentalMatrix(
                    viewmatA: frames[i].viewmat, viewmatB: frames[i + 1].viewmat,
                    intrA: frames[i].intrinsics, intrB: frames[i + 1].intrinsics),
                bandPx: band))
        })
        let tracks = chain(pairs: matches.map { $0.map { ($0.queryIdx, $0.trainIdx) } }, minimumViews: minimumViews)

        var observations = [[ARKitFeatureObservation]](repeating: [], count: frames.count)
        var summary = Summary()
        for (id, track) in tracks.enumerated() {
            for (frame, keypoint) in track {
                let p = features[frame].coords[keypoint]
                let k = frames[frame].intrinsics
                // Pixel centres as ORB's, at depth 1: only the projection is used.
                let ray = SIMD3<Float>((Float(p.x) + 0.5 - k.cx) / k.fx, (Float(p.y) + 0.5 - k.cy) / k.fy, 1)
                observations[frame].append(ARKitFeatureObservation(trackID: UInt64(id + 1), cameraPoint: ray))
            }
            summary.tracks += 1
            summary.observations += track.count
        }
        let tracked = frames.enumerated().map { i, frame in
            CapturedFrame(
                image: frame.image, viewmat: frame.viewmat, intrinsics: frame.intrinsics, width: frame.width,
                height: frame.height, timestamp: frame.timestamp, featureObservations: observations[i])
        }
        return (CapturedScene(frames: tracked, sparsePoints: scene.sparsePoints), summary)
    }

    /// Chains matches between consecutive frames into tracks of at least `minimumViews`: `pairs[i]` are (keypoint in
    /// frame i, keypoint in frame i + 1), each keypoint in at most one. A track is [(frame, keypoint)].
    static func chain(pairs: [[(Int, Int)]], minimumViews: Int) -> [[(Int, Int)]] {
        var tracks: [[(Int, Int)]] = []
        // The track each keypoint of the current frame ends.
        var open: [Int: Int] = [:]
        for (i, matches) in pairs.enumerated() {
            var next: [Int: Int] = [:]
            var seen = Set<Int>()
            for (a, b) in matches where !seen.contains(a) && next[b] == nil {
                seen.insert(a)
                if let t = open[a] {
                    tracks[t].append((i + 1, b))
                    next[b] = t
                } else {
                    next[b] = tracks.count
                    tracks.append([(i, a), (i + 1, b)])
                }
            }
            open = next
        }
        return tracks.filter { $0.count >= minimumViews }
    }
}
