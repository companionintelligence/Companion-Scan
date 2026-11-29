// swift-tools-version: 6.0

// SplatKit: on-device 3D Gaussian splat capture and training for Companion Scan.
//
// Trainer and Capture are vendored from Splatelier (Apache-2.0); VENDORED.md names the upstream
// commit and every change. SplatSolve is Companion Scan's own flow on top of them. The package
// builds for iOS and macOS, so a Mac app can reuse the same trainer; the capture screens in
// SplatSolve are iOS only (ARKit). SplatSolveCLI is the macOS command the desktop app bundles
// (scan-splat-solve): the same flow on a capture session's folder.

import PackageDescription

let package = Package(
    name: "SplatKit",
    platforms: [
        .iOS(.v18),
        .macOS(.v15),
    ],
    products: [
        .library(name: "Trainer", targets: ["Trainer"]),
        .library(name: "Capture", targets: ["Capture"]),
        .library(name: "SplatSolve", targets: ["SplatSolve"]),
        .executable(name: "scan-splat-solve", targets: ["SplatSolveCLI"]),
    ],
    dependencies: [
        // Pinned to the versions upstream resolved at the vendored commit.
        .package(url: "https://github.com/ml-explore/mlx-swift", exact: "0.33.0"),
        // SPZ (Niantic's compressed splat format) writer, pure Swift (MIT).
        .package(url: "https://github.com/scier/spz-swift.git", exact: "2.1.0"),
    ],
    targets: [
        .target(
            name: "Trainer",
            dependencies: [
                .product(name: "MLX", package: "mlx-swift"),
                .product(name: "MLXFast", package: "mlx-swift"),
                .product(name: "MLXLinalg", package: "mlx-swift"),
                .product(name: "MLXNN", package: "mlx-swift"),
                .product(name: "MLXOptimizers", package: "mlx-swift"),
                .product(name: "MLXRandom", package: "mlx-swift"),
                .product(name: "spz", package: "spz-swift"),
            ],
            resources: [
                .copy("Resources/Slang"),
            ],
            swiftSettings: [
                // Accelerate's current LAPACK interface. The legacy CLAPACK entry points
                // (`sposv_` without it) overrun the heap in BA's dense solve on macOS 27.
                // SwiftPM allows unsafe flags in a local package, which is how the app uses it.
                .unsafeFlags(["-Xcc", "-DACCELERATE_NEW_LAPACK"]),
            ]
        ),
        .target(
            name: "Capture",
            dependencies: [
                "Trainer",
                .product(name: "MLX", package: "mlx-swift"),
            ]
        ),
        .target(
            name: "SplatSolve",
            dependencies: [
                "Trainer",
                "Capture",
                .product(name: "MLX", package: "mlx-swift"),
            ],
            // Swift 5 language mode: the capture and training types are not Sendable, and the flow
            // passes them between its own serial queue and the main actor, as upstream's app does.
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .executableTarget(
            name: "SplatSolveCLI",
            dependencies: [
                "SplatSolve", "Trainer", "Capture",
                .product(name: "MLX", package: "mlx-swift"),
            ],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .testTarget(
            name: "SplatSolveTests",
            dependencies: [
                "SplatSolve", "Trainer", "Capture",
                .product(name: "MLX", package: "mlx-swift"),
                .product(name: "spz", package: "spz-swift"),
            ],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
    ],
    swiftLanguageModes: [.v6]
)
