// SPDX-License-Identifier: Apache-2.0
// Added by Companion Scan (see mobile/ios/SplatKit/VENDORED.md). Not part of upstream Splatelier.
//
// Pause and cancel for a running solve. iOS lets an app use the GPU only while it is on screen, and MLX ends the
// process when a command buffer fails, so the app pauses the solve as soon as it stops being active. The trainer's
// long loops call `waitWhilePaused()` between units of GPU work, and the training loop also stops on cancel.
// One solve runs at a time, so the state is process-wide. The solve clears an earlier cancel as it starts
// (`clearCancel`); the pause follows the app's state and is set by whoever watches it.

import Foundation

public enum SolveGate {
    private static let condition = NSCondition()
    private nonisolated(unsafe) static var paused = false
    private nonisolated(unsafe) static var cancelled = false

    /// Thrown by the training loop when the solve was cancelled.
    public struct Cancelled: Error, CustomStringConvertible {
        public var description: String { "The solve was cancelled." }
    }

    public static func clearCancel() {
        condition.lock()
        cancelled = false
        condition.broadcast()
        condition.unlock()
    }

    public static func setPaused(_ value: Bool) {
        condition.lock()
        paused = value
        condition.broadcast()
        condition.unlock()
    }

    public static func cancel() {
        condition.lock()
        cancelled = true
        condition.broadcast()
        condition.unlock()
    }

    public static var isPaused: Bool {
        condition.lock()
        defer { condition.unlock() }
        return paused
    }

    public static var isCancelled: Bool {
        condition.lock()
        defer { condition.unlock() }
        return cancelled
    }

    /// Blocks the calling thread while paused, unless cancelled. Call between units of GPU work.
    public static func waitWhilePaused() {
        condition.lock()
        while paused && !cancelled { condition.wait() }
        condition.unlock()
    }

    /// Waits out a pause, then throws `Cancelled` if the solve was cancelled.
    public static func checkpoint() throws {
        waitWhilePaused()
        if isCancelled { throw Cancelled() }
    }
}
