// What a solve does when it cannot make a splat: it says why, in words, and keeps the capture for another try, where
// upstream stops the whole process with a precondition. None of these trains: they stop before training, or never
// reach it. The one that trains is in SplatSolveEndToEndTests, which runs only when asked.
//
//   xcodebuild test -scheme SplatKit-Package -destination 'platform=macOS' -derivedDataPath <dir> \
//     -only-testing:SplatSolveTests/SolveGuardTests

import Foundation
import MLX
import Trainer
import XCTest
import simd
@testable import Capture
@testable import SplatSolve

final class SolveGuardTests: XCTestCase {
    private var scratch: URL!

    override func setUpWithError() throws {
        scratch = FileManager.default.temporaryDirectory.appendingPathComponent("splatsolve-guards-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: scratch)
    }

    // MARK: - A capture that cannot be trained

    private static let identity: [Float] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

    /// A frame of a few grey pixels: enough for the checks that stop before any picture is read.
    private func frame(viewmat: [Float], at time: Double) -> CapturedFrame {
        CapturedFrame(
            image: MLXArray([UInt8](repeating: 128, count: 8 * 6 * 3), [6, 8, 3]), viewmat: viewmat,
            intrinsics: (10, 10, 4, 3), width: 8, height: 6, timestamp: time)
    }

    private func scene(frames: Int, viewmat: [Float]) -> CapturedScene {
        CapturedScene(frames: (0..<frames).map { frame(viewmat: viewmat, at: Double($0)) }, sparsePoints: [])
    }

    func testACaptureWithNoFramesIsRefusedNotTrapped() {
        XCTAssertThrowsError(try CaptureTraining.prepareGeometry(scene: scene(frames: 0, viewmat: Self.identity), log: { _ in })) {
            XCTAssertEqual($0 as? CaptureTrainingError, .noFrames)
        }
    }

    func testFramesWithNoUsablePositionAreAllDroppedAndTheCaptureIsRefused() {
        // ARKit's tracking can fail with positions that are not numbers. They are dropped, all of them, before anything
        // is solved from them.
        let corrupt = scene(frames: 4, viewmat: [Float](repeating: .nan, count: 16))
        var log: [String] = []
        XCTAssertThrowsError(try CaptureTraining.filterFrames(
            scene: corrupt, frameQualityFilter: .init(), opticalFlowDiagnostics: .init(), flowSoftWeight: .init(),
            log: { log.append($0) })
        ) {
            XCTAssertEqual($0 as? CaptureTrainingError, .everyFrameHadACorruptPose)
        }
        XCTAssertTrue(log.contains { $0.contains("dropped 4 / 4 frames") }, "\(log)")
        // The whole preparation stops at the same place, and so does a solve (SolveGuardTests below).
        XCTAssertThrowsError(try CaptureTraining.prepareGeometry(scene: corrupt, log: { _ in })) {
            XCTAssertEqual($0 as? CaptureTrainingError, .everyFrameHadACorruptPose)
        }
    }

    func testAFewFramesWithGoodPositionsPassTheIntakeChecks() throws {
        // The guards do not turn away what upstream accepted: frames with a position are kept (the filter's own
        // choices past that are upstream's, and need pictures to judge).
        var log: [String] = []
        let kept = try CaptureTraining.filterFrames(
            scene: scene(frames: 3, viewmat: Self.identity), frameQualityFilter: .init(enabled: false),
            opticalFlowDiagnostics: .init(enabled: false), flowSoftWeight: .init(enabled: false), log: { log.append($0) })
        XCTAssertEqual(kept.scene.frames.count, 3, "\(log)")
    }

    func testNoSeedCloudsIsAnErrorNotATrap() {
        XCTAssertThrowsError(try CaptureTraining.concatenateSeedClouds([], log: { _ in })) {
            XCTAssertEqual($0 as? CaptureTrainingError, .noSeedPoints)
        }
    }

    func testEachRefusalIsSaidInWordsThatDifferFromTheOthers() {
        let all: [CaptureTrainingError] = [
            .noFrames, .everyFrameHadACorruptPose, .everyFrameFailedTheQualityFilter, .noSeedPoints,
        ]
        let words = all.map(\.description)
        XCTAssertEqual(Set(words).count, all.count)
        for text in words {
            XCTAssertTrue(text.hasSuffix("."), text)
            XCTAssertFalse(text.lowercased().contains("precondition"), text)
        }
    }

    // MARK: - A splat with nothing in it

    /// A table of `foreground` Gaussians of a scene and `background` of the shell that ends it.
    private func table(foreground: Int, background: Int) -> SplatTable {
        let n = foreground + background
        return SplatTable(
            positions: (0..<n * 3).map { Float($0 % 9) * 0.1 }, logScales: [Float](repeating: -4, count: n * 3),
            quats: (0..<n).flatMap { _ in [Float(1), 0, 0, 0] }, logitOpacities: [Float](repeating: 1, count: n),
            sh0: [Float](repeating: 0.2, count: n * 3), shRest: [], shDegree: 0, backgroundCount: background)
    }

    /// A trained splat's PLY and the count of its shell, in a store, as training leaves them.
    private func trained(_ store: SplatStore, foreground: Int, background: Int) throws -> String {
        let id = try store.makeFolder()
        let ply = store.url(id, "ply")
        try PLYWriter.write(table(foreground: foreground, background: background), to: ply)
        try PLYWriter.writeBackgroundSidecar(splatCount: background, siblingOf: ply)
        return id
    }

    func testASplatWithNothingInItIsRefusedNotPackaged() throws {
        let store = SplatStore(root: scratch.appendingPathComponent("splats"))
        let floor = SplatPackager.minimumForeground
        XCTAssertEqual(floor, 1_000)

        let nothing = try trained(store, foreground: 3, background: 200)
        XCTAssertThrowsError(try SplatPackager.package(
            id: nothing, store: store, createdAt: Date(), frameCount: 40, iterations: 500, duration: 1)
        ) {
            XCTAssertEqual($0 as? SplatSolver.Failure, .emptySplat(foreground: 3, minimum: floor))
            XCTAssertTrue("\($0)".contains("came out empty"), "\($0)")
        }
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.url(nothing, "spz").path), "no SPZ of an empty splat")
        XCTAssertTrue(store.list().isEmpty, "and no record of it")

        // The shell is not the scene: a table of nothing but shell is as empty as one with no rows.
        let shell = try trained(store, foreground: 0, background: floor + 500)
        XCTAssertThrowsError(try SplatPackager.package(
            id: shell, store: store, createdAt: Date(), frameCount: 40, iterations: 500, duration: 1)
        ) {
            XCTAssertEqual($0 as? SplatSolver.Failure, .emptySplat(foreground: 0, minimum: floor))
        }

        // One short of the floor is refused and the floor itself is a splat.
        let almost = try trained(store, foreground: floor - 1, background: 200)
        XCTAssertThrowsError(try SplatPackager.package(
            id: almost, store: store, createdAt: Date(), frameCount: 40, iterations: 500, duration: 1)
        ) {
            XCTAssertEqual($0 as? SplatSolver.Failure, .emptySplat(foreground: floor - 1, minimum: floor))
        }
        let enough = try trained(store, foreground: floor, background: 200)
        let record = try SplatPackager.package(
            id: enough, store: store, createdAt: Date(), frameCount: 40, iterations: 500, duration: 1)
        XCTAssertEqual(record.gaussianCount, floor + 200)
        XCTAssertEqual(record.backgroundSplatCount, 200)
        XCTAssertEqual(store.list().map(\.id), [enough])
        XCTAssertTrue(FileManager.default.fileExists(atPath: store.url(enough, "spz").path))
    }

    // MARK: - Why the last solve stopped

    func testTheNoteOfAFailureSitsBesideTheCaptureAndLeavesItAlone() throws {
        let pending = PendingCapture(root: scratch.appendingPathComponent("pending"))
        XCTAssertNil(pending.lastFailure())
        let url = try pending.prepare()
        _ = try CaptureDatasetStore.save(scene(frames: 3, viewmat: Self.identity), to: url)
        XCTAssertEqual(pending.item()?.frameCount, 3)

        let when = Date(timeIntervalSince1970: 1_800_000_000)
        pending.markFailed("The GPU stopped the solve", date: when)
        XCTAssertEqual(pending.lastFailure(), PendingCapture.Failure(message: "The GPU stopped the solve", date: when))
        XCTAssertEqual(pending.item()?.frameCount, 3, "the capture is as it was")
        XCTAssertEqual(
            try FileManager.default.contentsOfDirectory(atPath: pending.root.path).sorted(),
            ["capture.dataset", "last-solve-failed.json"])

        // A later failure replaces the note, and it is a line, not a log.
        pending.markFailed(String(repeating: "x", count: 5_000))
        XCTAssertEqual(pending.lastFailure()?.message.count, PendingCapture.maxFailureCharacters)

        pending.clearFailure()
        XCTAssertNil(pending.lastFailure())
        XCTAssertEqual(pending.item()?.frameCount, 3, "forgetting why keeps the frames")

        // A note nobody can read is no note.
        try Data("{".utf8).write(to: pending.root.appendingPathComponent("last-solve-failed.json"))
        XCTAssertNil(pending.lastFailure())

        // A new capture, or a discarded one, takes the old note with it.
        pending.markFailed("old")
        _ = try pending.prepare()
        XCTAssertNil(pending.lastFailure())
        pending.markFailed("older")
        pending.remove()
        XCTAssertNil(pending.lastFailure())
    }

    func testANoteBeforeAnyCaptureIsKeptAndHasNoBackup() throws {
        // A solve that fails before its frames are saved still says why.
        let pending = PendingCapture(root: scratch.appendingPathComponent("not-yet"))
        pending.markFailed("Not enough free storage")
        XCTAssertEqual(pending.lastFailure()?.message, "Not enough free storage")
        XCTAssertNil(pending.item())
        XCTAssertEqual(try pending.root.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
    }

    private final class Seen: @unchecked Sendable {
        var failure: PendingCapture.Failure?
        var status: Int32?
    }

    func testAGPUErrorLeavesTheNoteBeforeTheAppEnds() throws {
        let pending = PendingCapture(root: scratch.appendingPathComponent("pending"))
        _ = try pending.prepare()
        let seen = Seen()
        let ended = expectation(description: "the app would end")
        let handler = SplatSolver.terminatingOnMLXError(pending: pending, terminate: { status in
            // What is on disk at the moment the app would end.
            seen.failure = pending.lastFailure()
            seen.status = status
            ended.fulfill()
            while true { Thread.sleep(forTimeInterval: 3600) }   // the real one never returns; this thread stays here
        })
        let message = "[METAL] Command buffer execution failed: Impacting Interactivity (00000e)"
        Thread.detachNewThread { handler(message + " at /build/mlx/backend/metal/device.cpp:123") }
        wait(for: [ended], timeout: 30)
        XCTAssertEqual(seen.status, 1)
        XCTAssertEqual(seen.failure?.message, message, "the build machine's path is not shown to the person")
    }

    // MARK: - A solve that stops

    private func makeSolver() -> SplatSolver {
        SplatSolver(
            store: SplatStore(root: scratch.appendingPathComponent("splats")),
            pending: PendingCapture(root: scratch.appendingPathComponent("pending")),
            settings: SolveSettings(maxFrames: 100, targetMaxDim: 480, gaussianCap: 20_000))
    }

    private func solve(_ solver: SplatSolver, scene: CapturedScene, resumed: Bool = false) -> Result<SplatRecord, Error> {
        let done = expectation(description: "solve")
        let result = Box()
        solver.solve(scene: scene, resumed: resumed, events: .init()) {
            result.value = $0
            done.fulfill()
        }
        wait(for: [done], timeout: 120)
        return result.value!
    }

    private final class Box: @unchecked Sendable {
        var value: Result<SplatRecord, Error>?
    }

    func testASolveOfACaptureItCannotUseSaysWhyAndLeavesNoSplat() throws {
        let solver = makeSolver()
        let result = solve(solver, scene: scene(frames: 4, viewmat: [Float](repeating: .nan, count: 16)))
        XCTAssertThrowsError(try result.get()) {
            XCTAssertEqual($0 as? CaptureTrainingError, .everyFrameHadACorruptPose)
        }
        XCTAssertTrue(solver.store.list().isEmpty)
        XCTAssertEqual((try? FileManager.default.contentsOfDirectory(atPath: solver.store.root.path)) ?? [], [],
                       "the half-made splat's folder is gone")
        XCTAssertEqual(solver.pending.lastFailure()?.message, CaptureTrainingError.everyFrameHadACorruptPose.description,
                       "the next launch can say why")
    }

    func testACancelIsNoFailureAndATryAgainForgetsTheLastReason() throws {
        let bad = scene(frames: 4, viewmat: [Float](repeating: .nan, count: 16))
        // The first try stops with a reason.
        let solver = makeSolver()
        _ = solve(solver, scene: bad)
        XCTAssertNotNil(solver.pending.lastFailure())

        // The second try, resumed, is cancelled before it starts: it ends for no reason of its own, so there is none
        // to show, and the reason of the first one does not stay to be read as the second's.
        let again = SplatSolver(store: solver.store, pending: solver.pending, settings: solver.settings)
        again.cancel()
        let result = solve(again, scene: bad, resumed: true)
        XCTAssertThrowsError(try result.get()) { XCTAssertTrue($0 is SolveGate.Cancelled, "\($0)") }
        XCTAssertNil(solver.pending.lastFailure())
    }
}
