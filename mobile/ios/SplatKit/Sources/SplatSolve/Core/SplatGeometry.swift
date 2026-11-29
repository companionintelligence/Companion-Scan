// Companion Scan. The coordinate and image-orientation math of a finished splat.
//
// Training runs in ARKit's world (metres, gravity aligned, Y up). Upstream writes the PLY turned 180° about Z to
// the usual 3DGS axes, Y down (`PLYAxes`). SPZ stores Y up, so packing that PLY into SPZ turns it 180° about X.
// The two turns make a 180° turn about Y from ARKit's world: an SPZ shows upright in a three.js viewer, and a
// point at ARKit (x, y, z) is at (-x, y, -z) in it.

import Foundation
import simd

public enum SplatGeometry {
    /// A point of ARKit's world, in the SPZ file's coordinates.
    public static func spzFromARKit(_ p: SIMD3<Float>) -> SIMD3<Float> {
        SIMD3(-p.x, p.y, -p.z)
    }

    /// A point of the PLY (usual 3DGS axes, Y down), in the SPZ file's coordinates.
    public static func spzFromPLY(_ p: SIMD3<Float>) -> SIMD3<Float> {
        SIMD3(p.x, -p.y, -p.z)
    }

    /// The centre and radius of the foreground: the per-axis median of the positions, and the 90th percentile of
    /// their distances from it, so a few far splats do not set the framing. `positions` are [N*3].
    public static func foregroundBounds(positions: [Float], count: Int) -> (center: SIMD3<Float>, radius: Float)? {
        guard count > 0, positions.count >= count * 3 else { return nil }
        // A sample is enough for a median and a percentile, and keeps the sort small.
        let step = Swift.max(1, count / 20_000)
        let indices = Array(stride(from: 0, to: count, by: step))
        var axes: [[Float]] = [[], [], []]
        for i in indices {
            for k in 0..<3 { axes[k].append(positions[i * 3 + k]) }
        }
        let center = SIMD3<Float>(median(axes[0]), median(axes[1]), median(axes[2]))
        let distances = indices.map { i -> Float in
            simd_distance(SIMD3(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]), center)
        }.sorted()
        let radius = distances[Swift.min(distances.count - 1, distances.count * 9 / 10)]
        guard center.x.isFinite, center.y.isFinite, center.z.isFinite, radius.isFinite else { return nil }
        return (center, Swift.max(radius, 0.1))
    }

    /// The camera centre of a row-major world→camera matrix: -Rᵀt.
    public static func cameraCenter(viewmat v: [Float]) -> SIMD3<Float>? {
        guard v.count == 16 else { return nil }
        let c = SIMD3<Float>(
            -(v[0] * v[3] + v[4] * v[7] + v[8] * v[11]),
            -(v[1] * v[3] + v[5] * v[7] + v[9] * v[11]),
            -(v[2] * v[3] + v[6] * v[7] + v[10] * v[11]))
        return c.x.isFinite && c.y.isFinite && c.z.isFinite ? c : nil
    }

    /// Clockwise quarter turns that show an image upright, from the world→camera matrix (OpenCV camera: x right,
    /// y down) of a Y-up world. A portrait capture's frames lie on their side (1 turn). Looking straight down or
    /// up there is no clear up, and the answer is the portrait default.
    public static func uprightQuarterTurns(viewmat v: [Float]) -> Int {
        guard v.count == 16 else { return 1 }
        // World up (0, 1, 0) in camera coordinates is the rotation's second column; its x and y are on the image.
        let ux = v[1], uy = v[5]
        guard ux * ux + uy * uy > 0.1 else { return 1 }
        if abs(ux) > abs(uy) { return ux < 0 ? 1 : 3 }
        return uy < 0 ? 0 : 2
    }

    private static func median(_ values: [Float]) -> Float {
        let sorted = values.sorted()
        return sorted[sorted.count / 2]
    }
}
