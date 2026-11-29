// Reading a capture session as the Scan server stores it (SessionFolder), for the Mac's solve: the pose and lens rules,
// which frames are used, and that nothing in a record can name a file outside the session. Needs no training; run with
//
//   xcodebuild test -scheme SplatKit-Package -destination 'platform=macOS' -derivedDataPath <dir>

import Capture
import Foundation
import Trainer
import XCTest
import simd
@testable import SplatSolve

final class SessionFolderTests: XCTestCase {
    private var scratch: URL!

    override func setUpWithError() throws {
        scratch = FileManager.default.temporaryDirectory.appendingPathComponent("session-folder-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: scratch)
    }

    private func record(
        _ index: Int, epoch: Int = 0, intrinsics: [String: Any] = ["width": 640, "height": 480, "fx": 500, "fy": 500],
        pose: Bool = true, file: String? = nil
    ) -> String {
        var object: [String: Any] = [
            "index": index, "file": file ?? String(format: "kf-%05d.jpg", index), "epoch": epoch, "intrinsics": intrinsics,
        ]
        if pose {
            object["pose"] = ["position": ["x": Double(index) * 0.1, "y": 1.0, "z": 0.0], "rotation": ["x": 0, "y": 0, "z": 0, "w": 1]]
        }
        return String(decoding: try! JSONSerialization.data(withJSONObject: object), as: UTF8.self)
    }

    private func sizes(_ records: [SessionFolder.Record], _ size: (Int, Int) = (640, 480)) -> [String: (width: Int, height: Int)] {
        Dictionary(uniqueKeysWithValues: records.map { ($0.file, (width: size.0, height: size.1)) })
    }

    private func plan(_ lines: [String], maxFrames: Int = 600) throws -> (frames: [SessionFolder.Planned], report: SessionFolder.Report) {
        let read = SessionFolder.records(in: lines.joined(separator: "\n"))
        return try SessionFolder.plan(records: read.records, malformed: read.malformed, sizes: sizes(read.records), maxFrames: maxFrames)
    }

    func testOnlyTheServersFileNamesAreRead() {
        for name in ["kf-00001.jpg", "kf-99999.jpg"] { XCTAssertNotNil(SessionFolder.index(ofFile: name), name) }
        for name in ["../kf-00001.jpg", "kf-00001.jpeg", "kf-0001.jpg", "kf-0000a.jpg", "kf-00001.jpg/..", "/etc/passwd",
                     "kf-00001.JPG", "kf-00001.jpg\0", "kf-００００1.jpg"] {
            XCTAssertNil(SessionFolder.index(ofFile: name), name)
        }
        let read = SessionFolder.records(in: [record(1, file: "../../secret.jpg"), record(2), "not json", ""].joined(separator: "\n"))
        XCTAssertEqual(read.records.map(\.file), ["kf-00002.jpg"])
        XCTAssertEqual(read.malformed, 2)
    }

    func testALaterLineForAFileReplacesTheEarlierOne() {
        let read = SessionFolder.records(in: [record(3, epoch: 0), record(1), record(3, epoch: 4)].joined(separator: "\n"))
        XCTAssertEqual(read.records.map(\.index), [1, 3])
        XCTAssertEqual(read.records.last?.epoch, 4)
    }

    func testAPoseNeedsFiniteNumbersAndAUsableQuaternion() {
        func pose(_ position: [String: Any], _ rotation: [String: Any]) -> Bool {
            let object: [String: Any] = ["file": "kf-00000.jpg", "pose": ["position": position, "rotation": rotation]]
            let line = String(decoding: try! JSONSerialization.data(withJSONObject: object), as: UTF8.self)
            return SessionFolder.record(line: line)?.pose != nil
        }
        let p: [String: Any] = ["x": 1, "y": 2, "z": 3]
        XCTAssertTrue(pose(p, ["x": 0, "y": 0, "z": 0, "w": 1]))
        XCTAssertFalse(pose(p, ["x": 0, "y": 0, "z": 0, "w": 0]), "a zero quaternion is no rotation")
        XCTAssertFalse(pose(["x": 1, "y": 2], ["x": 0, "y": 0, "z": 0, "w": 1]), "half a position")
        XCTAssertFalse(pose(["x": "1", "y": 2, "z": 3], ["x": 0, "y": 0, "z": 0, "w": 1]), "a string is not a number")
        XCTAssertFalse(pose(["x": 1e30, "y": 2, "z": 3], ["x": 0, "y": 0, "z": 0, "w": 1]), "not a place a phone went")
        XCTAssertFalse(pose(p, ["x": true, "y": 0, "z": 0, "w": 1]), "a boolean is not a number")
    }

    func testTheViewmatIsTheInverseOfTheOpenGLPoseWithTheCameraFlipped() {
        let pose = SessionFolder.Pose(position: SIMD3(0, 0, 2), rotation: SIMD4(0, 0, 0, 1))
        let v = SessionFolder.viewmat(pose)
        // A camera 2 m back along +z looking down -z sees the origin 2 m ahead, +z in the OpenCV camera, y down.
        let origin = SIMD3(v[3], v[7], v[11])
        XCTAssertEqual(origin.z, 2, accuracy: 1e-6)
        XCTAssertEqual(origin.x, 0, accuracy: 1e-6)
        XCTAssertEqual(v[5], -1, accuracy: 1e-6, "world up is image up, which is -y")
        let c = SplatGeometry.cameraCenter(viewmat: v)!
        XCTAssertEqual(simd_distance(c, SIMD3(0, 0, 2)), 0, accuracy: 1e-6)
    }

    func testTheLensFollowsTheServersReading() throws {
        func lens(_ intrinsics: [String: Any], _ size: (Int, Int) = (640, 480)) -> SessionFolder.Lens? {
            let r = SessionFolder.record(line: record(0, intrinsics: intrinsics))!
            return SessionFolder.lens(r, width: size.0, height: size.1)
        }
        // fx/fy in the record's size are scaled to the picture's.
        let scaled = try XCTUnwrap(lens(["width": 1280, "height": 960, "fx": 1000, "fy": 1000, "cx": 650, "cy": 470]))
        XCTAssertEqual(scaled.fx, 500, accuracy: 1e-9)
        XCTAssertEqual(scaled.cx, 325, accuracy: 1e-9)
        XCTAssertTrue(scaled.reported)
        // Without them, the vertical field of view, square pixels, centred.
        let fov = try XCTUnwrap(lens(["width": 640, "height": 480, "fovYDeg": 53.13010235415598]))
        XCTAssertEqual(fov.fy, 480, accuracy: 1e-6)
        XCTAssertEqual(fov.fx, fov.fy)
        XCTAssertEqual(fov.cx, 320)
        XCTAssertFalse(fov.reported)
        // No lens at all: nothing is guessed (the server's builder would assume 55 degrees).
        XCTAssertNil(lens(["width": 640, "height": 480]))
        XCTAssertNil(lens(["fovYDeg": 5]), "too narrow to be a phone")
        XCTAssertNil(lens(["fx": 10, "fy": 10]), "too wide to be a phone")
        XCTAssertNil(lens(["fx": 500, "fy": 500, "cx": 5000, "cy": 240]), "a principal point outside the picture")
    }

    func testAPlaceholderFieldOfViewIsNoMeasurement() throws {
        let placeholder = ["width": 640, "height": 480, "fovYDeg": 60] as [String: Any]
        XCTAssertThrowsError(try plan((0..<20).map { record($0, intrinsics: placeholder) })) {
            XCTAssertEqual($0 as? SessionFolder.Failure, .lensNeverMeasured)
        }
        // A few placeholders at the start of a session that then measured its lens are left out.
        let measured = ["width": 640, "height": 480, "fovYDeg": 64.5] as [String: Any]
        let planned = try plan((0..<20).map { record($0, intrinsics: $0 < 3 ? placeholder : measured) })
        XCTAssertEqual(planned.frames.count, 17)
        XCTAssertEqual(planned.report.unusableLens, 3)
        XCTAssertEqual(planned.report.fovLens, 17)
    }

    func testTheRefusalsNameWhatIsMissing() {
        XCTAssertThrowsError(try plan((0..<20).map { record($0, pose: false) })) {
            XCTAssertEqual($0 as? SessionFolder.Failure, .noPoses)
        }
        XCTAssertThrowsError(try plan((0..<20).map { record($0, intrinsics: ["width": 640, "height": 480]) })) {
            XCTAssertEqual($0 as? SessionFolder.Failure, .noLens)
        }
        XCTAssertThrowsError(try plan((0..<5).map { record($0) })) {
            XCTAssertEqual($0 as? SessionFolder.Failure, .tooFewFrames(usable: 5))
        }
    }

    func testOneEpochOneSizeAndAtMostTheCapSpreadEvenly() throws {
        let lines = (0..<40).map { record($0, epoch: $0 < 30 ? 1 : 2) }
        let read = SessionFolder.records(in: lines.joined(separator: "\n"))
        var sizes = sizes(read.records)
        sizes["kf-00000.jpg"] = (width: 480, height: 640)
        let planned = try SessionFolder.plan(records: read.records, malformed: 0, sizes: sizes, maxFrames: 20)
        XCTAssertEqual(planned.report.epoch, 1)
        XCTAssertEqual(planned.report.otherEpoch, 10)
        XCTAssertEqual(planned.report.otherSize, 1)
        XCTAssertEqual(planned.frames.count, 20)
        XCTAssertEqual(planned.report.sampledOut, 9)
        XCTAssertEqual(planned.frames.first?.record.index, 1)
        XCTAssertEqual(planned.frames.last?.record.index, 29)
        XCTAssertEqual(SessionFolder.evenly(5, limit: 3), [0, 2, 4])
        XCTAssertEqual(SessionFolder.evenly(3, limit: 5), [0, 1, 2])
        XCTAssertEqual(SessionFolder.evenly(9, limit: 1), [4])
    }

    func testTheSolveReadsLargePicturesAtItsLongSideCap() {
        XCTAssertTrue(SessionFolder.solveSize(width: 1280, height: 960, maxDimension: 1080) == (1080, 810))
        XCTAssertTrue(SessionFolder.solveSize(width: 960, height: 1280, maxDimension: 1080) == (810, 1080))
        XCTAssertTrue(SessionFolder.solveSize(width: 640, height: 480, maxDimension: 1080) == (640, 480))
    }

    func testArbitraryScaleModesAreSaid() {
        for mode in ["responsive-unconfigured", "absolute-notready", "responsive-originY:1.4"] {
            XCTAssertTrue(SessionFolder.isArbitraryScale(mode), mode)
        }
        for mode in ["native-metric", "webxr-metric", "absolute-ready"] {
            XCTAssertFalse(SessionFolder.isArbitraryScale(mode), mode)
        }
    }

    func testASessionFolderBecomesTheCaptureItCameFrom() throws {
        let scene = SyntheticCapture.scene(frameCount: 14)
        let folder = scratch.appendingPathComponent("session")
        try SyntheticSession.write(scene, to: folder, epoch: { $0 < 13 ? 0 : 1 })
        // A file the records do not name, and one that is no JPEG, are not read.
        try Data("x".utf8).write(to: scratch.appendingPathComponent("outside.jpg"))
        let loaded = try SessionFolder.load(folder, maxFrames: 600, maxDimension: 1080)
        XCTAssertEqual(loaded.scene.frames.count, 13)
        XCTAssertEqual(loaded.report.otherEpoch, 1)
        XCTAssertEqual(loaded.report.reportedLens, 13)
        XCTAssertTrue(loaded.scene.sparsePoints.isEmpty)
        for (a, b) in zip(loaded.scene.frames, scene.frames) {
            for k in 0..<16 { XCTAssertEqual(a.viewmat[k], b.viewmat[k], accuracy: 1e-4) }
            XCTAssertEqual(a.intrinsics.fx, b.intrinsics.fx, accuracy: 1e-3)
            XCTAssertEqual(a.width, b.width)
            // JPEG at 0.92 keeps the picture close.
            let x = a.image.asArray(UInt8.self), y = b.image.asArray(UInt8.self)
            let error = zip(x, y).reduce(0) { $0 + abs(Int($1.0) - Int($1.1)) }
            XCTAssertLessThan(Double(error) / Double(x.count), 12)
        }
    }

    func testMatchesBetweenNeighbouringFramesChainIntoTracks() {
        // Frame 0 to 1: keypoints 0 and 1; frame 1 to 2: both go on; frame 2 to 3: one goes on. A pair seen only twice
        // (keypoint 7) is no track.
        let tracks = ImageFeatureTracks.chain(pairs: [[(0, 0), (1, 1), (7, 7)], [(0, 2), (1, 5)], [(2, 3)]], minimumViews: 3)
        XCTAssertEqual(tracks.map { $0.map { [$0.0, $0.1] } }, [[[0, 0], [1, 0], [2, 2], [3, 3]], [[0, 1], [1, 1], [2, 5]]])
    }

    func testImageTracksStandInForARKitFeaturePoints() {
        let scene = SyntheticCapture.scene(frameCount: 16)
        let bare = CapturedScene(
            frames: scene.frames.map {
                CapturedFrame(image: $0.image, viewmat: $0.viewmat, intrinsics: $0.intrinsics, width: $0.width,
                              height: $0.height, timestamp: $0.timestamp)
            }, sparsePoints: [])
        let tracked = ImageFeatureTracks.adding(to: bare)
        // Views 19 degrees apart (16 frames over a 300 degree walk): some points are still followed through three.
        XCTAssertGreaterThan(tracked.summary.tracks, 20)
        XCTAssertEqual(tracked.scene.frames.reduce(0) { $0 + $1.featureObservations.count }, tracked.summary.observations)
        // Each observation is a ray through the pixel it was seen at, so it projects back inside the picture.
        let frame = tracked.scene.frames[1]
        for observation in frame.featureObservations {
            let p = observation.cameraPoint
            XCTAssertEqual(p.z, 1)
            let u = frame.intrinsics.fx * p.x + frame.intrinsics.cx, v = frame.intrinsics.fy * p.y + frame.intrinsics.cy
            XCTAssertTrue(u > 0 && v > 0 && u < Float(frame.width) && v < Float(frame.height))
        }
        // ARKit's own observations are never replaced.
        XCTAssertEqual(ImageFeatureTracks.adding(to: scene).summary, ImageFeatureTracks.Summary())
    }

    func testAFolderWithoutAnIndexIsNoSession() {
        XCTAssertThrowsError(try SessionFolder.load(scratch, maxFrames: 600, maxDimension: 1080)) {
            XCTAssertEqual($0 as? SessionFolder.Failure, .notASession)
        }
    }

    /// Writes the synthetic capture as a server session for an end-to-end run of scan-splat-solve:
    ///   TEST_RUNNER_SPLATKIT_SESSION_DIR=<folder> [TEST_RUNNER_SPLATKIT_SESSION_FRAMES=60] [TEST_RUNNER_SPLATKIT_SESSION_SCALE=1]
    ///   [TEST_RUNNER_SPLATKIT_SESSION_LENS=fov]
    ///   xcodebuild test … -only-testing:SplatSolveTests/SessionFolderTests/testExportASyntheticSession
    func testExportASyntheticSession() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let destination = environment["SPLATKIT_SESSION_DIR"] else { throw XCTSkip("set SPLATKIT_SESSION_DIR") }
        let frames = environment["SPLATKIT_SESSION_FRAMES"].flatMap(Int.init) ?? 60
        let scale = environment["SPLATKIT_SESSION_SCALE"].flatMap(Int.init) ?? 1
        let lens: SyntheticSession.Lens = environment["SPLATKIT_SESSION_LENS"] == "fov" ? .fieldOfView : .reported
        let folder = URL(fileURLWithPath: destination, isDirectory: true)
        try SyntheticSession.write(SyntheticCapture.scene(frameCount: frames, scale: scale), to: folder, lens: lens)
    }
}
