// The app has no native test target. Run with the production policy on macOS or an iOS simulator.
// sed -n '/^struct ScanTrackingRecovery {/,/^}/p' mobile/ios/App/App/ScanARPlugin.swift > "$TMPDIR/Recovery.swift"
// xcrun swiftc "$TMPDIR/Recovery.swift" mobile/ios/Tests/ScanTrackingRecoveryTests.swift -o "$TMPDIR/check-recovery"
// "$TMPDIR/check-recovery"
@main
enum ScanTrackingRecoveryTests {
    static func main() {
        // At either camera rate, rounding and sub-millisecond jitter must not halve the pose rate.
        for hz in [30, 60, 120] {
            var sent = 0
            var last = 0.0
            for index in 0..<(hz * 10) {
                let jitter = index % 2 == 0 ? 0.0004 : -0.0004
                let now = 90000.0 + Double(index) / Double(hz) + jitter
                if ScanTrackingRecovery.poseDue(now, after: last) {
                    sent += 1
                    last = now
                    precondition(!ScanTrackingRecovery.poseDue(now, after: last))
                }
            }
            precondition(sent == min(hz, 60) * 10)
            precondition(!ScanTrackingRecovery.poseDue(last - 0.1, after: last))
            precondition(ScanTrackingRecovery.poseDue(last + 0.1, after: last))
        }
        precondition(ScanTrackingRecovery.canCast(10, latest: 10.017))
        precondition(!ScanTrackingRecovery.canCast(10, latest: 10.05))
        precondition(!ScanTrackingRecovery.canCast(10, latest: 9))
        precondition(ScanTrackingRecovery.batchInterval(0.2, live: true) == 0.2)
        precondition(ScanTrackingRecovery.batchInterval(0.5, live: true) == 0.5)
        // Sustained queue pressure must still deliver a bounded stream of measurement batches.
        var lastBatch = 0.0
        var batches = 0
        for i in 0..<300 {
            let now = 100.0 + Double(i) / 30.0
            let live = ScanTrackingRecovery.canCast(now, latest: now + 0.08)
            precondition(!live)
            if now - lastBatch >= ScanTrackingRecovery.batchInterval(0.2, live: live) {
                batches += 1
                lastBatch = now
            }
        }
        precondition(batches == 10)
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
