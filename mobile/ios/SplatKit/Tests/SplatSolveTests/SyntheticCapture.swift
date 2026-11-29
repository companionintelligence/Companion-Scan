// A synthetic capture for the end-to-end test: a textured box on a textured floor, ray-cast from a camera that
// walks round it, with ARKit-style feature observations. ARKit conventions: a Y-up world, metres, and
// world→camera matrices in the OpenCV camera (x right, y down, z forward).

import Capture
import Foundation
import MLX
import Trainer
import simd

enum SyntheticCapture {
    static let width = 480
    static let height = 360
    static let focal: Float = 420

    private static let boxMin = SIMD3<Float>(-0.35, -1.0, -0.35)
    private static let boxMax = SIMD3<Float>(0.35, -0.35, 0.35)
    private static let floorY: Float = -1.0

    /// Random coloured cells: plenty of corners for ORB and texture for multi-view stereo.
    private static func texture(_ a: Float, _ b: Float, salt: Int) -> SIMD3<Float> {
        func hash(_ x: Int, _ y: Int, _ z: Int) -> Float {
            var h = UInt64(bitPattern: Int64(x &* 73_856_093 ^ y &* 19_349_663 ^ z &* 83_492_791))
            h ^= h >> 33
            h &*= 0xff51_afd7_ed55_8ccd
            h ^= h >> 33
            return Float(h % 1000) / 1000
        }
        let fine = (Int(floor(a * 18)), Int(floor(b * 18)))
        let coarse = (Int(floor(a * 5)), Int(floor(b * 5)))
        let c = SIMD3(hash(coarse.0, coarse.1, salt), hash(coarse.0, coarse.1, salt + 1), hash(coarse.0, coarse.1, salt + 2))
        let f = hash(fine.0, fine.1, salt + 3)
        return simd_clamp(c * 0.6 + SIMD3(repeating: f * 0.5), SIMD3(repeating: 0), SIMD3(repeating: 1))
    }

    /// The nearest hit of a ray: the distance and the colour there, or the sky.
    private static func trace(origin: SIMD3<Float>, direction: SIMD3<Float>) -> (t: Float?, color: SIMD3<Float>) {
        var best: Float = .infinity
        var color = SIMD3<Float>(0.55, 0.6, 0.65)
        // Box (slabs).
        let inv = SIMD3<Float>(1, 1, 1) / direction
        let t0 = (boxMin - origin) * inv, t1 = (boxMax - origin) * inv
        let near = simd_min(t0, t1), far = simd_max(t0, t1)
        let tNear = max(near.x, max(near.y, near.z)), tFar = min(far.x, min(far.y, far.z))
        if tNear <= tFar && tNear > 0.01 {
            best = tNear
            let p = origin + direction * tNear
            if tNear == near.x { color = texture(p.z, p.y, salt: 10) }
            else if tNear == near.y { color = texture(p.x, p.z, salt: 20) }
            else { color = texture(p.x, p.y, salt: 30) }
        }
        // Floor, a 4 m square.
        if direction.y < -1e-4 {
            let t = (floorY - origin.y) / direction.y
            if t > 0.01 && t < best {
                let p = origin + direction * t
                if abs(p.x) < 2 && abs(p.z) < 2 {
                    best = t
                    color = texture(p.x, p.z, salt: 40) * 0.8
                }
            }
        }
        return (best.isFinite ? best : nil, color)
    }

    private static func lookAt(eye: SIMD3<Float>, target: SIMD3<Float>) -> (rows: [SIMD3<Float>], viewmat: [Float]) {
        let forward = simd_normalize(target - eye)
        let right = simd_normalize(simd_cross(forward, SIMD3(0, 1, 0)))
        let down = simd_cross(forward, right)
        let t = SIMD3(-simd_dot(right, eye), -simd_dot(down, eye), -simd_dot(forward, eye))
        let viewmat: [Float] = [
            right.x, right.y, right.z, t.x,
            down.x, down.y, down.z, t.y,
            forward.x, forward.y, forward.z, t.z,
            0, 0, 0, 1,
        ]
        return ([right, down, forward], viewmat)
    }

    /// Frames on a 300° walk round the box at two heights, each `scale` times `width` x `height` pixels.
    static func scene(frameCount: Int = 40, scale: Int = 1) -> CapturedScene {
        let width = Self.width * scale, height = Self.height * scale, focal = Self.focal * Float(scale)
        let target = SIMD3<Float>(0, -0.7, 0)
        // World points ARKit would track: corners and edges of the box, and points on the floor.
        var points: [SIMD3<Float>] = []
        for x in stride(from: Float(-1.2), through: 1.2, by: 0.15) {
            for z in stride(from: Float(-1.2), through: 1.2, by: 0.15) where abs(x) > 0.4 || abs(z) > 0.4 {
                points.append(SIMD3(x, floorY, z))
            }
        }
        for a in stride(from: Float(-0.3), through: 0.3, by: 0.1) {
            for b in stride(from: Float(-0.9), through: -0.4, by: 0.1) {
                points += [SIMD3(boxMax.x, b, a), SIMD3(boxMin.x, b, a), SIMD3(a, b, boxMax.z), SIMD3(a, b, boxMin.z)]
            }
            for b in stride(from: Float(-0.3), through: 0.3, by: 0.1) { points.append(SIMD3(a, boxMax.y, b)) }
        }

        var frames: [CapturedFrame] = []
        let cx = Float(width) / 2, cy = Float(height) / 2
        for i in 0..<frameCount {
            let angle = Float(i) / Float(frameCount) * (300 * .pi / 180)
            let height_ = i % 2 == 0 ? Float(-0.1) : Float(0.15)
            let eye = SIMD3<Float>(1.5 * sin(angle), height_, 1.5 * cos(angle))
            let camera = lookAt(eye: eye, target: target)
            let right = camera.rows[0], down = camera.rows[1], forward = camera.rows[2]
            let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: width * height * 3)
            defer { buffer.deallocate() }
            DispatchQueue.concurrentPerform(iterations: height) { y in
                for x in 0..<width {
                    let u = (Float(x) + 0.5 - cx) / focal, v = (Float(y) + 0.5 - cy) / focal
                    let direction = simd_normalize(forward + right * u + down * v)
                    let color = trace(origin: eye, direction: direction).color
                    let o = (y * width + x) * 3
                    buffer[o] = UInt8(color.x * 255)
                    buffer[o + 1] = UInt8(color.y * 255)
                    buffer[o + 2] = UInt8(color.z * 255)
                }
            }
            let pixels = [UInt8](UnsafeBufferPointer(start: buffer, count: width * height * 3))
            // The points this frame sees: in front, inside the image, and not behind the box.
            var observations: [ARKitFeatureObservation] = []
            for (id, p) in points.enumerated() {
                let d = p - eye
                let camera_ = SIMD3(simd_dot(right, d), simd_dot(down, d), simd_dot(forward, d))
                guard camera_.z > 0.05 else { continue }
                let u = focal * camera_.x / camera_.z + cx, v = focal * camera_.y / camera_.z + cy
                guard u >= 0, u < Float(width), v >= 0, v < Float(height) else { continue }
                let hit = trace(origin: eye, direction: simd_normalize(d)).t ?? .infinity
                guard abs(hit - simd_length(d)) < 0.02 else { continue }
                observations.append(ARKitFeatureObservation(trackID: UInt64(id + 1), cameraPoint: camera_))
            }
            frames.append(CapturedFrame(
                image: MLXArray(pixels, [height, width, 3]), viewmat: camera.viewmat,
                intrinsics: (focal, focal, cx, cy), width: width, height: height,
                timestamp: Double(i) * 0.2, featureObservations: observations))
        }
        return CapturedScene(frames: frames, sparsePoints: points)
    }
}
