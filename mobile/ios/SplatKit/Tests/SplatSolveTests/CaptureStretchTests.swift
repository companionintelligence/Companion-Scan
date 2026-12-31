import Capture
import XCTest

final class CaptureStretchTests: XCTestCase {
    /// Frames and anchors by number, taken as ARKitCaptureSession's callbacks take them.
    private struct Taken {
        var stretch = CaptureStretch()
        var frames: [Int] = []
        var anchors: [Int: Float] = [:]

        mutating func frame(_ n: Int) {
            guard stretch.takesFrames else { return }
            frames.append(n)
            anchors[n] = 0
        }

        mutating func move(_ n: Int, to x: Float) {
            if stretch.takesAnchors { anchors[n] = x }
        }

        mutating func remove(_ n: Int) {
            if stretch.takesAnchors { anchors[n] = nil }
        }
    }

    func testOnlyWhatWasTakenBeforeAnInterruptionIsSolvedAndWhereItWas() {
        var taken = Taken()
        taken.stretch.start()
        taken.frame(1)
        taken.frame(2)
        taken.move(1, to: 0.5)
        taken.stretch.interrupt()
        // The call is over: ARKit goes on in another world frame, without the old anchors.
        taken.remove(1)
        taken.move(2, to: 9)
        taken.frame(3)
        taken.stretch.stop()
        XCTAssertEqual(taken.frames, [1, 2])
        XCTAssertEqual(taken.anchors, [1: 0.5, 2: 0])
        XCTAssertTrue(taken.stretch.cutShort)
    }

    func testAStopTakesTheLastCorrectionsAndIsNotCutShortByWhatFollows() {
        var taken = Taken()
        taken.stretch.start()
        taken.frame(1)
        taken.stretch.stop()
        taken.frame(2)
        taken.move(1, to: 0.25)
        taken.stretch.interrupt()
        taken.remove(1)
        XCTAssertEqual(taken.frames, [1])
        XCTAssertEqual(taken.anchors, [1: 0.25])
        XCTAssertFalse(taken.stretch.cutShort)
    }

    func testAnotherInterruptionChangesNothingAndTheNextCaptureStartsAfresh() {
        var stretch = CaptureStretch()
        XCTAssertFalse(stretch.takesFrames || stretch.takesAnchors)
        stretch.start()
        stretch.interrupt()
        stretch.interrupt()
        XCTAssertTrue(stretch.cutShort)
        stretch.start()
        XCTAssertTrue(stretch.takesFrames && stretch.takesAnchors)
        XCTAssertFalse(stretch.cutShort)
    }
}
