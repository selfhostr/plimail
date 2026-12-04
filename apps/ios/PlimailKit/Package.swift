// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "PlimailKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "PlimailKit", targets: ["PlimailKit"]),
        // An in-process stand-in for the API that answers from MockServer/fixtures, for the tests.
        .library(name: "PlimailKitTesting", targets: ["PlimailKitTesting"]),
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
        .testTarget(
            name: "PlimailKitTests",
            dependencies: [
                "PlimailKit",
                "PlimailKitTesting",
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
                .product(name: "HTTPTypes", package: "swift-http-types"),
            ]
        ),
    ]
)
