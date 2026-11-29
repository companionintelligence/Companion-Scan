// Companion Scan. Whether this device can train, and the defaults that fit its memory.

import Capture
import Foundation
import Metal

public enum SplatSolveSupport {
    /// Training's kernels sum and scan across a SIMD group, which Apple GPUs have from the Apple7 family on
    /// (A14, M1): iPhone 12 and later. An older phone runs the app but cannot train.
    public static var isSupported: Bool {
        MTLCreateSystemDefaultDevice()?.supportsFamily(.apple7) ?? false
    }

    public static let unsupportedReason =
        "Making a splat on the phone needs an A14 chip or newer: iPhone 12 or later."
}

/// How hard a solve tries. High keeps larger frames, trains longer on more of them with more Gaussians, and takes
/// several times as long; a phone runs warm.
public enum SplatQuality: String, Sendable, Codable, CaseIterable {
    case standard, high
}

/// The capture and training limits of one solve. The memory tiers keep the frames (uint8 RGB in memory
/// while capturing) and the Gaussians within what iOS lets the app use, with the increased memory limit
/// entitlement. The values for 8 GB and more are upstream Splatelier's defaults.
public struct SolveSettings: Sendable, Equatable, Codable {
    /// Frames the capture keeps at most.
    public var maxFrames: Int
    /// Long side of the kept frames, in pixels.
    public var targetMaxDim: Int
    /// Ceiling of the Gaussian count.
    public var gaussianCap: Int
    /// MLX buffer cache limit in bytes while solving, or nil to leave MLX's default.
    public var cacheLimitBytes: Int?
    public var quality: SplatQuality

    public init(maxFrames: Int, targetMaxDim: Int, gaussianCap: Int, cacheLimitBytes: Int? = nil,
                quality: SplatQuality = .standard) {
        self.maxFrames = maxFrames
        self.targetMaxDim = targetMaxDim
        self.gaussianCap = gaussianCap
        self.cacheLimitBytes = cacheLimitBytes
        self.quality = quality
    }

    public static func forDevice(physicalMemory: UInt64 = ProcessInfo.processInfo.physicalMemory,
                                 quality: SplatQuality = .standard) -> SolveSettings {
        if quality == .high, let high = high(physicalMemory: physicalMemory) { return high }
        // iOS reports a little under the marketed size: about 7.5 GiB on an 8 GB iPhone, 5.5 GiB on a 6 GB one.
        if physicalMemory >= 7_000_000_000 {
            return SolveSettings(maxFrames: 600, targetMaxDim: 1080, gaussianCap: CaptureTraining.AppPreset.defaultGaussianCap)
        }
        if physicalMemory >= 5_000_000_000 {
            return SolveSettings(maxFrames: 400, targetMaxDim: 1080, gaussianCap: 200_000)
        }
        return SolveSettings(maxFrames: 250, targetMaxDim: 960, gaussianCap: 150_000, cacheLimitBytes: 256 << 20)
    }

    /// The high-quality limits, or nil where there is no room for them: a Mac with 32 GB or more, or an iPhone or
    /// Mac with 12 GB or more (iOS reports a little under 11 GiB for a 12 GB iPhone).
    public static func high(physicalMemory: UInt64 = ProcessInfo.processInfo.physicalMemory) -> SolveSettings? {
        #if os(macOS)
        if physicalMemory >= 30_000_000_000 {
            return SolveSettings(maxFrames: 1200, targetMaxDim: 1920, gaussianCap: 1_500_000, quality: .high)
        }
        #endif
        if physicalMemory >= 11_000_000_000 {
            return SolveSettings(maxFrames: 450, targetMaxDim: 1440, gaussianCap: 600_000, quality: .high)
        }
        return nil
    }

    /// The desktop's high limits, which have the memory to train at full resolution on every view.
    private var isDesktopHigh: Bool { quality == .high && targetMaxDim >= 1920 }

    /// Training iterations for a capture of `frameCount` frames: upstream's recommendation for the MVS seed, or for
    /// high quality several times it.
    public func iterations(frameCount: Int) -> Int {
        let standard = CaptureTraining.recommendedIterations(frameCount: frameCount, mvs: true)
        guard quality == .high else { return standard }
        return isDesktopHigh ? min(20_000, max(12_000, standard * 6)) : min(6_000, max(3_000, standard * 2))
    }

    /// Gaussians seeded from the depth maps before training. High on a phone keeps fewer than the cap allows, so the
    /// first step, a neighbour search over the seed, stays short enough for iOS.
    public var initialGaussians: Int {
        let preset = CaptureTraining.AppPreset.initialGaussianCap(cap: gaussianCap)
        return quality == .high && !isDesktopHigh ? min(300_000, preset) : preset
    }

    /// Most views to train on: nil is the preset's share of the frames, 0 is every one.
    public func trainingViewCap(frameCount: Int) -> Int? {
        guard quality == .high else { return nil }
        if isDesktopHigh { return 0 }
        return max(CaptureTraining.recommendedTrainingViewCap(frameCount: frameCount), frameCount * 3 / 5)
    }

    /// The fine phase's share of the kept frames' resolution. The preset trains at two thirds.
    public var fineResample: (num: Int, den: Int) {
        isDesktopHigh ? (1, 1) : CaptureTraining.AppPreset.fineResample
    }

    /// A last phase at full resolution: the phone's high quality spends its last quarter there.
    public var finalResample: (fraction: Float, num: Int, den: Int)? {
        quality == .high && !isDesktopHigh ? (0.25, 1, 1) : CaptureTraining.AppPreset.finalResample
    }

    /// Disk the crash-recovery copy of a capture takes: raw RGB, 4:3.
    public func datasetBytes(frameCount: Int) -> Int64 {
        Int64(frameCount) * Int64(targetMaxDim) * Int64(targetMaxDim * 3 / 4) * 3
    }
}
