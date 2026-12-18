// Run the production fit on macOS without ARKit or a physical camera.
// { echo 'import CoreGraphics'; sed -n '/^enum ScanCameraDock {/,/^}/p' mobile/ios/App/App/ScanARPlugin.swift; } > "$TMPDIR/Dock.swift"
// xcrun swiftc "$TMPDIR/Dock.swift" mobile/ios/Tests/ScanCameraDockTests.swift -o "$TMPDIR/check-dock"
// "$TMPDIR/check-dock"
import CoreGraphics

@main
enum ScanCameraDockTests {
    static func main() {
        func check(_ width: CGFloat, _ height: CGFloat, _ aspect: CGFloat,
                   left: CGFloat = 0, top: CGFloat = 0, right: CGFloat = 0, bottom: CGFloat = 0,
                   expected: CGRect) {
            let rect = ScanCameraDock.fit(in: CGSize(width: width, height: height), aspect: aspect,
                                          top: top, left: left, bottom: bottom, right: right)
            precondition(abs(rect.minX - expected.minX) < 0.001 && abs(rect.minY - expected.minY) < 0.001)
            precondition(abs(rect.width - expected.width) < 0.001 && abs(rect.height - expected.height) < 0.001)
            precondition(abs(rect.width / rect.height - aspect) < 0.00001)
        }

        // Spare height goes to controls. A short phone caps their band at 45%.
        check(390, 900, 0.75, top: 59, bottom: 34, expected: CGRect(x: 0, y: 59, width: 390, height: 520))
        check(320, 568, 0.75, top: 20, expected: CGRect(x: 50.35, y: 20, width: 219.3, height: 292.4))
        check(430, 932, 0.75, top: 59, bottom: 34, expected: CGRect(x: 0.125, y: 59, width: 429.75, height: 573))
        // Side controls use the right inset, leave the left cutout clear and cap at 46%.
        check(700, 390, 4/3, left: 16, top: 5, right: 20, bottom: 21,
              expected: CGRect(x: 16, y: 47.5, width: 372, height: 279))
        check(600, 400, 4/3, left: 8, top: 12, right: 30, bottom: 8,
              expected: CGRect(x: 8, y: 83.5, width: 316, height: 237))
        check(1200, 800, 4/3, left: 8, top: 20, right: 16, bottom: 20,
              expected: CGRect(x: 8, y: 56.5, width: 916, height: 687))
        check(900, 390, 4/3, left: 44, right: 44, bottom: 21,
              expected: CGRect(x: 44, y: 0, width: 492, height: 369))
    }
}
