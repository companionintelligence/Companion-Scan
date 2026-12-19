// SPDX-License-Identifier: Apache-2.0
// Adapted for Companion Scan from Splatelier's App/Splatelier/TrainingViewModel.swift
// (Copyright 2026 Splatelier contributors): what the person is told about a capture before training it.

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

    /// Why this capture cannot be trained, or nil.
    public var refusal: String? {
        if total < Self.minimumFrames {
            return "Capture at least \(Self.minimumFrames) frames. Move slowly around the subject."
        }
        if views < Self.minimumViews {
            // Fewer than ten usable frames cannot yield ten viewpoints,
            // even when the photographer walked all the way around.
            if kept < Self.minimumViews {
                let advice = Self.qualityCue(blurred: blurred, badlyExposed: badlyExposed)
                return "Aim for \(Self.minimumViews) clear views. \(advice)"
            }
            return "Aim for \(Self.minimumViews) different positions. If clear, step sideways and keep the subject centered."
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
        return "The splat may have gaps. Aim for \(Self.fewViews) views from different positions."
    }

    static func qualityCue(blurred: Int, badlyExposed: Int) -> String {
        if badlyExposed > blurred { return "Use even light. Keep bright windows out of frame." }
        if blurred > badlyExposed { return "Slow down and steady the phone at each angle." }
        return "Use even light and steady the phone at each angle."
    }
}

/// Live counters are cumulative. Coach on recent batches of five completed
/// decisions so a poor start doesn't keep triggering advice after recovery.
struct SplatCaptureCoach {
    private var last = (kept: 0, rejected: 0, blurred: 0, badlyExposed: 0)
    private(set) var cue: String?

    mutating func update(kept: Int, rejected: Int, blurred: Int, badlyExposed: Int) {
        let dropped = rejected - last.rejected
        let count = kept - last.kept + dropped
        guard count >= 5 else { return }
        cue = dropped * 2 > count
            ? CaptureSummary.qualityCue(blurred: blurred - last.blurred, badlyExposed: badlyExposed - last.badlyExposed)
            : nil
        last = (kept, rejected, blurred, badlyExposed)
    }
}
