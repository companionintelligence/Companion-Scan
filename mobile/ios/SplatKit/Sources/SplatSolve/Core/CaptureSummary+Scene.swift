// SPDX-License-Identifier: Apache-2.0
// Adapted for Companion Scan from Splatelier's App/Splatelier/TrainingViewModel.swift
// (Copyright 2026 Splatelier contributors).

import Capture
import Trainer

// Keep the GPU-dependent capture adapter separate from the guidance so that
// review decisions can also be exercised in a camera-free simulator.
extension CaptureSummary {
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
}
