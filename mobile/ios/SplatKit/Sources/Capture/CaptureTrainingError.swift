// SPDX-License-Identifier: Apache-2.0
// Added by Companion Scan (see mobile/ios/SplatKit/VENDORED.md). Not part of upstream Splatelier.
//
// Why a capture cannot be trained. Upstream stops the whole process with a precondition at each of these places. Here
// they are thrown instead, so the app can show the reason and keep the recovery copy of the frames for another try.

import Foundation

public enum CaptureTrainingError: Error, Sendable, Equatable, CustomStringConvertible {
    /// The capture has no frames.
    case noFrames
    /// Every frame had a camera position far from the rest (ARKit's tracking failed), so none could be used.
    case everyFrameHadACorruptPose
    /// The frame quality filter dropped every frame.
    case everyFrameFailedTheQualityFilter
    /// Nothing gave the splat points to start from.
    case noSeedPoints

    public var description: String {
        switch self {
        case .noFrames:
            return "The capture has no frames."
        case .everyFrameHadACorruptPose:
            return "Every frame was dropped because its camera position was wrong. Tracking probably failed during the capture."
        case .everyFrameFailedTheQualityFilter:
            return "Every frame was dropped as blurred or badly lit. Capture again, moving slowly in even light."
        case .noSeedPoints:
            return "The capture gave no points to start the splat from."
        }
    }
}
