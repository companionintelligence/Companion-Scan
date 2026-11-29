// The solve's logic that needs no GPU training: settings, progress, the capture check, the splat store and the
// coordinates of an exported splat.
//
//   xcodebuild test -scheme SplatKit-Package -destination 'platform=macOS' -derivedDataPath <dir>

import Capture
import Foundation
import MLX
@testable import Trainer
import XCTest
import simd
import spz
@testable import SplatSolve

final class SplatSolveCoreTests: XCTestCase {
    private var scratch: URL!

    override func setUpWithError() throws {
        scratch = FileManager.default.temporaryDirectory.appendingPathComponent("splatsolve-tests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: scratch)
    }

    func testSettingsFollowTheMemoryTiers() {
        let eight = SolveSettings.forDevice(physicalMemory: 8_000_000_000)
        XCTAssertEqual(eight, SolveSettings(maxFrames: 600, targetMaxDim: 1080, gaussianCap: 300_000))
        XCTAssertEqual(SolveSettings.forDevice(physicalMemory: 6_000_000_000).gaussianCap, 200_000)
        let four = SolveSettings.forDevice(physicalMemory: 4_000_000_000)
        XCTAssertEqual(four.maxFrames, 250)
        XCTAssertNotNil(four.cacheLimitBytes)
        XCTAssertEqual(eight.iterations(frameCount: 300), CaptureTraining.recommendedIterations(frameCount: 300, mvs: true))
    }

    func testHighQualityNeedsTheMemoryAndTrainsLonger() {
        XCTAssertNil(SolveSettings.high(physicalMemory: 8_000_000_000))
        XCTAssertEqual(SolveSettings.forDevice(physicalMemory: 8_000_000_000, quality: .high),
                       SolveSettings.forDevice(physicalMemory: 8_000_000_000), "falls back to standard without the memory")
        let phone = SolveSettings.forDevice(physicalMemory: 11_800_000_000, quality: .high)
        XCTAssertEqual(phone.targetMaxDim, 1440)
        XCTAssertEqual(phone.gaussianCap, 600_000)
        let standard = CaptureTraining.recommendedIterations(frameCount: 300, mvs: true)
        XCTAssertGreaterThan(phone.iterations(frameCount: 300), standard)
        XCTAssertEqual(phone.trainingViewCap(frameCount: 300), 180)
        XCTAssertEqual(phone.finalResample?.num, 1)
        XCTAssertEqual(phone.initialGaussians, 300_000, "a short first step on a phone")
        #if os(macOS)
        let mac = SolveSettings.forDevice(physicalMemory: 96_000_000_000, quality: .high)
        XCTAssertEqual(mac.targetMaxDim, 1920)
        XCTAssertEqual(mac.trainingViewCap(frameCount: 300), 0, "every view")
        XCTAssertEqual(mac.fineResample.num, mac.fineResample.den, "full resolution")
        XCTAssertGreaterThanOrEqual(mac.iterations(frameCount: 300), 12_000)
        #endif
        let plain = SolveSettings.forDevice(physicalMemory: 8_000_000_000)
        XCTAssertNil(plain.trainingViewCap(frameCount: 300))
        XCTAssertNil(plain.finalResample)
    }

    func testTheChunkedNeighbourSearchMatchesBruteForce() throws {
        var generator = SystemRandomNumberGenerator()
        let n = 9_000
        let flat = (0..<n * 3).map { _ in Float.random(in: -2...2, using: &generator) }
        let points = MLXArray(flat, [n, 3])
        let brute = GaussianModel.knnBruteForce(points, k: 3)
        let chunked = try XCTUnwrap(GaussianModel.knnGrid(points, k: 3, chunk: 2_048))
        let expected = brute.distances.asArray(Float.self)
        let got = chunked.distances.asArray(Float.self)
        XCTAssertEqual(chunked.indices.shape, [n, 3])
        XCTAssertEqual(got.count, expected.count)
        for (a, b) in zip(got, expected) { XCTAssertEqual(a, b, accuracy: 1e-4) }
    }

    func testProgressReadsTheTrainerLog() {
        var progress = SolveProgress(iterations: 1000, now: 0)
        XCTAssertEqual(progress.stage, .reading)
        progress.note("[timing] intake(outlier+quality+flow) = 3.10s", now: 3)
        XCTAssertEqual(progress.stage, .poses)
        progress.note("[timing] BA+geomrefine(ORB/match/loop/triangulate/BA/undistort) = 9.00s", now: 12)
        XCTAssertEqual(progress.stage, .depth)
        progress.note("[timing] MVS(total) = 4.00s", now: 16)
        progress.note("[timing] === pre-training total = 1.00s (training starts) ===", now: 17)
        XCTAssertEqual(progress.stage, .training)
        let before = progress.fraction(now: 17)
        progress.note("iter 500: loss 0.04210 (smooth 0.04300, w=40)  (20000 gaussians)  (capture_000001.png)", now: 20)
        XCTAssertEqual(progress.iteration, 500)
        XCTAssertGreaterThan(progress.fraction(now: 20), before)
        XCTAssertEqual(progress.fraction(now: 20), 0.15 + 0.8 * 0.5, accuracy: 1e-9)
        progress.note("iter 999: loss 0.03000 (smooth 0.03100, w=40)  (20000 gaussians)  (capture_000002.png)", now: 30)
        XCTAssertEqual(progress.stage, .exporting)
        XCTAssertGreaterThanOrEqual(progress.fraction(now: 30), 0.95)
        XCTAssertLessThanOrEqual(progress.fraction(now: 1000), 1)
    }

    func testCaptureSummaryRefusesWhatTrainingCannotUse() {
        XCTAssertNotNil(CaptureSummary(total: 5, kept: 5, blurred: 0, badlyExposed: 0, views: 5).refusal)
        XCTAssertNotNil(CaptureSummary(total: 80, kept: 80, blurred: 0, badlyExposed: 0, views: 3).refusal, "turned, not walked")
        let short = CaptureSummary(total: 40, kept: 30, blurred: 8, badlyExposed: 3, views: 25)
        XCTAssertNil(short.refusal)
        XCTAssertNotNil(short.warning)
        XCTAssertEqual(short.detail, "Left out of training: 8 blurred · 3 too dark or bright")
        XCTAssertNil(CaptureSummary(total: 200, kept: 200, blurred: 0, badlyExposed: 0, views: 150).detail)
    }

    func testStoreKeepsFinishedSplatsOnlyAndRefusesPathsAsIDs() throws {
        let store = SplatStore(root: scratch.appendingPathComponent("splats"))
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let first = try store.makeFolder(date: date)
        let second = try store.makeFolder(date: date)
        XCTAssertNotEqual(first, second)
        XCTAssertTrue(first.hasPrefix("splat-"))
        XCTAssertTrue(store.list().isEmpty, "a folder without its record is not a splat")

        try Data("ply".utf8).write(to: store.url(first, "ply"))
        let record = SplatRecord(
            id: first, createdAt: date, plyFile: "\(first).ply", spzFile: "\(first).spz", thumbnailFile: nil,
            thumbnailQuarterTurns: 1, gaussianCount: 10, backgroundSplatCount: 2, frameCount: 40, iterations: 500,
            durationSeconds: 60, center: [0, 0, 0], radius: 1, viewFrom: nil)
        try store.save(record)
        XCTAssertEqual(store.list(), [record])
        XCTAssertEqual(store.shareFiles(id: first).map(\.lastPathComponent), ["\(first).ply"])
        XCTAssertGreaterThan(store.size(id: first), 0)
        XCTAssertEqual(try store.root.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)

        for id in ["", "..", "../x", "a/b", "/etc", ".hidden", String(repeating: "a", count: 65)] {
            XCTAssertFalse(SplatStore.isValidID(id), id)
            XCTAssertNil(store.record(id: id))
            XCTAssertTrue(store.shareFiles(id: id).isEmpty)
        }
        try store.delete(id: first)
        XCTAssertTrue(store.list().isEmpty)
    }

    func testAnExportedSPZStandsUpInTheViewerWhereTheMetadataSays() throws {
        // Gaussians at known places of ARKit's world (Y up), written as the trainer writes a capture.
        let arkit: [SIMD3<Float>] = [SIMD3(0.5, 1.0, -2.0), SIMD3(-1.5, 0.25, 0.75), SIMD3(0.0, -1.2, -0.5)]
        let n = arkit.count
        let table = SplatTable(
            positions: arkit.flatMap { [$0.x, $0.y, $0.z] }, logScales: Array(repeating: -3, count: n * 3),
            quats: (0..<n).flatMap { _ in [Float(1), 0, 0, 0] }, logitOpacities: Array(repeating: 2, count: n),
            sh0: Array(repeating: 0.1, count: n * 3), shRest: [], shDegree: 0, backgroundCount: 1)
        let ply = scratch.appendingPathComponent("a.ply")
        try PLYWriter.write(table.turnedAboutZ(), to: ply, comments: [PLYAxes.turnedComment])
        try PLYWriter.writeBackgroundSidecar(splatCount: 1, siblingOf: ply)

        let read = try SplatTable.readPLY(url: ply)
        XCTAssertEqual(read.backgroundCount, 1)
        let spzURL = scratch.appendingPathComponent("a.spz")
        try SplatExporter.write(read, format: .spz, to: spzURL)
        let cloud = try loadSpz(from: spzURL)   // raw stored coordinates, as a three.js loader reads them
        XCTAssertEqual(Int(cloud.numPoints), n)
        for (i, p) in arkit.enumerated() {
            let expected = SplatGeometry.spzFromARKit(p)
            let stored = SIMD3(cloud.positions[i * 3], cloud.positions[i * 3 + 1], cloud.positions[i * 3 + 2])
            XCTAssertLessThan(simd_distance(stored, expected), 0.002, "splat \(i): \(stored) vs \(expected)")
            let fromPLY = SplatGeometry.spzFromPLY(SIMD3(read.positions[i * 3], read.positions[i * 3 + 1], read.positions[i * 3 + 2]))
            XCTAssertLessThan(simd_distance(fromPLY, expected), 1e-5)
        }
        XCTAssertEqual(SplatGeometry.spzFromARKit(SIMD3(0, 1, 0)).y, 1, "up stays up")
    }

    func testForegroundBoundsIgnoreFarSplats() throws {
        var positions: [Float] = []
        for i in 0..<100 { positions += [Float(i % 10) * 0.1, Float(i / 10) * 0.1, 0] }
        positions += [500, 500, 500]
        let bounds = try XCTUnwrap(SplatGeometry.foregroundBounds(positions: positions, count: 101))
        XCTAssertLessThan(simd_distance(bounds.center, SIMD3(0.45, 0.45, 0)), 0.1)
        XCTAssertLessThan(bounds.radius, 1)
        XCTAssertNil(SplatGeometry.foregroundBounds(positions: [], count: 0))
    }

    func testUprightQuarterTurnsFromTheCameraPose() {
        // World→camera rows: right, down, forward (OpenCV). The camera looks along -Z of a Y-up world.
        func viewmat(right: SIMD3<Float>, down: SIMD3<Float>, forward: SIMD3<Float>) -> [Float] {
            [right.x, right.y, right.z, 0, down.x, down.y, down.z, 0, forward.x, forward.y, forward.z, 0, 0, 0, 0, 1]
        }
        let forward = SIMD3<Float>(0, 0, -1)
        XCTAssertEqual(SplatGeometry.uprightQuarterTurns(viewmat: viewmat(right: [1, 0, 0], down: [0, -1, 0], forward: forward)), 0)
        // A portrait iPhone: the sensor's x axis points down in the world.
        XCTAssertEqual(SplatGeometry.uprightQuarterTurns(viewmat: viewmat(right: [0, -1, 0], down: [-1, 0, 0], forward: forward)), 1)
        XCTAssertEqual(SplatGeometry.uprightQuarterTurns(viewmat: viewmat(right: [-1, 0, 0], down: [0, 1, 0], forward: forward)), 2)
        XCTAssertEqual(SplatGeometry.uprightQuarterTurns(viewmat: viewmat(right: [0, 1, 0], down: [1, 0, 0], forward: forward)), 3)
        XCTAssertEqual(SplatGeometry.uprightQuarterTurns(viewmat: viewmat(right: [1, 0, 0], down: [0, 0, 1], forward: [0, -1, 0])), 1,
                       "looking straight down: the portrait default")
    }

    func testCameraCenterMatchesTheTrainers() {
        let viewmat: [Float] = [0, 0, -1, 0.5, 0, -1, 0, 1.0, -1, 0, 0, 2.0, 0, 0, 0, 1]
        XCTAssertEqual(SplatGeometry.cameraCenter(viewmat: viewmat), FrameSubsampler.cameraCenter(viewmat: viewmat))
    }

    func testPendingCaptureHasNothingUntilOneIsSaved() throws {
        let pending = PendingCapture(root: scratch.appendingPathComponent("pending"))
        XCTAssertNil(pending.item())
        let url = try pending.prepare()
        XCTAssertNil(pending.item(), "an empty folder is not a capture")
        XCTAssertEqual(url.deletingLastPathComponent().standardizedFileURL, pending.root.standardizedFileURL)
        pending.remove()
        XCTAssertFalse(FileManager.default.fileExists(atPath: pending.root.path))
    }
}
