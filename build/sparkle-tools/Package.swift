// swift-tools-version: 5.9
// This package builds nothing that ships. It exists so `swift package resolve --package-path build/sparkle-tools` downloads Sparkle's signing tools (`sign_update`) to `build/sparkle-tools/.build/artifacts/sparkle/Sparkle/bin/`, where `build/scripts/update_appcast.sh` looks for them. Package.resolved pins the Sparkle revision. Installed copies of Basil that still read the Sparkle update feed are updated through the feed this tool signs.

import PackageDescription

let package = Package(
    name: "SparkleTools",
    platforms: [
        .macOS(.v13)
    ],
    dependencies: [
        .package(url: "https://github.com/sparkle-project/Sparkle", from: "2.9.6")
    ],
    targets: [
        .target(
            name: "SparkleTools",
            dependencies: ["Sparkle"],
            path: "Sources/SparkleTools"
        )
    ]
)
