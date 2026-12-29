// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "PlimailKit",
    // French is the language of the texts in the code; each library target that has texts holds a String Catalog in its
    // Resources/ (read with `bundle: .module`). The default is English all the same: it is what the resource bundles say a
    // phone in none of the four languages reads (a French one reads the catalogs' `fr`).
    defaultLocalization: "en",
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
        // The contacts shown in the phone's Contacts: the copy in the App Group's container and what changed in it. No
        // dependency, for the contact provider extension.
        .library(name: "PlimailPhoneContacts", targets: ["PlimailPhoneContacts"]),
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
                "PlimailPhoneContacts",
            ],
            resources: [.process("Resources")],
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
        .target(name: "PlimailPush", resources: [.process("Resources")]),
        .target(name: "PlimailWidgetData"),
        .target(name: "PlimailShare", resources: [.process("Resources")]),
        .target(name: "PlimailPhoneContacts"),
        .testTarget(name: "PlimailPhoneContactsTests", dependencies: ["PlimailPhoneContacts"]),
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
                "PlimailPhoneContacts",
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
                .product(name: "HTTPTypes", package: "swift-http-types"),
            ]
        ),
    ]
)
