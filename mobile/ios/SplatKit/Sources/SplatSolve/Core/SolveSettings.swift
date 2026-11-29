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

    public init(maxFrames: Int, targetMaxDim: Int, gaussianCap: Int, cacheLimitBytes: Int? = nil) {
        self.maxFrames = maxFrames
        self.targetMaxDim = targetMaxDim
        self.gaussianCap = gaussianCap
        self.cacheLimitBytes = cacheLimitBytes
    }

    public static func forDevice(physicalMemory: UInt64 = ProcessInfo.processInfo.physicalMemory) -> SolveSettings {
        // iOS reports a little under the marketed size: about 7.5 GiB on an 8 GB iPhone, 5.5 GiB on a 6 GB one.
        if physicalMemory >= 7_000_000_000 {
            return SolveSettings(maxFrames: 600, targetMaxDim: 1080, gaussianCap: CaptureTraining.AppPreset.defaultGaussianCap)
        }
        if physicalMemory >= 5_000_000_000 {
            return SolveSettings(maxFrames: 400, targetMaxDim: 1080, gaussianCap: 200_000)
        }
        return SolveSettings(maxFrames: 250, targetMaxDim: 960, gaussianCap: 150_000, cacheLimitBytes: 256 << 20)
    }

    /// Training iterations for a capture of `frameCount` frames (upstream's recommendation for the MVS seed).
    public func iterations(frameCount: Int) -> Int {
        CaptureTraining.recommendedIterations(frameCount: frameCount, mvs: true)
    }

    /// Disk the crash-recovery copy of a capture takes: raw RGB, 4:3.
    public func datasetBytes(frameCount: Int) -> Int64 {
        Int64(frameCount) * Int64(targetMaxDim) * Int64(targetMaxDim * 3 / 4) * 3
    }
}
