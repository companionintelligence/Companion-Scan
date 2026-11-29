// SPDX-License-Identifier: Apache-2.0
// Adapted for Companion Scan from Splatelier's App/Splatelier/TrainingViewModel.swift
// (Copyright 2026 Splatelier contributors): the overall progress of a solve, read from the trainer's log.

import Foundation

public enum SolveStage: Sendable, Equatable {
    case reading
    case poses
    case depth
    case preparing
    case training
    case exporting

    public var label: String {
        switch self {
        case .reading: return "Reading the frames"
        case .poses: return "Estimating camera positions"
        case .depth: return "Building depth maps"
        case .preparing: return "Preparing to train"
        case .training: return "Training"
        case .exporting: return "Saving the splat"
        }
    }
}

/// One progress bar for the whole solve. Preparation is 15%, training 80%, saving 5%. Training is exact
/// (iteration / total); the stages around it creep toward their end over their usual length.
public struct SolveProgress: Sendable, Equatable {
    public private(set) var stage: SolveStage = .reading
    public private(set) var iteration = 0
    public let iterations: Int
    public private(set) var loss: Float?
    private var stageStarted: TimeInterval

    private static let preparationEnd = 0.15
    private static let trainingEnd = 0.95

    /// The log lines that end a preparation stage: the stage that follows, how much of preparation is done at that
    /// point, and the usual length of that following stage in seconds (upstream's device timings).
    private static let markers: [(prefix: String, next: SolveStage, done: Double, seconds: Double)] = [
        ("[timing] intake(", .poses, 0.18, 10),
        ("[timing] BA+geomrefine", .depth, 0.65, 8),
        ("[timing] MVS(total)", .preparing, 0.97, 2),
        ("[timing] === pre-training total", .training, 1.0, 1),
    ]

    public init(iterations: Int, now: TimeInterval = Date().timeIntervalSinceReferenceDate) {
        self.iterations = Swift.max(1, iterations)
        self.stageStarted = now
    }

    /// Reads one log line of the trainer.
    public mutating func note(_ line: String, now: TimeInterval = Date().timeIntervalSinceReferenceDate) {
        if let marker = Self.markers.first(where: { line.hasPrefix($0.prefix) }), stage != .training {
            stage = marker.next
            stageStarted = now
            return
        }
        // "iter 1200: loss 0.03412 (smooth …)"
        guard line.hasPrefix("iter ") else { return }
        let parts = line.split(separator: " ")
        guard parts.count >= 4, let iteration = Int(parts[1].dropLast()), let loss = Float(parts[3]) else { return }
        if stage != .training {
            stage = .training
            stageStarted = now
        }
        self.iteration = iteration
        self.loss = loss
        if iteration >= iterations - 1 {
            stage = .exporting
            stageStarted = now
        }
    }

    public mutating func startExport(now: TimeInterval = Date().timeIntervalSinceReferenceDate) {
        stage = .exporting
        stageStarted = now
    }

    /// 0…1 at `now`.
    public func fraction(now: TimeInterval = Date().timeIntervalSinceReferenceDate) -> Double {
        let elapsed = Swift.max(0, now - stageStarted)
        func creep(_ seconds: Double) -> Double { 0.9 * (1 - exp(-elapsed / Swift.max(1, seconds))) }
        switch stage {
        case .reading, .poses, .depth, .preparing:
            let index = [SolveStage.reading, .poses, .depth, .preparing].firstIndex(of: stage) ?? 0
            let floor = index == 0 ? 0 : Self.markers[index - 1].done
            let ceiling = Self.markers[index].done
            let usual = index == 0 ? 6 : Self.markers[index - 1].seconds
            return Self.preparationEnd * (floor + (ceiling - floor) * creep(usual))
        case .training:
            let done = Swift.min(1, Double(iteration) / Double(iterations))
            return Self.preparationEnd + (Self.trainingEnd - Self.preparationEnd) * done
        case .exporting:
            return Self.trainingEnd + (1 - Self.trainingEnd) * creep(6)
        }
    }
}
