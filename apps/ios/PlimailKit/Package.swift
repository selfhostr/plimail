// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "PlimailKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "PlimailKit", targets: ["PlimailKit"]),
        // An in-process stand-in for the API that answers from MockServer/fixtures, for the tests.
        .library(name: "PlimailKitTesting", targets: ["PlimailKitTesting"]),
        // What the Notification Service Extension needs, and nothing else (it runs in 24 MB): the Web Push decryption,
        // the push keys in the shared Keychain and the notification's wording.
        .library(name: "PlimailPush", targets: ["PlimailPush"]),
        // What the agenda widgets show (a snapshot in the App Group's container) and their link into the app: no
        // dependency, for the widget extension.
        .library(name: "PlimailWidgetData", targets: ["PlimailWidgetData"]),
        // What is shared to Plimail from another app: the jobs in the App Group's container, their rules and their sending.
        // No dependency, for the share extension; it reads the shared session and never writes it.
        .library(name: "PlimailShare", targets: ["PlimailShare"]),
    ],
    dependencies: [
        .package(url: "https://github.com/apple/swift-openapi-generator", from: "1.14.4"),
        .package(url: "https://github.com/apple/swift-openapi-runtime", from: "1.13.4"),
        .package(url: "https://github.com/apple/swift-openapi-urlsession", from: "1.4.0"),
        .package(url: "https://github.com/apple/swift-http-types", from: "1.8.0"),
    ],
    targets: [
        .target(
            name: "PlimailKit",
            dependencies: [
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
                .product(name: "OpenAPIURLSession", package: "swift-openapi-urlsession"),
                .product(name: "HTTPTypes", package: "swift-http-types"),
                "PlimailWidgetData",
                "PlimailShare",
            ],
            plugins: [.plugin(name: "OpenAPIGenerator", package: "swift-openapi-generator")]
        ),
        .target(
            name: "PlimailKitTesting",
            dependencies: [
                "PlimailKit",
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
                .product(name: "HTTPTypes", package: "swift-http-types"),
            ]
        ),
        .target(name: "PlimailPush"),
        .target(name: "PlimailWidgetData"),
        .target(name: "PlimailShare"),
        .testTarget(name: "PlimailShareTests", dependencies: ["PlimailShare"]),
        .testTarget(name: "PlimailWidgetDataTests", dependencies: ["PlimailWidgetData"]),
        .testTarget(name: "PlimailPushTests", dependencies: ["PlimailPush"]),
        .testTarget(
            name: "PlimailKitTests",
            dependencies: [
                "PlimailKit",
                "PlimailKitTesting",
                "PlimailWidgetData",
                "PlimailShare",
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
                .product(name: "HTTPTypes", package: "swift-http-types"),
            ]
        ),
    ]
)
