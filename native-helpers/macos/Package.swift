// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "BasilMacHelper",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "BasilMacHelperCore", targets: ["BasilMacHelperCore"]),
        .executable(name: "BasilMacHelper", targets: ["BasilMacHelper"]),
    ],
    targets: [
        .target(
            name: "BasilMacHelperCore",
            path: "Sources/BasilMacHelperCore"
        ),
        .executableTarget(
            name: "BasilMacHelper",
            dependencies: ["BasilMacHelperCore"],
            path: "Sources/BasilMacHelper"
        ),
        .testTarget(
            name: "BasilMacHelperTests",
            dependencies: ["BasilMacHelperCore"],
            path: "Tests/BasilMacHelperTests"
        ),
    ]
)
