// Companion Scan. A capture session as the Scan server stores it, read into the CapturedScene the solve takes: the
// folder `scans/sessions/<id>/` with kf-NNNNN.jpg and keyframes.jsonl, one record per frame (server/wp-a-keyframes.ts).
// The desktop app writes the same layout from what a server serves (desktop/src-tauri/src/splat_solve.rs).
//
// Pose and lens follow the server's own reading of a record (server/splat/splat_train_dataset.ts): the pose is
// camera-to-world with OpenGL camera axes in a Y-up world, fx, fy, cx and cy are in the record's width x height and are
// scaled to the JPEG, and without them the focal length comes from fovYDeg. A report of exactly 60 degrees on every
// frame is a runtime's placeholder, not a measurement, and a lens outside 20 to 140 degrees is not a phone's
// (server/colmap/colmap_sessions.ts). A session holds one tracking epoch's coordinates at a time, so only the epoch
// with the most frames is used (server/register/session_priors.ts).
//
// What a server session lacks, compared with an ARKit capture on the phone: ARKit's feature points (bundle adjustment
// then works from image matches alone), LiDAR depth, and the camera's motion (the image-based blur check still runs).
//
// Every field is untrusted: the file names must be the server's, sizes and counts are bounded, and a record that does
// not read is left out and counted.

import Capture
import CoreGraphics
import Foundation
import ImageIO
import MLX
import Trainer
import simd

public enum SessionFolder {
    /// The most records a session holds (the server's MAX_KEYFRAMES_PER_SESSION).
    public static let maxRecords = 2000
    /// Bytes of keyframes.jsonl read at most.
    static let maxIndexBytes = 16 << 20
    /// Bytes of one JPEG at most (the server's default per-frame cap is 12 MB).
    static let maxImageBytes = 16 << 20
    /// The largest image side and pixel count decoded. Keyframes are at most 1280 px on the long edge.
    static let maxImageSide = 8192
    static let maxImagePixels = 40_000_000
    /// The vertical field of view, degrees, strictly inside which a lens is a measurement.
    static let plausibleFovY: ClosedRange<Double> = 20...140
    /// What both web AR providers report until they measure the lens (src/ar/eighthwall.ts, webxr.ts).
    static let placeholderFovY = 60.0

    public enum Failure: Error, CustomStringConvertible, Equatable {
        case notASession
        case noPoses
        case noLens
        case lensNeverMeasured
        case tooFewFrames(usable: Int)
        case unreadableImage(String)

        /// A stable name for the failure, for a program that reads it.
        public var code: String {
            switch self {
            case .notASession: return "not-a-session"
            case .noPoses: return "no-poses"
            case .noLens: return "no-lens"
            case .lensNeverMeasured: return "lens-not-measured"
            case .tooFewFrames: return "too-few-frames"
            case .unreadableImage: return "unreadable-image"
            }
        }

        public var description: String {
            switch self {
            case .notASession:
                return "There is no keyframes.jsonl in this folder, so it is not a capture session."
            case .noPoses:
                return "None of these frames says where the camera was when it was taken, so they cannot be solved here. "
                    + "A video or photo upload is posed on the server instead."
            case .noLens:
                return "These frames give no focal length or field of view, so the camera cannot be modelled. "
                    + "Capture again with a current version of Companion Scan."
            case .lensNeverMeasured:
                return "Every frame reports the placeholder field of view of 60 degrees, so the camera's lens was never "
                    + "measured. Capture again."
            case .tooFewFrames(let usable):
                return "Only \(usable) usable frames, and at least \(CaptureSummary.minimumFrames) are needed. Capture more of the scene."
            case .unreadableImage(let name):
                return "The frame \(name) could not be read."
            }
        }
    }

    /// One line of keyframes.jsonl, as far as the solve reads it.
    struct Record: Equatable {
        var file: String
        var index: Int
        var epoch: Int
        var pose: Pose?
        var width: Double?
        var height: Double?
        var fovYDeg: Double?
        var fx: Double?
        var fy: Double?
        var cx: Double?
        var cy: Double?
        /// The runtime's scale mode, as the scanner stamps it (src/world/scale-mode.ts).
        var scaleMode: String?
        /// The camera's exposure was locked for this frame, as the iOS app reports it.
        var exposureLocked = false
    }

    /// Camera-to-world, OpenGL camera axes (x right, y up, looking down -z).
    struct Pose: Equatable {
        var position: SIMD3<Float>
        var rotation: SIMD4<Float>  // x, y, z, w
    }

    /// A pinhole in the pixels of one image.
    struct Lens: Equatable {
        var fx, fy, cx, cy: Double
        var reported: Bool
    }

    /// How a session's records were used.
    public struct Report: Sendable, Equatable {
        public var records = 0
        public var used = 0
        public var malformed = 0
        public var missingImage = 0
        public var unposed = 0
        public var otherEpoch = 0
        public var unusableLens = 0
        public var otherSize = 0
        public var sampledOut = 0
        public var epoch = 0
        /// Used frames with fx and fy of their own, and ones whose focal length came from the field of view.
        public var reportedLens = 0
        public var fovLens = 0
        /// Used frames taken with the exposure locked.
        public var lockedExposure = 0
        public var sourceWidth = 0
        public var sourceHeight = 0
        public var width = 0
        public var height = 0
        /// The capture's unit was not a metre (an 8th Wall responsive-scale session).
        public var arbitraryScale = false

        /// What the person should know about these frames, in sentences.
        public var warnings: [String] {
            var out: [String] = []
            if fovLens > 0 {
                out.append("\(fovLens) of \(used) frames had no measured focal length. It was estimated from the field of view, which can blur the splat.")
            }
            if otherEpoch > 0 {
                out.append("\(otherEpoch) frames from another stretch of tracking were left out: their positions do not line up with the rest.")
            }
            if unposed > 0 { out.append("\(unposed) frames without a camera position were left out.") }
            if unusableLens > 0 { out.append("\(unusableLens) frames without a believable lens were left out.") }
            if otherSize > 0 { out.append("\(otherSize) frames of another picture size were left out.") }
            if missingImage + malformed > 0 { out.append("\(missingImage + malformed) frames could not be read and were left out.") }
            if sampledOut > 0 { out.append("\(used) frames are used, spread evenly over the capture.") }
            if arbitraryScale {
                out.append("This capture was not measured in metres, so the splat is not to scale and depth may be less accurate.")
            }
            return out
        }
    }

    struct Planned: Equatable {
        var record: Record
        var lens: Lens
        var width: Int
        var height: Int
    }

    // MARK: - Reading

    /// The records of `keyframes.jsonl`, one per file (a later line for the same file replaces an earlier one), in
    /// index order, and how many lines did not read.
    static func records(in text: String) -> (records: [Record], malformed: Int) {
        var byFile: [String: Record] = [:]
        var malformed = 0
        var lines = 0
        for line in text.split(whereSeparator: \.isNewline) {
            guard !line.allSatisfy(\.isWhitespace) else { continue }
            lines += 1
            if lines > maxRecords * 2 { break }
            guard let record = record(line: String(line)) else {
                malformed += 1
                continue
            }
            byFile[record.file] = record
        }
        let sorted = byFile.values.sorted { $0.index < $1.index }
        return (Array(sorted.prefix(maxRecords)), malformed)
    }

    static func record(line: String) -> Record? {
        guard let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
              let file = object["file"] as? String, let index = index(ofFile: file)
        else { return nil }
        var record = Record(file: file, index: index, epoch: 0)
        if let epoch = number(object["epoch"]), epoch >= 0, epoch == epoch.rounded(), epoch < 1e9 {
            record.epoch = Int(epoch)
        }
        record.pose = pose(object["pose"])
        if let intrinsics = object["intrinsics"] as? [String: Any] {
            record.width = positive(intrinsics["width"])
            record.height = positive(intrinsics["height"])
            record.fovYDeg = positive(intrinsics["fovYDeg"])
            record.fx = positive(intrinsics["fx"])
            record.fy = positive(intrinsics["fy"])
            record.cx = positive(intrinsics["cx"])
            record.cy = positive(intrinsics["cy"])
        }
        record.scaleMode = object["scaleMode"] as? String
        record.exposureLocked = (object["exposure"] as? [String: Any])?["locked"] as? Bool ?? false
        return record
    }

    /// The index in a keyframe file name, `kf-NNNNN.jpg`, which is the only name the server writes.
    static func index(ofFile name: String) -> Int? {
        let bytes = Array(name.utf8)
        guard bytes.count == 12, name.hasPrefix("kf-"), name.hasSuffix(".jpg"),
              bytes[3..<8].allSatisfy({ $0 >= UInt8(ascii: "0") && $0 <= UInt8(ascii: "9") })
        else { return nil }
        return Int(String(decoding: bytes[3..<8], as: UTF8.self))
    }

    private static func number(_ value: Any?) -> Double? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
        let double = number.doubleValue
        return double.isFinite ? double : nil
    }

    private static func positive(_ value: Any?) -> Double? {
        number(value).flatMap { $0 > 0 ? $0 : nil }
    }

    private static func pose(_ value: Any?) -> Pose? {
        guard let pose = value as? [String: Any],
              let p = pose["position"] as? [String: Any], let r = pose["rotation"] as? [String: Any],
              let px = number(p["x"]), let py = number(p["y"]), let pz = number(p["z"]),
              let qx = number(r["x"]), let qy = number(r["y"]), let qz = number(r["z"]), let qw = number(r["w"]),
              abs(px) < 1e5, abs(py) < 1e5, abs(pz) < 1e5
        else { return nil }
        let q = SIMD4<Double>(qx, qy, qz, qw)
        let norm = simd_length(q)
        guard norm > 0.5, norm < 2 else { return nil }
        let n = q / norm
        return Pose(
            position: SIMD3(Float(px), Float(py), Float(pz)),
            rotation: SIMD4(Float(n.x), Float(n.y), Float(n.z), Float(n.w)))
    }

    /// The record's lens in the pixels of a `width` x `height` image of it (deriveIntrinsics, without its made-up
    /// fallback field of view), or nil when it reports none or an unbelievable one.
    static func lens(_ record: Record, width: Int, height: Int) -> Lens? {
        let w = Double(width), h = Double(height)
        let sx = w / (record.width ?? w), sy = h / (record.height ?? h)
        let fx: Double, fy: Double
        let reported = record.fx != nil || record.fy != nil
        if reported {
            if let y = record.fy {
                fy = y * sy
            } else if let fov = record.fovYDeg, fov < 180 {
                fy = h / (2 * tan(fov * .pi / 360))
            } else {
                fy = record.fx! * sx
            }
            fx = record.fx.map { $0 * sx } ?? fy
        } else {
            guard let fov = record.fovYDeg, fov < 180 else { return nil }
            fy = h / (2 * tan(fov * .pi / 360))
            fx = fy
        }
        guard fx > 0, fy > 0, fx.isFinite, fy.isFinite else { return nil }
        let implied = 2 * atan(h / (2 * fy)) * 180 / .pi
        guard implied > plausibleFovY.lowerBound, implied < plausibleFovY.upperBound else { return nil }
        let cx = record.cx.map { $0 * sx } ?? w / 2
        let cy = record.cy.map { $0 * sy } ?? h / 2
        guard cx > 0, cx < w, cy > 0, cy < h else { return nil }
        return Lens(fx: fx, fy: fy, cx: cx, cy: cy, reported: reported)
    }

    /// Which frames the solve uses: one tracking epoch, a believable lens, one picture size, and at most `maxFrames`
    /// spread evenly. `sizes` holds the pixel size of each record's JPEG; a record with none has no readable image.
    static func plan(
        records: [Record], malformed: Int, sizes: [String: (width: Int, height: Int)], maxFrames: Int
    ) throws -> (frames: [Planned], report: Report) {
        var report = Report()
        report.records = records.count
        report.malformed = malformed
        let readable = records.filter { sizes[$0.file] != nil }
        report.missingImage = records.count - readable.count

        let posed = readable.filter { $0.pose != nil }
        report.unposed = readable.count - posed.count
        guard !posed.isEmpty else {
            if readable.isEmpty { throw Failure.tooFewFrames(usable: 0) }
            throw Failure.noPoses
        }
        var perEpoch: [Int: Int] = [:]
        for record in posed { perEpoch[record.epoch, default: 0] += 1 }
        // The most frames; on a tie the lowest epoch (server/register/session_priors.ts).
        let epoch = perEpoch.sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }[0].key
        let inEpoch = posed.filter { $0.epoch == epoch }
        report.epoch = epoch
        report.otherEpoch = posed.count - inEpoch.count

        var withLens: [Planned] = []
        var anyReport = false
        for record in inEpoch {
            let size = sizes[record.file]!
            if record.fx != nil || record.fy != nil || record.fovYDeg != nil { anyReport = true }
            if let lens = lens(record, width: size.width, height: size.height) {
                withLens.append(Planned(record: record, lens: lens, width: size.width, height: size.height))
            }
        }
        // A frame saying exactly 60 degrees measured nothing. If every report says so, so did the session.
        func isPlaceholder(_ p: Planned) -> Bool { !p.lens.reported && p.record.fovYDeg == placeholderFovY }
        if !withLens.isEmpty && withLens.allSatisfy(isPlaceholder) { throw Failure.lensNeverMeasured }
        withLens.removeAll(where: isPlaceholder)
        report.unusableLens = inEpoch.count - withLens.count
        guard !withLens.isEmpty else {
            if anyReport { throw Failure.tooFewFrames(usable: 0) }
            throw Failure.noLens
        }

        // One picture size: the most frames; on a tie the larger picture, then the wider one.
        var perSize: [SIMD2<Int>: Int] = [:]
        for p in withLens { perSize[SIMD2(p.width, p.height), default: 0] += 1 }
        let size = perSize.sorted {
            if $0.value != $1.value { return $0.value > $1.value }
            let a = $0.key.x * $0.key.y, b = $1.key.x * $1.key.y
            return a != b ? a > b : $0.key.x > $1.key.x
        }[0].key
        var frames = withLens.filter { $0.width == size.x && $0.height == size.y }
        report.otherSize = withLens.count - frames.count
        report.sourceWidth = size.x
        report.sourceHeight = size.y

        guard frames.count >= CaptureSummary.minimumFrames else { throw Failure.tooFewFrames(usable: frames.count) }
        let picked = evenly(frames.count, limit: maxFrames)
        report.sampledOut = frames.count - picked.count
        frames = picked.map { frames[$0] }
        report.used = frames.count
        report.reportedLens = frames.filter(\.lens.reported).count
        report.lockedExposure = frames.filter(\.record.exposureLocked).count
        report.fovLens = frames.count - report.reportedLens
        report.arbitraryScale = frames.contains { isArbitraryScale($0.record.scaleMode) }
        return (frames, report)
    }

    /// Whether a scale mode names a unit that is not a metre (src/world/scale-mode.ts, FIXED_MODE_KIND).
    static func isArbitraryScale(_ mode: String?) -> Bool {
        guard let mode else { return false }
        return mode == "responsive-unconfigured" || mode == "absolute-notready" || mode == "absolute-notapplied"
            || mode.hasPrefix("responsive-originY:")
    }

    /// Up to `limit` of `count` indices spread evenly, first and last included (server/sample_even.ts).
    static func evenly(_ count: Int, limit: Int) -> [Int] {
        guard limit >= 1 else { return [] }
        guard count > limit else { return Array(0..<count) }
        if limit == 1 { return [(count - 1) / 2] }
        return (0..<limit).map { Int((Double($0) * Double(count - 1) / Double(limit - 1)).rounded()) }
    }

    /// The size the solve reads a picture at: its long side at most `maxDimension`.
    static func solveSize(width: Int, height: Int, maxDimension: Int) -> (width: Int, height: Int) {
        let long = Swift.max(width, height)
        guard long > maxDimension, maxDimension > 0 else { return (width, height) }
        let scale = Double(maxDimension) / Double(long)
        return (Swift.max(1, Int((Double(width) * scale).rounded())), Swift.max(1, Int((Double(height) * scale).rounded())))
    }

    /// The row-major world-to-camera matrix, OpenCV camera, of a camera-to-world pose.
    static func viewmat(_ pose: Pose) -> [Float] {
        let q = simd_quatf(ix: pose.rotation.x, iy: pose.rotation.y, iz: pose.rotation.z, r: pose.rotation.w)
        var c2w = simd_float4x4(q)
        c2w.columns.3 = SIMD4(pose.position.x, pose.position.y, pose.position.z, 1)
        return PoseConversion.viewmat(fromCameraToWorld: c2w)
    }

    // MARK: - Images

    /// The pixel size of a JPEG in `folder`, read from its header, or nil when the file is not a regular JPEG file
    /// within the bounds.
    static func imageSize(_ url: URL) -> (width: Int, height: Int)? {
        guard let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
              values.isRegularFile == true, let bytes = values.fileSize, bytes > 0, bytes <= maxImageBytes,
              let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
              CGImageSourceGetType(source) as String? == "public.jpeg",
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              width > 0, height > 0, width <= maxImageSide, height <= maxImageSide, width * height <= maxImagePixels
        else { return nil }
        return (width, height)
    }

    /// The picture as [height, width, 3] uint8 sRGB, resized to `width` x `height`. The stored pixels, without any
    /// EXIF rotation, as the server and the capture read them.
    static func decode(_ url: URL, width: Int, height: Int) throws -> [UInt8] {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
              let space = CGColorSpace(name: CGColorSpace.sRGB)
        else { throw Failure.unreadableImage(url.lastPathComponent) }
        var rgbx = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = rgbx.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
            else { return false }
            context.interpolationQuality = .high
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { throw Failure.unreadableImage(url.lastPathComponent) }
        var rgb = [UInt8](repeating: 0, count: width * height * 3)
        for i in 0..<(width * height) {
            rgb[i * 3] = rgbx[i * 4]
            rgb[i * 3 + 1] = rgbx[i * 4 + 1]
            rgb[i * 3 + 2] = rgbx[i * 4 + 2]
        }
        return rgb
    }

    // MARK: - Loading

    /// Reads the session in `folder` into a scene the solve takes: at most `maxFrames` frames, each at most
    /// `maxDimension` pixels on its long side. Creates GPU arrays, so call it on the solve's queue.
    public static func load(
        _ folder: URL, maxFrames: Int, maxDimension: Int, progress: (Double) -> Void = { _ in }
    ) throws -> (scene: CapturedScene, report: Report) {
        let index = folder.appendingPathComponent("keyframes.jsonl")
        guard let values = try? index.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
              values.isRegularFile == true, let bytes = values.fileSize, bytes <= maxIndexBytes,
              let text = try? String(contentsOf: index, encoding: .utf8)
        else { throw Failure.notASession }
        let read = records(in: text)
        var sizes: [String: (width: Int, height: Int)] = [:]
        for record in read.records {
            if let size = imageSize(folder.appendingPathComponent(record.file)) { sizes[record.file] = size }
        }
        let planned = try plan(records: read.records, malformed: read.malformed, sizes: sizes, maxFrames: maxFrames)

        var report = planned.report
        let target = solveSize(width: report.sourceWidth, height: report.sourceHeight, maxDimension: maxDimension)
        report.width = target.width
        report.height = target.height
        var frames: [CapturedFrame] = []
        frames.reserveCapacity(planned.frames.count)
        for (i, frame) in planned.frames.enumerated() {
            try autoreleasepool {
                let url = folder.appendingPathComponent(frame.record.file)
                let pixels = try decode(url, width: target.width, height: target.height)
                let intrinsics = PoseConversion.scaledIntrinsics(
                    fx: Float(frame.lens.fx), fy: Float(frame.lens.fy), cx: Float(frame.lens.cx), cy: Float(frame.lens.cy),
                    originalWidth: frame.width, originalHeight: frame.height,
                    scaledWidth: target.width, scaledHeight: target.height)
                frames.append(CapturedFrame(
                    image: MLXArray(pixels, [target.height, target.width, 3]),
                    viewmat: viewmat(frame.record.pose!),
                    intrinsics: intrinsics, width: target.width, height: target.height,
                    // Training keys its per-frame weights by this, so it is unique and in capture order.
                    timestamp: Double(frame.record.index)))
            }
            progress(Double(i + 1) / Double(planned.frames.count))
        }
        return (CapturedScene(frames: frames, sparsePoints: []), report)
    }
}
