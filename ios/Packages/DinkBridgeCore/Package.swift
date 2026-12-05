// swift-tools-version:5.9
// DinkBridgeCore: routing, deep-link, and JS-bridge parsing logic for the iOS wrapper.
// Pure Swift (Foundation), testable on macOS with `swift test`.
import PackageDescription

let package = Package(
    name: "DinkBridgeCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "DinkBridgeCore", targets: ["DinkBridgeCore"])],
    targets: [
        .target(name: "DinkBridgeCore"),
        .testTarget(name: "DinkBridgeCoreTests", dependencies: ["DinkBridgeCore"]),
    ],
    swiftLanguageVersions: [.v5]
)
