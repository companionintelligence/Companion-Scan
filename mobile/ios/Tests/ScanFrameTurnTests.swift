// Run the production turn on macOS without ARKit or a camera.
// { echo 'import CoreGraphics'; sed -n '/^enum ScanFrameTurn/,/^}/p' mobile/ios/App/App/ScanARPlugin.swift; } > "$TMPDIR/Turn.swift"
// xcrun swiftc "$TMPDIR/Turn.swift" mobile/ios/Tests/ScanFrameTurnTests.swift -o "$TMPDIR/check-turn"
// "$TMPDIR/check-turn"
import CoreGraphics

@main
enum ScanFrameTurnTests {
    static func main() {
        let sensor = CGSize(width: 1920, height: 1440)
        let lens = ScanFrameTurn.Lens(fx: 1500, fy: 1510, cx: 950, cy: 730)
        // A 3 x 2 map as the sensor has it: 0 1 2 / 3 4 5.
        func turned(_ turn: ScanFrameTurn) -> [Int] {
            var out = [Int](repeating: -1, count: 6)
            for row in 0..<2 { for column in 0..<3 { out[turn.index(ofColumn: column, row: row, width: 3, height: 2)] = row * 3 + column } }
            return out
        }
        precondition(turned(.none) == [0, 1, 2, 3, 4, 5])
        precondition(turned(.clockwise) == [3, 0, 4, 1, 5, 2])
        precondition(turned(.counterclockwise) == [2, 5, 1, 4, 0, 3])
        precondition(turned(.half) == [5, 4, 3, 2, 1, 0])

        for turn in ScanFrameTurn.allCases {
            let width = turn.swapsSides ? 1440 : 1920, height = turn.swapsSides ? 1920 : 1440
            precondition(abs(turn.aspect(of: sensor) - CGFloat(width) / CGFloat(height)) < 1e-9)
            let full = turn.lens(lens, sensor: sensor, width: width, height: height)
            // The principal point lands where the same turn puts that pixel, up to the half pixel between a corner and a centre.
            let index = turn.index(ofColumn: Int(lens.cx), row: Int(lens.cy), width: 1920, height: 1440)
            precondition(abs(full.cx - Double(index % width)) <= 1 && abs(full.cy - Double(index / width)) <= 1)
            precondition(full.fx == (turn.swapsSides ? lens.fy : lens.fx) && full.fy == (turn.swapsSides ? lens.fx : lens.fy))
            let half = turn.lens(lens, sensor: sensor, width: width / 2, height: height / 2)
            precondition(half == .init(fx: full.fx / 2, fy: full.fy / 2, cx: full.cx / 2, cy: full.cy / 2))
        }
        print("frame turn: ok")
    }
}
