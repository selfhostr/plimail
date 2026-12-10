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
        // What the widgets show (a snapshot in the App Group's container) and their links into the app: no dependency,
        // for the widget extension and the Notification Service Extension.
        .library(name: "PlimailWidgetData", targets: ["PlimailWidgetData"]),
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
        .testTarget(name: "PlimailWidgetDataTests", dependencies: ["PlimailWidgetData"]),
        .testTarget(name: "PlimailPushTests", dependencies: ["PlimailPush"]),
        .testTarget(
            name: "PlimailKitTests",
            dependencies: [
                "PlimailKit",
                "PlimailKitTesting",
                "PlimailWidgetData",
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
                .product(name: "HTTPTypes", package: "swift-http-types"),
            ]
        ),
    ]
)
