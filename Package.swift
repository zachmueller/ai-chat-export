// swift-tools-version: 6.0
import Foundation
import PackageDescription

// Workaround: with Command Line Tools only (no Xcode), the compiler intermittently fails to find
// the Swift Testing macro plugin ("plugin for module 'TestingMacros' not found"), in about 3 of 4
// test-target rebuilds. Passing its folder explicitly makes builds reliable. Remove this once the
// toolchain is fixed.
let cltTestingPlugins = "/Library/Developer/CommandLineTools/usr/lib/swift/host/plugins/testing"
let testSwiftSettings: [SwiftSetting] =
    FileManager.default.fileExists(atPath: cltTestingPlugins)
    ? [.unsafeFlags(["-plugin-path", cltTestingPlugins])]
    : []

let package = Package(
    name: "ai-chat-export",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "ChatExportCore", targets: ["ChatExportCore"]),
        .executable(name: "AIChatExport", targets: ["AIChatExport"]),
    ],
    dependencies: [
        .package(url: "https://github.com/swiftlang/swift-markdown.git", from: "0.9.0"),
    ],
    targets: [
        // Parsing, indexing, and rendering. No SwiftUI or AppKit (see CLAUDE.md).
        .target(
            name: "ChatExportCore",
            dependencies: [.product(name: "Markdown", package: "swift-markdown")]
        ),
        // Thin SwiftUI app. Bundled into a .app by scripts/bundle.sh.
        .executableTarget(
            name: "AIChatExport",
            dependencies: ["ChatExportCore"]
        ),
        .testTarget(
            name: "ChatExportCoreTests",
            dependencies: [
                "ChatExportCore",
                .product(name: "Markdown", package: "swift-markdown"),
            ],
            // Golden HTML is read from the source tree (#filePath), so it isn't bundled.
            exclude: ["Expected"],
            resources: [.copy("Fixtures")],
            swiftSettings: testSwiftSettings
        ),
    ]
)
