// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "filmareto-spell",
    platforms: [.macOS(.v13)],
    targets: [
        .executableTarget(
            name: "filmareto-spell",
            linkerSettings: [.linkedFramework("AppKit")]
        ),
    ]
)
