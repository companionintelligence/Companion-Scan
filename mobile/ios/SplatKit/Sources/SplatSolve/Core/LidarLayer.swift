// Companion Scan. The LiDAR depth layer's points, read out of one ARKit frame. ScanARPlugin+Lidar.swift calls this about twice a
// second while a scan tracks, and only when the person turned the layer on (off by default: src/ar/lidar-layer.ts).
//
// A depth pixel becomes a point in the AR session's world frame, with the camera's colour at that pixel and ARKit's confidence in
// the depth. The page keeps the points as a layer of the scan's 3D model (src/scene/lidar-cloud.ts, src/export/lidar-gltf.ts), so
// this is what leaves the phone when the person saves or shares that model: positions, colours and a confidence, and nothing else
// of the frame. The depth map has the field of view of the captured image (ARKit's sceneDepth), so a depth pixel's place in it is
// the place in the colour image. That registration, and the density of what comes out of a real depth map, have been checked here
// against synthetic buffers only (Tests/SplatSolveTests/LidarLayerTests.swift), not on a LiDAR device.
//
// It is the unprojection of Capture's DepthUnprojection (the pixel's centre, the intrinsics scaled to the depth map, OpenCV's
// camera axes turned into ARKit's) without the surface normals and the depth spread that one also works out, and with no ARKit
// import, so it builds and is tested on a Mac. Every number in a Settings is a choice, not a measurement.
//
// Nothing here keeps a frame: the buffers are locked for the length of one call, and a batch is plain bytes.

import CoreGraphics
import CoreVideo
import Foundation
import simd

public enum LidarLayer {
    /// What a batch is read with. The page records these beside the points (NativeLidarEvent), so an export says what was done.
    public struct Settings: Equatable, Sendable {
        /// Every Nth depth pixel is read, in both directions.
        public var stride: Int
        /// The lowest ARKit confidence kept: 0 low, 1 medium, 2 high.
        public var minConfidence: UInt8
        /// The nearest and farthest depth kept, in metres. Close range is where the sensor is least trusted, and far range where it
        /// is sparse and noisy.
        public var minDepthM: Double
        public var maxDepthM: Double
        /// The most points one batch holds, so one event stays under the page's limit whatever the depth map's size. A depth map as
        /// small as ARKit's today (256 x 192, 3,072 points at stride 4) never meets it.
        public var maxPoints: Int

        public init(stride: Int = 4, minConfidence: UInt8 = 1, minDepthM: Double = 0.2, maxDepthM: Double = 5.0, maxPoints: Int = 40_000) {
            self.stride = stride
            self.minConfidence = minConfidence
            self.minDepthM = minDepthM
            self.maxDepthM = maxDepthM
            self.maxPoints = maxPoints
        }

        /// Whether a batch can be read with these: a stride of at least one, a confidence ARKit has, and a depth range that is a range.
        var isUsable: Bool {
            stride >= 1 && minConfidence <= 2 && minDepthM > 0 && maxDepthM > minDepthM && maxDepthM.isFinite && maxPoints >= 1
        }
    }

    /// The points of one frame, as the page takes them: parallel arrays, one entry a point, little-endian where a number is wider
    /// than a byte (every Apple platform is, and the page reads it so).
    public struct Batch: Sendable {
        public let count: Int
        /// x, y, z of each point: Float32, metres, in the AR session's world frame. Twelve bytes a point.
        public let xyz: Data
        /// r, g, b of each point: three bytes a point, from the captured image at the depth pixel.
        public let rgb: Data
        /// ARKit's confidence in each point: one byte, 0 low, 1 medium, 2 high.
        public let confidence: Data
        /// The size of the depth map ARKit gave, in pixels: the page records it beside the points.
        public let depthWidth: Int
        public let depthHeight: Int
        /// What the batch was read with.
        public let settings: Settings
    }

    /// The points of one frame, or nil when the frame cannot be read as one (a buffer in a format ARKit does not give, a size that
    /// is not a size) or no pixel passes: so the caller sends nothing rather than an empty or half-read event.
    ///
    /// - Parameters:
    ///   - depthMap: ARDepthData.depthMap, Float32 metres along the camera's axis (not the length of the ray).
    ///   - confidenceMap: ARDepthData.confidenceMap, one byte a depth pixel, the size of the depth map.
    ///   - capturedImage: ARFrame.capturedImage, 8-bit full-range YCbCr in two planes (what ARKit gives).
    ///   - intrinsics: ARCamera.intrinsics, in the pixels of `imageResolution`.
    ///   - imageResolution: ARCamera.imageResolution, the size of the captured image the intrinsics are for.
    ///   - cameraToWorld: ARCamera.transform, in ARKit's camera axes (x right, y up, z behind the camera), not the display's.
    public static func batch(
        depthMap: CVPixelBuffer,
        confidenceMap: CVPixelBuffer,
        capturedImage: CVPixelBuffer,
        intrinsics: simd_float3x3,
        imageResolution: CGSize,
        cameraToWorld: simd_float4x4,
        settings: Settings = Settings()
    ) -> Batch? {
        guard settings.isUsable,
              CVPixelBufferGetPixelFormatType(depthMap) == kCVPixelFormatType_DepthFloat32,
              CVPixelBufferGetPixelFormatType(confidenceMap) == kCVPixelFormatType_OneComponent8,
              CVPixelBufferGetPixelFormatType(capturedImage) == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
              CVPixelBufferGetPlaneCount(capturedImage) == 2,
              imageResolution.width >= 1, imageResolution.height >= 1,
              imageResolution.width.isFinite, imageResolution.height.isFinite
        else { return nil }
        let depthW = CVPixelBufferGetWidth(depthMap)
        let depthH = CVPixelBufferGetHeight(depthMap)
        guard depthW > 0, depthH > 0,
              CVPixelBufferGetWidth(confidenceMap) == depthW, CVPixelBufferGetHeight(confidenceMap) == depthH
        else { return nil }
        let imageW = CVPixelBufferGetWidthOfPlane(capturedImage, 0)
        let imageH = CVPixelBufferGetHeightOfPlane(capturedImage, 0)
        guard imageW > 0, imageH > 0,
              CVPixelBufferGetWidthOfPlane(capturedImage, 1) * 2 >= imageW - 1,
              CVPixelBufferGetHeightOfPlane(capturedImage, 1) * 2 >= imageH - 1
        else { return nil }

        // The intrinsics are for the captured image; the depth map is the same view in fewer pixels.
        let scaleX = Float(depthW) / Float(imageResolution.width)
        let scaleY = Float(depthH) / Float(imageResolution.height)
        let fx = intrinsics[0, 0] * scaleX
        let fy = intrinsics[1, 1] * scaleY
        let cx = intrinsics[2, 0] * scaleX
        let cy = intrinsics[2, 1] * scaleY
        guard fx > 0, fy > 0, fx.isFinite, fy.isFinite, cx.isFinite, cy.isFinite else { return nil }

        CVPixelBufferLockBaseAddress(depthMap, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(depthMap, .readOnly) }
        CVPixelBufferLockBaseAddress(confidenceMap, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(confidenceMap, .readOnly) }
        CVPixelBufferLockBaseAddress(capturedImage, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(capturedImage, .readOnly) }
        guard let depthBase = CVPixelBufferGetBaseAddress(depthMap),
              let confidenceBase = CVPixelBufferGetBaseAddress(confidenceMap),
              let lumaBase = CVPixelBufferGetBaseAddressOfPlane(capturedImage, 0),
              let chromaBase = CVPixelBufferGetBaseAddressOfPlane(capturedImage, 1)
        else { return nil }
        let depthRowBytes = CVPixelBufferGetBytesPerRow(depthMap)
        let confidenceRowBytes = CVPixelBufferGetBytesPerRow(confidenceMap)
        let lumaRowBytes = CVPixelBufferGetBytesPerRowOfPlane(capturedImage, 0)
        let chromaRowBytes = CVPixelBufferGetBytesPerRowOfPlane(capturedImage, 1)
        let chromaW = CVPixelBufferGetWidthOfPlane(capturedImage, 1)
        let chromaH = CVPixelBufferGetHeightOfPlane(capturedImage, 1)

        let minDepth = Float(settings.minDepthM)
        let maxDepth = Float(settings.maxDepthM)
        let step = settings.stride
        let room = min(settings.maxPoints, ((depthW + step - 1) / step) * ((depthH + step - 1) / step))
        // The positions as the bits of their Float32s, so the bytes are little-endian whatever the machine.
        var positionBits = [UInt32]()
        var colours = [UInt8]()
        var levels = [UInt8]()
        positionBits.reserveCapacity(room * 3)
        colours.reserveCapacity(room * 3)
        levels.reserveCapacity(room)
        var count = 0

        rows: for y in Swift.stride(from: 0, to: depthH, by: step) {
            let depthRow = (depthBase + y * depthRowBytes).assumingMemoryBound(to: Float32.self)
            let confidenceRow = (confidenceBase + y * confidenceRowBytes).assumingMemoryBound(to: UInt8.self)
            for x in Swift.stride(from: 0, to: depthW, by: step) {
                let z = depthRow[x]
                // NaN fails both comparisons, so a pixel with no reading is left out here.
                guard z >= minDepth, z <= maxDepth else { continue }
                let level = min(confidenceRow[x], 2)
                guard level >= settings.minConfidence else { continue }
                if count >= settings.maxPoints { break rows }

                // The pixel's centre, in the camera's OpenCV axes (x right, y down, z forward), then ARKit's (x right, y up, z back).
                let u = Float(x) + 0.5
                let v = Float(y) + 0.5
                let camera = SIMD3<Float>((u - cx) / fx * z, (v - cy) / fy * z, z)
                let point = world(camera, cameraToWorld)
                guard point.x.isFinite, point.y.isFinite, point.z.isFinite else { continue }

                // The captured image at the same place in the view: the depth map and the image see the same field.
                let column = min(imageW - 1, Int(u / Float(depthW) * Float(imageW)))
                let row = min(imageH - 1, Int(v / Float(depthH) * Float(imageH)))
                let luma = lumaBase.assumingMemoryBound(to: UInt8.self)[row * lumaRowBytes + column]
                let chromaColumn = min(chromaW - 1, column / 2)
                let chromaRow = min(chromaH - 1, row / 2)
                let chroma = (chromaBase + chromaRow * chromaRowBytes).assumingMemoryBound(to: UInt8.self)
                let colour = rgbOf(luma: luma, cb: chroma[chromaColumn * 2], cr: chroma[chromaColumn * 2 + 1])

                positionBits.append(point.x.bitPattern.littleEndian)
                positionBits.append(point.y.bitPattern.littleEndian)
                positionBits.append(point.z.bitPattern.littleEndian)
                colours.append(contentsOf: [colour.r, colour.g, colour.b])
                levels.append(level)
                count += 1
            }
        }
        guard count > 0 else { return nil }
        return Batch(
            count: count,
            xyz: positionBits.withUnsafeBytes { Data($0) },
            rgb: Data(colours),
            confidence: Data(levels),
            depthWidth: depthW,
            depthHeight: depthH,
            settings: settings
        )
    }

    /// A point in the camera's OpenCV axes (x right, y down, z forward: the way an image and its intrinsics are laid out) as a
    /// point in the AR session's world. ARKit's camera looks down its own -z with y up, so the point is (x, -y, -z) there, and the
    /// camera's transform carries it to the world (the same turn as Capture's ARKitCaptureSession).
    static func world(_ cameraPoint: SIMD3<Float>, _ cameraToWorld: simd_float4x4) -> SIMD3<Float> {
        let moved = cameraToWorld * SIMD4<Float>(cameraPoint.x, -cameraPoint.y, -cameraPoint.z, 1)
        return SIMD3<Float>(moved.x, moved.y, moved.z)
    }

    /// 8-bit full-range YCbCr (ITU-R BT.601, which ARKit's camera image is) as red, green and blue bytes.
    static func rgbOf(luma: UInt8, cb: UInt8, cr: UInt8) -> (r: UInt8, g: UInt8, b: UInt8) {
        let y = Float(luma)
        let blue = Float(cb) - 128
        let red = Float(cr) - 128
        func byte(_ value: Float) -> UInt8 { UInt8(max(0, min(255, value.rounded()))) }
        return (byte(y + 1.402 * red), byte(y - 0.344136 * blue - 0.714136 * red), byte(y + 1.772 * blue))
    }
}
