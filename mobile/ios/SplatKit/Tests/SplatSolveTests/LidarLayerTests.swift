// The LiDAR layer's points, read out of buffers built here: a depth map of a known wall, a confidence map, and a captured image whose
// colour is a known function of where in the view a pixel is. No LiDAR device and no ARKit: what is checked is the unprojection (a
// depth pixel back to where the wall is in the world, and back to the pixel it came from), the place in the colour image each point
// takes its colour from, the confidence and depth filters, the bytes the page reads, and a buffer in a format ARKit does not give.
// What a real depth map looks like (its noise, its holes at an edge, whether its pixels sit on the colour image's the way these do)
// is not checked here, and only a LiDAR iPhone or iPad can.
//
//   xcodebuild test -scheme SplatKit-Package -destination 'platform=macOS' -derivedDataPath <dir> -only-testing:SplatSolveTests/LidarLayerTests

import CoreGraphics
import CoreVideo
import Foundation
import XCTest
import simd
@testable import SplatSolve

final class LidarLayerTests: XCTestCase {
    // An iPhone's shapes: a 4:3 captured image, intrinsics for it, and a depth map of the same view in far fewer pixels.
    private let imageW = 1920
    private let imageH = 1440
    private let depthW = 256
    private let depthH = 192
    private let intrinsics = simd_float3x3(columns: (
        SIMD3<Float>(1450, 0, 0),
        SIMD3<Float>(0, 1450, 0),
        SIMD3<Float>(962, 718, 1)
    ))

    /// The camera: ARKit's axes (x right, y up, looking down -z), a little off every axis so no turn is the identity by luck.
    private func cameraToWorld() -> simd_float4x4 {
        let yaw = simd_quatf(angle: 30 * .pi / 180, axis: SIMD3<Float>(0, 1, 0))
        let pitch = simd_quatf(angle: -12 * .pi / 180, axis: SIMD3<Float>(1, 0, 0))
        let roll = simd_quatf(angle: 5 * .pi / 180, axis: SIMD3<Float>(0, 0, 1))
        var m = simd_float4x4(yaw * pitch * roll)
        m.columns.3 = SIMD4<Float>(1.5, 1.2, -0.5, 1)
        return m
    }

    // MARK: Buffers

    private func pixelBuffer(_ width: Int, _ height: Int, _ format: OSType) -> CVPixelBuffer {
        var buffer: CVPixelBuffer?
        let status = CVPixelBufferCreate(kCFAllocatorDefault, width, height, format, nil, &buffer)
        XCTAssertEqual(status, kCVReturnSuccess, "a \(width) x \(height) buffer of format \(format)")
        return buffer!
    }

    /// A depth map: `depth(x, y)` in metres for each pixel.
    private func depthMap(_ depth: (Int, Int) -> Float) -> CVPixelBuffer {
        let buffer = pixelBuffer(depthW, depthH, kCVPixelFormatType_DepthFloat32)
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        let base = CVPixelBufferGetBaseAddress(buffer)!
        let rowBytes = CVPixelBufferGetBytesPerRow(buffer)
        for y in 0..<depthH {
            let row = (base + y * rowBytes).assumingMemoryBound(to: Float32.self)
            for x in 0..<depthW { row[x] = depth(x, y) }
        }
        return buffer
    }

    private func confidenceMap(_ level: (Int, Int) -> UInt8) -> CVPixelBuffer {
        let buffer = pixelBuffer(depthW, depthH, kCVPixelFormatType_OneComponent8)
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        let base = CVPixelBufferGetBaseAddress(buffer)!
        let rowBytes = CVPixelBufferGetBytesPerRow(buffer)
        for y in 0..<depthH {
            let row = (base + y * rowBytes).assumingMemoryBound(to: UInt8.self)
            for x in 0..<depthW { row[x] = level(x, y) }
        }
        return buffer
    }

    /// What the captured image shows at the image pixel (x, y): red grows to the right, green downward, blue is flat.
    private func shown(_ x: Int, _ y: Int) -> (r: Double, g: Double, b: Double) {
        (255 * Double(x) / Double(imageW), 255 * Double(y) / Double(imageH), 64)
    }

    /// The captured image as ARKit gives it: full-range BT.601 YCbCr, luma at every pixel, chroma once a 2 x 2 block.
    private func capturedImage() -> CVPixelBuffer {
        let buffer = pixelBuffer(imageW, imageH, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange)
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        let luma = CVPixelBufferGetBaseAddressOfPlane(buffer, 0)!
        let lumaRowBytes = CVPixelBufferGetBytesPerRowOfPlane(buffer, 0)
        let chroma = CVPixelBufferGetBaseAddressOfPlane(buffer, 1)!
        let chromaRowBytes = CVPixelBufferGetBytesPerRowOfPlane(buffer, 1)
        func byte(_ v: Double) -> UInt8 { UInt8(max(0, min(255, v.rounded()))) }
        for y in 0..<imageH {
            let row = (luma + y * lumaRowBytes).assumingMemoryBound(to: UInt8.self)
            for x in 0..<imageW {
                let c = shown(x, y)
                row[x] = byte(0.299 * c.r + 0.587 * c.g + 0.114 * c.b)
            }
        }
        for y in 0..<(imageH / 2) {
            let row = (chroma + y * chromaRowBytes).assumingMemoryBound(to: UInt8.self)
            for x in 0..<(imageW / 2) {
                // The block's own colour, taken at its top-left pixel: the picture changes slowly, so the block's mean is no different.
                let c = shown(x * 2, y * 2)
                row[x * 2] = byte(128 - 0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b)
                row[x * 2 + 1] = byte(128 + 0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b)
            }
        }
        return buffer
    }

    // MARK: The wall

    /// A flat wall in the world, `distance` metres along `normal` from the origin, as a depth map from the camera: for each depth
    /// pixel the distance along the optical axis at which that pixel's ray meets it, which is what ARKit's depth map holds.
    private struct Wall {
        let normal: SIMD3<Float>
        let offset: Float
    }

    /// A wall 3 m ahead of the camera along its axis, facing it and turned a little off square, so that every depth pixel's ray meets it
    /// within the range a batch keeps (0.2 to 5 m) and its depth changes across the view.
    private func wallAhead(of camera: simd_float4x4) -> Wall {
        let forward = -SIMD3<Float>(camera.columns.2.x, camera.columns.2.y, camera.columns.2.z)
        let origin = SIMD3<Float>(camera.columns.3.x, camera.columns.3.y, camera.columns.3.z)
        let normal = simd_normalize(-forward + SIMD3<Float>(0.08, 0.05, 0))
        return Wall(normal: normal, offset: simd_dot(normal, origin + 3 * forward))
    }

    private func depthOfWall(_ wall: Wall, _ camera: simd_float4x4, _ x: Int, _ y: Int) -> Float {
        // Camera axes the pixel's ray is laid out in: OpenCV's (x right, y down, z forward), then ARKit's, then the world.
        let fx = intrinsics[0, 0] * Float(depthW) / Float(imageW)
        let fy = intrinsics[1, 1] * Float(depthH) / Float(imageH)
        let cx = intrinsics[2, 0] * Float(depthW) / Float(imageW)
        let cy = intrinsics[2, 1] * Float(depthH) / Float(imageH)
        let dx = (Float(x) + 0.5 - cx) / fx
        let dy = (Float(y) + 0.5 - cy) / fy
        let direction4 = camera * SIMD4<Float>(dx, -dy, -1, 0)
        let direction = SIMD3<Float>(direction4.x, direction4.y, direction4.z)
        let origin = SIMD3<Float>(camera.columns.3.x, camera.columns.3.y, camera.columns.3.z)
        // origin + t * direction is on the wall: normal . p = offset. With the direction's z component 1, t is the optical-axis depth.
        return (wall.offset - simd_dot(wall.normal, origin)) / simd_dot(wall.normal, direction)
    }

    private func floats(_ slice: Data) -> [Float] {
        let data = Data(slice)
        return stride(from: 0, to: data.count, by: 4).map { offset in
            let bits = data.subdata(in: offset..<(offset + 4)).withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) }
            return Float(bitPattern: UInt32(littleEndian: bits))
        }
    }

    func testAWallComesBackWhereItIsInTheWorldAndToThePixelItCameFrom() throws {
        let camera = cameraToWorld()
        let wall = wallAhead(of: camera)
        let depth = depthMap { self.depthOfWall(wall, camera, $0, $1) }
        let batch = try XCTUnwrap(LidarLayer.batch(
            depthMap: depth, confidenceMap: confidenceMap { _, _ in 2 }, capturedImage: capturedImage(),
            intrinsics: intrinsics, imageResolution: CGSize(width: imageW, height: imageH), cameraToWorld: camera))

        // Every fourth pixel of a 256 x 192 map, none dropped: 64 x 48.
        XCTAssertEqual(batch.count, 64 * 48)
        XCTAssertEqual(batch.depthWidth, 256)
        XCTAssertEqual(batch.depthHeight, 192)
        XCTAssertEqual(batch.settings, LidarLayer.Settings())
        let xyz = floats(batch.xyz)
        XCTAssertEqual(xyz.count, batch.count * 3)

        let toCamera = simd_inverse(camera)
        let fx = intrinsics[0, 0] * Float(depthW) / Float(imageW)
        let fy = intrinsics[1, 1] * Float(depthH) / Float(imageH)
        let cx = intrinsics[2, 0] * Float(depthW) / Float(imageW)
        let cy = intrinsics[2, 1] * Float(depthH) / Float(imageH)
        var worstOffWall: Float = 0
        var worstOffPixel: Float = 0
        for k in 0..<batch.count {
            let point = SIMD3<Float>(xyz[k * 3], xyz[k * 3 + 1], xyz[k * 3 + 2])
            worstOffWall = max(worstOffWall, abs(simd_dot(wall.normal, point) - wall.offset))
            // Back through the camera: ARKit's axes, then OpenCV's, then the pixel. Points come in rows, left to right.
            let inCamera = toCamera * SIMD4<Float>(point.x, point.y, point.z, 1)
            let u = fx * inCamera.x / -inCamera.z + cx
            let v = fy * -inCamera.y / -inCamera.z + cy
            worstOffPixel = max(worstOffPixel, abs(u - (Float(4 * (k % 64)) + 0.5)), abs(v - (Float(4 * (k / 64)) + 0.5)))
        }
        XCTAssertLessThan(worstOffWall, 1e-3, "every point is on the wall the depth map was made from, in metres")
        XCTAssertLessThan(worstOffPixel, 0.02, "and projects back to the depth pixel it was read at, in pixels")
    }

    func testEachPointTakesItsColourFromTheSamePlaceInTheCapturedImage() throws {
        let camera = cameraToWorld()
        let wall = wallAhead(of: camera)
        let batch = try XCTUnwrap(LidarLayer.batch(
            depthMap: depthMap { self.depthOfWall(wall, camera, $0, $1) }, confidenceMap: confidenceMap { _, _ in 2 },
            capturedImage: capturedImage(), intrinsics: intrinsics,
            imageResolution: CGSize(width: imageW, height: imageH), cameraToWorld: camera))
        XCTAssertEqual(batch.rgb.count, batch.count * 3)
        var worst = 0.0
        for k in 0..<batch.count {
            // The depth pixel (x, y), at the same fraction of the view in the captured image.
            let x = 4 * (k % 64)
            let y = 4 * (k / 64)
            let imageX = Int((Double(x) + 0.5) / Double(depthW) * Double(imageW))
            let imageY = Int((Double(y) + 0.5) / Double(depthH) * Double(imageH))
            let want = shown(imageX, imageY)
            let got = (r: Double(batch.rgb[k * 3]), g: Double(batch.rgb[k * 3 + 1]), b: Double(batch.rgb[k * 3 + 2]))
            worst = max(worst, abs(got.r - want.r), abs(got.g - want.g), abs(got.b - want.b))
        }
        // Rounding in two colour spaces and the chroma's block of four pixels: a few levels of 255, never a wrong place (a point read a
        // quarter of the view away would be a hundred levels out).
        XCTAssertLessThan(worst, 4, "the colour is the image's own at that place, to the nearest few levels")
    }

    // MARK: What is left out

    func testPointsBelowTheConfidenceFloorAreLeftOutAndTheLevelIsKept() throws {
        let camera = cameraToWorld()
        let wall = wallAhead(of: camera)
        let depth = depthMap { self.depthOfWall(wall, camera, $0, $1) }
        // Blocks of 32 pixels, cycling low, medium, high.
        let level: (Int, Int) -> UInt8 = { x, _ in UInt8((x / 32) % 3) }
        let image = capturedImage()
        let size = CGSize(width: imageW, height: imageH)
        let medium = try XCTUnwrap(LidarLayer.batch(depthMap: depth, confidenceMap: confidenceMap(level), capturedImage: image, intrinsics: intrinsics, imageResolution: size, cameraToWorld: camera))
        // 8 blocks of 32 columns in 256: columns of level 0 are 0-31, 96-127, 192-223, so a third and a bit are low.
        XCTAssertFalse(medium.confidence.contains(0), "low is below the default floor")
        XCTAssertEqual(Set(medium.confidence), [1, 2])
        let high = try XCTUnwrap(LidarLayer.batch(depthMap: depth, confidenceMap: confidenceMap(level), capturedImage: image, intrinsics: intrinsics, imageResolution: size, cameraToWorld: camera, settings: LidarLayer.Settings(minConfidence: 2)))
        XCTAssertEqual(Set(high.confidence), [2])
        XCTAssertLessThan(high.count, medium.count)
        let all = try XCTUnwrap(LidarLayer.batch(depthMap: depth, confidenceMap: confidenceMap(level), capturedImage: image, intrinsics: intrinsics, imageResolution: size, cameraToWorld: camera, settings: LidarLayer.Settings(minConfidence: 0)))
        XCTAssertEqual(Set(all.confidence), [0, 1, 2])
        // 64 columns in rows of the stride: the 32-pixel blocks are 8 columns of points each, 24 of 64 columns are level 0, 24 are 1, 16 are 2.
        XCTAssertEqual(all.count, 64 * 48)
        XCTAssertEqual(medium.count, (24 + 16) * 48)
        XCTAssertEqual(high.count, 16 * 48)
    }

    func testDepthOutsideTheRangeAndPixelsWithNoReadingAreLeftOut() throws {
        // One value to a column of points: below the range, on its edges, above it, and the readings a depth map holds for "none".
        let values: [Float] = [0.1, 0.2, 1.0, 5.0, 5.01, .nan, 0, -1, .infinity]
        let depth = depthMap { x, _ in values[(x / 4) % values.count] }
        let batch = try XCTUnwrap(LidarLayer.batch(
            depthMap: depth, confidenceMap: confidenceMap { _, _ in 2 }, capturedImage: capturedImage(), intrinsics: intrinsics,
            imageResolution: CGSize(width: imageW, height: imageH), cameraToWorld: matrix_identity_float4x4))
        // Columns of points 0...63 cycle the nine values: those at indices 1, 2 and 3 (0.2, 1.0 and 5.0) are the ones inside the range.
        var kept = 0
        for column in 0..<64 where [1, 2, 3].contains(column % values.count) { kept += 1 }
        XCTAssertEqual(batch.count, kept * 48)
        // With the camera at the origin and no turn, a point's distance along z is its depth: the world is ARKit's axes, z toward the viewer.
        let xyz = floats(batch.xyz)
        for k in 0..<batch.count {
            let z = -xyz[k * 3 + 2]
            XCTAssertTrue([0.2, 1.0, 5.0].contains { abs($0 - z) < 1e-4 }, "a kept point is at one of the depths in range, not \(z)")
        }
    }

    func testStrideAndTheCapChooseWhichPixelsAreRead() throws {
        let depth = depthMap { _, _ in 2 }
        let image = capturedImage()
        let confidence = confidenceMap { _, _ in 2 }
        let size = CGSize(width: imageW, height: imageH)
        let coarse = try XCTUnwrap(LidarLayer.batch(depthMap: depth, confidenceMap: confidence, capturedImage: image, intrinsics: intrinsics, imageResolution: size, cameraToWorld: cameraToWorld(), settings: LidarLayer.Settings(stride: 8)))
        XCTAssertEqual(coarse.count, 32 * 24)
        // Every pixel is 49,152 points: more than a batch holds by default, which keeps one event under the page's limit of 50,000.
        let held = try XCTUnwrap(LidarLayer.batch(depthMap: depth, confidenceMap: confidence, capturedImage: image, intrinsics: intrinsics, imageResolution: size, cameraToWorld: cameraToWorld(), settings: LidarLayer.Settings(stride: 1)))
        XCTAssertEqual(held.count, LidarLayer.Settings().maxPoints)
        XCTAssertLessThan(held.count, 50_000)
        let every = try XCTUnwrap(LidarLayer.batch(depthMap: depth, confidenceMap: confidence, capturedImage: image, intrinsics: intrinsics, imageResolution: size, cameraToWorld: cameraToWorld(), settings: LidarLayer.Settings(stride: 1, maxPoints: 100_000)))
        XCTAssertEqual(every.count, 256 * 192)
        let capped = try XCTUnwrap(LidarLayer.batch(depthMap: depth, confidenceMap: confidence, capturedImage: image, intrinsics: intrinsics, imageResolution: size, cameraToWorld: cameraToWorld(), settings: LidarLayer.Settings(maxPoints: 100)))
        XCTAssertEqual(capped.count, 100)
        // The first hundred of the full batch, in the same order: the cap cuts the end, it does not thin.
        let full = try XCTUnwrap(LidarLayer.batch(depthMap: depth, confidenceMap: confidence, capturedImage: image, intrinsics: intrinsics, imageResolution: size, cameraToWorld: cameraToWorld()))
        XCTAssertEqual(capped.xyz, full.xyz.prefix(100 * 12))
        XCTAssertEqual(capped.rgb, full.rgb.prefix(100 * 3))
    }

    // MARK: What the page reads

    func testTheBytesAreLittleEndianFloatsAndOneBytePerChannelAndPerConfidence() throws {
        let camera = matrix_identity_float4x4
        // Every depth pixel 1 m away, the camera at the origin looking down -z: the pixel at the principal point is straight ahead.
        let depth = depthMap { _, _ in 1 }
        let batch = try XCTUnwrap(LidarLayer.batch(
            depthMap: depth, confidenceMap: confidenceMap { _, _ in 2 }, capturedImage: capturedImage(), intrinsics: intrinsics,
            imageResolution: CGSize(width: imageW, height: imageH), cameraToWorld: camera, settings: LidarLayer.Settings(stride: 64)))
        XCTAssertEqual(batch.count, 4 * 3)
        XCTAssertEqual(batch.xyz.count, batch.count * 12)
        XCTAssertEqual(batch.rgb.count, batch.count * 3)
        XCTAssertEqual(batch.confidence.count, batch.count)
        // The first point is the depth pixel (0, 0): up and to the left of the view, so x < 0, y > 0 (ARKit's y is up), z = -1.
        let first = floats(batch.xyz.prefix(12))
        XCTAssertLessThan(first[0], 0)
        XCTAssertGreaterThan(first[1], 0)
        XCTAssertEqual(first[2], -1, accuracy: 1e-6)
        // Its bytes, one by one: a little-endian Float32 is what the page's DataView reads with `true`.
        let z = Array(batch.xyz.prefix(12).suffix(4))
        XCTAssertEqual(z, [0x00, 0x00, 0x80, 0xBF], "-1.0f")
    }

    func testABufferThatIsNotWhatARKitGivesGivesNothing() {
        let size = CGSize(width: imageW, height: imageH)
        let depth = depthMap { _, _ in 2 }
        let confidence = confidenceMap { _, _ in 2 }
        let image = capturedImage()
        let camera = cameraToWorld()
        func read(_ depth: CVPixelBuffer, _ confidence: CVPixelBuffer, _ image: CVPixelBuffer, _ settings: LidarLayer.Settings = LidarLayer.Settings(), _ resolution: CGSize? = nil) -> LidarLayer.Batch? {
            LidarLayer.batch(depthMap: depth, confidenceMap: confidence, capturedImage: image, intrinsics: intrinsics, imageResolution: resolution ?? size, cameraToWorld: camera, settings: settings)
        }
        XCTAssertNotNil(read(depth, confidence, image), "the control: the same buffers, in the right formats, read")
        XCTAssertNil(read(pixelBuffer(depthW, depthH, kCVPixelFormatType_32BGRA), confidence, image), "a depth map that is not Float32 metres")
        XCTAssertNil(read(depth, pixelBuffer(depthW, depthH, kCVPixelFormatType_32BGRA), image), "a confidence map that is not one byte a pixel")
        XCTAssertNil(read(depth, pixelBuffer(depthW / 2, depthH / 2, kCVPixelFormatType_OneComponent8), image), "a confidence map the size of another depth map")
        XCTAssertNil(read(depth, confidence, pixelBuffer(imageW, imageH, kCVPixelFormatType_32BGRA)), "a captured image that is not two planes of YCbCr")
        XCTAssertNil(read(depth, confidence, image, LidarLayer.Settings(stride: 0)), "a stride of nothing")
        XCTAssertNil(read(depth, confidence, image, LidarLayer.Settings(minConfidence: 3)), "a confidence ARKit has no level for")
        XCTAssertNil(read(depth, confidence, image, LidarLayer.Settings(minDepthM: 5, maxDepthM: 1)), "a range that is not one")
        XCTAssertNil(read(depth, confidence, image, LidarLayer.Settings(), CGSize(width: 0, height: 1440)), "an image of no width")
        // A depth map with nothing in range leaves nothing to send, and says so with nil, not an empty batch.
        XCTAssertNil(read(depthMap { _, _ in 9 }, confidence, image), "no pixel in range")
        XCTAssertNil(read(depth, confidenceMap { _, _ in 0 }, image), "no pixel of the confidence asked for")
    }

    func testTheColourMatrixIsBT601FullRange() {
        // Mid grey has no chroma: it is the same in every channel.
        XCTAssertTrue(LidarLayer.rgbOf(luma: 128, cb: 128, cr: 128) == (128, 128, 128))
        XCTAssertTrue(LidarLayer.rgbOf(luma: 0, cb: 128, cr: 128) == (0, 0, 0))
        XCTAssertTrue(LidarLayer.rgbOf(luma: 255, cb: 128, cr: 128) == (255, 255, 255))
        // The forward conversion of pure red, green and blue (Y = .299 R + .587 G + .114 B, Cb and Cr from B - Y and R - Y) read back.
        func near(_ got: (r: UInt8, g: UInt8, b: UInt8), _ want: (Int, Int, Int), file: StaticString = #filePath, line: UInt = #line) {
            XCTAssertLessThanOrEqual(abs(Int(got.r) - want.0), 2, "red", file: file, line: line)
            XCTAssertLessThanOrEqual(abs(Int(got.g) - want.1), 2, "green", file: file, line: line)
            XCTAssertLessThanOrEqual(abs(Int(got.b) - want.2), 2, "blue", file: file, line: line)
        }
        near(LidarLayer.rgbOf(luma: 76, cb: 85, cr: 255), (255, 0, 0))
        near(LidarLayer.rgbOf(luma: 150, cb: 44, cr: 21), (0, 255, 0))
        near(LidarLayer.rgbOf(luma: 29, cb: 255, cr: 107), (0, 0, 255))
        // Out of gamut does not wrap: the channels clamp.
        let over = LidarLayer.rgbOf(luma: 255, cb: 255, cr: 255)
        XCTAssertEqual(over.r, 255)
        XCTAssertEqual(over.b, 255)
        let under = LidarLayer.rgbOf(luma: 0, cb: 0, cr: 0)
        XCTAssertEqual(under.r, 0)
        XCTAssertEqual(under.b, 0)
    }

    func testTheWorldIsTheCamerasTransformOfARKitsAxes() {
        // A point 2 m in front of the camera on its axis, as the depth map's OpenCV axes say it (z forward): in ARKit's camera it is
        // 2 m down -z, and the camera at (1, 2, 3) with no turn puts it at (1, 2, 1).
        var m = matrix_identity_float4x4
        m.columns.3 = SIMD4<Float>(1, 2, 3, 1)
        XCTAssertEqual(LidarLayer.world(SIMD3<Float>(0, 0, 2), m), SIMD3<Float>(1, 2, 1))
        // Down in the image is down in the world for an upright camera: OpenCV's +y is ARKit's -y.
        XCTAssertEqual(LidarLayer.world(SIMD3<Float>(0, 1, 0), m), SIMD3<Float>(1, 1, 3))
        // Right in the image is right: +x stays +x.
        XCTAssertEqual(LidarLayer.world(SIMD3<Float>(1, 0, 0), m), SIMD3<Float>(2, 2, 3))
    }

    /// Not an assertion about speed on a phone, which this is not: a bound loose enough to hold on a busy Mac, so a batch that took
    /// seconds (a copy of a frame, a loop gone quadratic) is caught. The plugin reads one on the main queue, twice a second.
    func testAFullBatchIsCheap() throws {
        let camera = cameraToWorld()
        let wall = wallAhead(of: camera)
        let depth = depthMap { self.depthOfWall(wall, camera, $0, $1) }
        let confidence = confidenceMap { _, _ in 2 }
        let image = capturedImage()
        let size = CGSize(width: imageW, height: imageH)
        let start = Date()
        for _ in 0..<20 {
            XCTAssertNotNil(LidarLayer.batch(depthMap: depth, confidenceMap: confidence, capturedImage: image, intrinsics: intrinsics, imageResolution: size, cameraToWorld: camera))
        }
        let each = Date().timeIntervalSince(start) / 20
        print("[LidarLayerTests] a 256 x 192 batch at stride 4 took \(each * 1000) ms on this machine")
        XCTAssertLessThan(each, 0.25)
    }
}
