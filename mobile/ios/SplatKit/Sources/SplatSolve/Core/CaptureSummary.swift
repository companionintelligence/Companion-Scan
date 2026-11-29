// SPDX-License-Identifier: Apache-2.0
// Adapted for Companion Scan from Splatelier's App/Splatelier/TrainingViewModel.swift
// (Copyright 2026 Splatelier contributors): what the person is told about a capture before training it.

import Capture
import Foundation
import Trainer

/// How a capture stands before training: the frames that pass the quality check training applies, and whether the
/// camera moved enough for multi-view stereo.
public struct CaptureSummary: Sendable, Equatable {
    /// Fewer frames than this are too few to train.
    public static let minimumFrames = 12
    /// Views from places at least 5 cm apart that multi-view stereo needs. Training refuses a capture below it,
    /// because upstream's MVS stops the process when fewer than two views are left.
    public static let minimumViews = 10
    /// Below this many views the splat is likely to have holes.
    public static let fewViews = 30

    public let total: Int
    public let kept: Int
    /// Left out for motion blur or a blurred patch.
    public let blurred: Int
    /// Left out for being too dark or too bright.
    public let badlyExposed: Int
    /// Kept frames from places at least 5 cm apart.
    public let views: Int

    public init(total: Int, kept: Int, blurred: Int, badlyExposed: Int, views: Int) {
        self.total = total
        self.kept = kept
        self.blurred = blurred
        self.badlyExposed = badlyExposed
        self.views = views
    }

    public init(reviews: [CaptureFrameQualityFilter.FrameReview], views: Int) {
        let dropped = reviews.filter { !$0.kept }
        self.init(
            total: reviews.count,
            kept: reviews.count - dropped.count,
            blurred: dropped.filter { $0.reasons.contains("blur") || $0.reasons.contains("localblur") || $0.reasons.contains("motionblur") }.count,
            badlyExposed: dropped.filter { $0.reasons.contains("exposure") }.count,
            views: views)
    }

    /// Runs the check on a capture. It reads every frame on the GPU, so call it off the main thread, on the queue
    /// the solve uses.
    public static func of(_ scene: CapturedScene) -> CaptureSummary {
        let reviews = CaptureFrameQualityFilter.review(scene: scene)
        let keptViewmats = reviews.filter(\.kept).map { scene.frames[$0.index].viewmat }
        return CaptureSummary(reviews: reviews, views: FrameSubsampler.selectFrames(viewmats: keptViewmats).count)
    }

    /// Why this capture cannot be trained, or nil.
    public var refusal: String? {
        if total < Self.minimumFrames {
            return "Only \(total) frames were captured. Capture again and walk slowly round the subject."
        }
        if views < Self.minimumViews {
            return "The camera hardly moved. Capture again and walk round the subject, not just turn on the spot."
        }
        return nil
    }

    public var headline: String {
        if kept == total { return "All \(total) frames are sharp and well exposed" }
        return "\(kept) of \(total) frames are sharp and well exposed"
    }

    /// Why frames are left out, or nil when none are. A frame can count under both reasons.
    public var detail: String? {
        var reasons: [String] = []
        if blurred > 0 { reasons.append("\(blurred) blurred") }
        if badlyExposed > 0 { reasons.append("\(badlyExposed) too dark or bright") }
        guard kept < total, !reasons.isEmpty else { return nil }
        return "Left out of training: " + reasons.joined(separator: " · ")
    }

    public var warning: String? {
        guard refusal == nil, views < Self.fewViews else { return nil }
        return "A short capture: the splat may have holes."
    }
}
