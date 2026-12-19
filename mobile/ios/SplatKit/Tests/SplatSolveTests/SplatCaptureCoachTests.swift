import XCTest
@testable import SplatSolve

final class SplatCaptureCoachTests: XCTestCase {
    func testQualityLossIsNotMistakenForStandingStill() {
        let motion = CaptureSummary(total: 50, kept: 8, blurred: 42, badlyExposed: 0, views: 8)
        let exposure = CaptureSummary(total: 50, kept: 8, blurred: 3, badlyExposed: 40, views: 8)
        let stationary = CaptureSummary(total: 50, kept: 45, blurred: 3, badlyExposed: 2, views: 4)
        XCTAssertTrue(motion.refusal?.contains("Slow down") == true)
        XCTAssertTrue(exposure.refusal?.contains("even light") == true)
        XCTAssertTrue(stationary.refusal?.contains("step sideways") == true)
        XCTAssertNil(motion.warning)
    }

    func testRetakeAdviceKeepsMinimumAndPreferredViewCountsSeparate() {
        let brief = CaptureSummary(total: 11, kept: 11, blurred: 0, badlyExposed: 0, views: 10)
        let enough = CaptureSummary(total: 12, kept: 10, blurred: 2, badlyExposed: 0, views: 10)
        let ample = CaptureSummary(total: 40, kept: 35, blurred: 5, badlyExposed: 0, views: 30)
        XCTAssertTrue(brief.refusal?.contains("12 frames") == true)
        XCTAssertNil(enough.refusal)
        XCTAssertTrue(enough.warning?.contains("30 views") == true)
        XCTAssertNil(ample.warning)
        XCTAssertNil(ample.refusal)
    }

    func testLiveCueUsesOnlyRecentQualityDecisionsAndClearsAfterRecovery() {
        var coach = SplatCaptureCoach()
        coach.update(kept: 0, rejected: 4, blurred: 4, badlyExposed: 0)
        XCTAssertNil(coach.cue)
        coach.update(kept: 1, rejected: 4, blurred: 4, badlyExposed: 0)
        XCTAssertTrue(coach.cue?.contains("Slow down") == true)
        coach.update(kept: 3, rejected: 7, blurred: 4, badlyExposed: 3)
        XCTAssertTrue(coach.cue?.contains("even light") == true)
        coach.update(kept: 8, rejected: 7, blurred: 4, badlyExposed: 3)
        XCTAssertNil(coach.cue)
    }
}
