// Exercise the production event and bridge method on macOS without Capacitor or a network.
// app=mobile/ios/App/App/ScanARPlugin.swift
// { sed -n '/^enum ScanDiagnostic:/,/^}/p' "$app"; echo 'extension DiagnosticProbe {'
//   sed -n '/^    func reportDiagnostic(/,/^    }/p' "$app"; echo '}'; } > "$TMPDIR/Diagnostic.swift"
// xcrun swiftc "$TMPDIR/Diagnostic.swift" mobile/ios/Tests/ScanDiagnosticTests.swift -o "$TMPDIR/check-diagnostic"
// "$TMPDIR/check-diagnostic"

final class DiagnosticProbe {
    var listening = false
    var events = [[String: String]]()

    func hasListeners(_ name: String) -> Bool {
        precondition(name == "diagnostic")
        return listening
    }

    func notifyListeners(_ name: String, data: [String: String], retainUntilConsumed: Bool) {
        precondition(name == "diagnostic" && !retainUntilConsumed)
        events.append(data)
    }
}

@main
enum ScanDiagnosticTests {
    static func main() {
        let probe = DiagnosticProbe()
        for event in ScanDiagnostic.allCases { probe.reportDiagnostic(event) }
        precondition(probe.events.isEmpty)

        probe.listening = true
        probe.reportDiagnostic(.saveFailed, when: false)
        for event in ScanDiagnostic.allCases { probe.reportDiagnostic(event) }
        precondition(probe.events == [
            ["code": "tracking_failed"], ["code": "camera_failed"],
            ["code": "save_failed"], ["code": "room_failed"],
        ])
        precondition(ScanDiagnostic(rawValue: "path to a private scan") == nil)

        probe.listening = false
        probe.reportDiagnostic(.saveFailed)
        precondition(probe.events.count == 4)
        print("ScanDiagnosticTests passed")
    }
}
