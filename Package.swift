// swift-tools-version: 5.9
import PackageDescription

// Let CodeQL autobuild the same helper that setup compiles directly with swiftc.
let package = Package(
    name: "clawcut-camera",
    platforms: [.macOS(.v11)],
    targets: [
        .executableTarget(
            name: "clawcut-camera",
            path: "backend",
            exclude: [
                "animation.py", "captions.py", "download_skill.py", "encoding.py",
                "media.py", "vision.py", "web_document.py",
            ],
            sources: ["camera.swift"]
        )
    ]
)
