// The app has no native test target. Run with the production policy on macOS or an iOS simulator.
// sed -n '/^struct ScanTrackingRecovery {/,/^}/p' mobile/ios/App/App/ScanARPlugin.swift > "$TMPDIR/Recovery.swift"
// xcrun swiftc "$TMPDIR/Recovery.swift" mobile/ios/Tests/ScanTrackingRecoveryTests.swift -o "$TMPDIR/check-recovery"
// "$TMPDIR/check-recovery"
@main
enum ScanTrackingRecoveryTests {
    static func main() {
        var loaded = ScanTrackingRecovery(loadedMap: true)
        precondition(loaded.transition("limited.relocalizing"))
        precondition(!loaded.transition("limited.relocalizing"))
        for step in 0..<48 {
            precondition(!loaded.startupTimedOut(at: Double(step) / 4))
        }
        precondition(loaded.startupTimedOut(at: 12))
        precondition(!loaded.startupTimedOut(at: 13))

        // Any successful tracking, including a callback between pose samples, disarms the fallback forever.
        var active = ScanTrackingRecovery(loadedMap: true)
        precondition(active.transition("normal"))
        precondition(active.transition("limited.relocalizing"))
        for i in 1...150 { precondition(!active.startupTimedOut(at: Double(i) / 5)) }

        // Neither a background pause nor a period spent initializing counts against the startup budget.
        var paused = ScanTrackingRecovery(loadedMap: true)
        precondition(paused.transition("limited.initializing"))
        for i in 0...150 { precondition(!paused.startupTimedOut(at: Double(i) / 5)) }
        precondition(paused.transition("limited.relocalizing"))
        for i in 151...195 { precondition(!paused.startupTimedOut(at: Double(i) / 5)) }
        precondition(!paused.startupTimedOut(at: 120))
        for i in 1...40 { precondition(!paused.startupTimedOut(at: 120 + Double(i) / 4)) }
        precondition(paused.transition("notAvailable"))
        precondition(paused.transition("limited.relocalizing"))
        for i in 1...40 { precondition(!paused.startupTimedOut(at: 130 + Double(i) / 4)) }

        var ordinary = ScanTrackingRecovery()
        precondition(ordinary.transition("limited.relocalizing"))
        for i in 0...150 { precondition(!ordinary.startupTimedOut(at: Double(i) / 5)) }
        precondition(ordinary.transition("normal"))
        precondition(ordinary.refreshDue(at: 10))
        ordinary.sent(at: 10)
        precondition(!ordinary.refreshDue(at: 11))
        precondition(ordinary.refreshDue(at: 12))
        precondition(ordinary.floorChanged(.candidate))
        precondition(!ordinary.floorChanged(.candidate))
        precondition(ordinary.floorChanged(.classified))
        precondition(ordinary.floorChanged(.absent))
        precondition(ordinary.transition("limited.insufficientFeatures"))
        precondition(!ordinary.refreshDue(at: 14))
        precondition(ordinary.transition("normal"))
        precondition(ordinary.refreshDue(at: 14))
        ordinary.sent(at: 14)
        precondition(ordinary.transition("limited.excessiveMotion"))
        precondition(ordinary.transition("normal"))
        precondition(ordinary.refreshDue(at: 14.05))
        print("ScanTrackingRecoveryTests passed")
    }
}
