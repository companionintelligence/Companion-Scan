// The synthetic capture written out as the Scan server stores a session: kf-NNNNN.jpg and keyframes.jsonl, with the
// camera-to-world pose in OpenGL axes and the lens in the picture's pixels (src/capture/keyframes.ts). The tests of the
// session reader use it, and so does an end-to-end run of the scan-splat-solve command.

import Capture
import CoreGraphics
import Foundation
import ImageIO
import MLX
import Trainer
import simd

enum SyntheticSession {
    enum Lens {
        /// fx, fy, cx and cy of the picture, as the iPhone and Quest apps send them.
        case reported
        /// Only fovYDeg and the size, as a web capture sends them.
        case fieldOfView
        /// The placeholder a web runtime reports before it has measured the lens.
        case placeholder
    }

    static func write(_ scene: CapturedScene, to folder: URL, lens: Lens = .reported, epoch: (Int) -> Int = { _ in 0 }) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var lines: [String] = []
        for (i, frame) in scene.frames.enumerated() {
            let name = String(format: "kf-%05d.jpg", i)
            try writeJPEG(frame.image, width: frame.width, height: frame.height, to: folder.appendingPathComponent(name))
            let c2w = PoseConversion.cameraToWorld(fromViewmat: frame.viewmat)
            let q = simd_quatf(c2w)
            var intrinsics: [String: Any] = ["width": frame.width, "height": frame.height]
            let fovY = 2 * atan(Float(frame.height) / (2 * frame.intrinsics.fy)) * 180 / .pi
            switch lens {
            case .reported:
                intrinsics["fovYDeg"] = Double(fovY)
                intrinsics["fx"] = Double(frame.intrinsics.fx)
                intrinsics["fy"] = Double(frame.intrinsics.fy)
                intrinsics["cx"] = Double(frame.intrinsics.cx)
                intrinsics["cy"] = Double(frame.intrinsics.cy)
            case .fieldOfView:
                intrinsics["fovYDeg"] = Double(fovY)
            case .placeholder:
                intrinsics["fovYDeg"] = 60
            }
            let record: [String: Any] = [
                "index": i, "file": name, "epoch": epoch(i), "timestamp": frame.timestamp,
                "pose": [
                    "position": ["x": c2w.columns.3.x, "y": c2w.columns.3.y, "z": c2w.columns.3.z],
                    "rotation": ["x": q.imag.x, "y": q.imag.y, "z": q.imag.z, "w": q.real],
                ],
                "intrinsics": intrinsics,
            ]
            let data = try JSONSerialization.data(withJSONObject: record, options: [.sortedKeys])
            lines.append(String(decoding: data, as: UTF8.self))
        }
        try (lines.joined(separator: "\n") + "\n").write(
            to: folder.appendingPathComponent("keyframes.jsonl"), atomically: true, encoding: .utf8)
    }

    /// An [H, W, 3] uint8 image as a JPEG at quality 0.92.
    static func writeJPEG(_ image: MLXArray, width: Int, height: Int, to url: URL) throws {
        let rgb = image.asArray(UInt8.self)
        var rgbx = [UInt8](repeating: 255, count: width * height * 4)
        for i in 0..<(width * height) {
            rgbx[i * 4] = rgb[i * 3]
            rgbx[i * 4 + 1] = rgb[i * 3 + 1]
            rgbx[i * 4 + 2] = rgb[i * 3 + 2]
        }
        let space = CGColorSpace(name: CGColorSpace.sRGB)!
        let data = Data(rgbx)
        let provider = CGDataProvider(data: data as CFData)!
        let cg = CGImage(
            width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4, space: space,
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue), provider: provider,
            decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
        let destination = CGImageDestinationCreateWithURL(url as CFURL, "public.jpeg" as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, cg, [kCGImageDestinationLossyCompressionQuality: 0.92] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { throw CocoaError(.fileWriteUnknown) }
    }
}
