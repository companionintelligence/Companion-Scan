// The whole solve on this machine's GPU, on a synthetic capture: bundle adjustment, multi-view stereo, training,
// PLY and SPZ. It takes a minute or more, and needs Xcode's build of MLX's Metal kernels, so it runs only when
// asked:
//
//   TEST_RUNNER_SPLATKIT_E2E=1 xcodebuild test -scheme SplatKit-Package -destination 'platform=macOS' \
//     -derivedDataPath <dir> -only-testing:SplatSolveTests/SplatSolveEndToEndTests

import Capture
import Foundation
import Trainer
import XCTest
import simd
import spz
@testable import SplatSolve

final class SplatSolveEndToEndTests: XCTestCase {
    private var scratch: URL!

    override func setUpWithError() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["SPLATKIT_E2E"] == "1", "set SPLATKIT_E2E=1 to train")
        scratch = FileManager.default.temporaryDirectory.appendingPathComponent("splatsolve-e2e-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        if let scratch { try? FileManager.default.removeItem(at: scratch) }
    }

    private func makeSolver(iterations: Int, gaussianCap: Int = 20_000) -> SplatSolver {
        let solver = SplatSolver(
            store: SplatStore(root: scratch.appendingPathComponent("splats")),
            pending: PendingCapture(root: scratch.appendingPathComponent("pending")),
            settings: SolveSettings(maxFrames: 100, targetMaxDim: SyntheticCapture.width, gaussianCap: gaussianCap))
        solver.iterationsOverride = iterations
        return solver
    }

    private func solve(
        _ solver: SplatSolver, scene: CapturedScene, resumed: Bool = false, events: SplatSolver.Events = .init()
    ) -> Result<SplatRecord, Error> {
        let done = expectation(description: "solve")
        var result: Result<SplatRecord, Error>!
        solver.solve(scene: scene, resumed: resumed, events: events) {
            result = $0
            done.fulfill()
        }
        wait(for: [done], timeout: 600)
        return result
    }

    func testACaptureBecomesASplat() throws {
        let scene = SyntheticCapture.scene()
        let summary = CaptureSummary.of(scene)
        XCTAssertNil(summary.refusal)
        XCTAssertGreaterThanOrEqual(summary.kept, 30)

        let solver = makeSolver(iterations: 600)
        var stages: [SolveStage] = []
        var previews = 0
        let events = SplatSolver.Events(
            progress: { if stages.last != $0.stage { stages.append($0.stage) } },
            preview: { _ in previews += 1 })
        let record = try solve(solver, scene: scene, events: events).get()

        XCTAssertEqual(record.frameCount, scene.frames.count)
        XCTAssertEqual(record.iterations, 600)
        XCTAssertGreaterThan(record.gaussianCount, 1000)
        XCTAssertGreaterThan(record.backgroundSplatCount, 0)
        XCTAssertGreaterThan(previews, 0)
        XCTAssertEqual(stages, [.reading, .poses, .depth, .preparing, .training, .exporting])
        let store = solver.store
        XCTAssertEqual(store.list().map(\.id), [record.id])
        for ext in ["ply", "spz", "png", "preview.json", "background.json", "log", "json"] {
            XCTAssertTrue(FileManager.default.fileExists(atPath: store.url(record.id, ext).path), ext)
        }
        XCTAssertNil(solver.pending.item(), "the recovery copy goes once the splat is saved")

        // The box is at ARKit (0, -0.7, 0) and about 1 m across the floor; the SPZ bounds should be near it.
        let expected = SplatGeometry.spzFromARKit(SIMD3(0, -0.7, 0))
        let center = SIMD3(record.center[0], record.center[1], record.center[2])
        XCTAssertLessThan(simd_distance(center, expected), 0.8, "\(center)")
        let viewFrom = try XCTUnwrap(record.viewFrom)
        XCTAssertGreaterThan(viewFrom[1], record.center[1], "the cameras are above the box")
        let cloud = try loadSpz(from: store.url(record.id, "spz"))
        XCTAssertEqual(Int(cloud.numPoints), record.gaussianCount)

        let log = try String(contentsOf: store.url(record.id, "log"), encoding: .utf8)
        XCTAssertTrue(log.contains("[timing] === pre-training total"))
        print("E2E: \(record.gaussianCount) gaussians in \(Int(record.durationSeconds)) s, "
            + "PLY \(store.size(id: record.id) / 1_048_576) MB total, center \(record.center), radius \(record.radius)")
        print("E2E log tail:\n" + log.split(separator: "\n").suffix(25).joined(separator: "\n"))
        if let keep = ProcessInfo.processInfo.environment["SPLATKIT_E2E_KEEP"] {
            let destination = URL(fileURLWithPath: keep, isDirectory: true)
            try? FileManager.default.removeItem(at: destination)
            try FileManager.default.copyItem(at: store.folder(record.id), to: destination)
        }
    }

    func testCancelLeavesNoSplatAndKeepsTheRecoveryCopyForAResume() throws {
        let scene = SyntheticCapture.scene(frameCount: 24)
        let solver = makeSolver(iterations: 400)
        let events = SplatSolver.Events(progress: { progress in
            if progress.stage == .training && progress.iteration > 0 { solver.cancel() }
        })
        let result = solve(solver, scene: scene, events: events)
        XCTAssertThrowsError(try result.get()) { XCTAssertTrue($0 is SolveGate.Cancelled, "\($0)") }
        XCTAssertTrue(solver.store.list().isEmpty)
        XCTAssertEqual((try? FileManager.default.contentsOfDirectory(atPath: solver.store.root.path)) ?? [], [])
        let item = try XCTUnwrap(solver.pending.item())
        XCTAssertEqual(item.frameCount, scene.frames.count)

        // Resume from the saved frames, paused for a moment as when the app is not active.
        let resumed = try CaptureDatasetStore.load(from: item.url)
        let again = makeSolver(iterations: 200)
        SolveGate.setPaused(true)
        let paused = Date()
        DispatchQueue.global().asyncAfter(deadline: .now() + 3) { SolveGate.setPaused(false) }
        let record = try solve(again, scene: resumed, resumed: true).get()
        XCTAssertGreaterThanOrEqual(Date().timeIntervalSince(paused), 3)
        XCTAssertEqual(record.frameCount, scene.frames.count)
        XCTAssertNil(again.pending.item())
    }

    func testASplatWithNothingInItIsRefusedAndTheCaptureStaysForAnotherTry() throws {
        let scene = SyntheticCapture.scene(frameCount: 24)
        // Room for 300 Gaussians: the training runs, and its splat has fewer of its own than a splat needs.
        let solver = makeSolver(iterations: 100, gaussianCap: 300)
        let result = solve(solver, scene: scene)
        XCTAssertThrowsError(try result.get()) { error in
            guard case .emptySplat(let foreground, let minimum)? = error as? SplatSolver.Failure else {
                return XCTFail("\(error)")
            }
            XCTAssertLessThan(foreground, minimum)
        }
        XCTAssertTrue(solver.store.list().isEmpty)
        XCTAssertEqual((try? FileManager.default.contentsOfDirectory(atPath: solver.store.root.path)) ?? [], [],
                       "the refused splat's files are gone")
        let item = try XCTUnwrap(solver.pending.item(), "the frames stay, to try again")
        XCTAssertEqual(item.frameCount, scene.frames.count)
        XCTAssertTrue(try XCTUnwrap(solver.pending.lastFailure()).message.contains("came out empty"))
        let log = try String(contentsOf: solver.pending.root.appendingPathComponent("solve.log"), encoding: .utf8)
        XCTAssertTrue(log.contains("=== not finished:"), "the log says it did not finish")
        XCTAssertFalse(log.contains("=== done"), "and does not say it did")
    }
}
