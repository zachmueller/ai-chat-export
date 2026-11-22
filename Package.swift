// swift-tools-version: 6.0
import PackageDescription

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
            ]
        ),
    ]
)
