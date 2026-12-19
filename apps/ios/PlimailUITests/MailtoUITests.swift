import XCTest

/// A mailto: link opens the composer with what it names, and sends nothing. The simulator's mailto: belongs to Mail, so
/// the link is handed to the app by a launch argument: `-mailtoURL` at launch (before the sign-in, as a cold start
/// does) and `-mailtoURLWhenSignedIn` while the app is in use.
final class MailtoUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }
    private static let link = "mailto:anna@example.com,bob@example.com?subject=R%C3%A9union%20%C3%A0%2014%20h&body=%C3%80%20bient%C3%B4t&cc=carl@example.com"

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
    }

    @MainActor
    private func launch(_ argument: String) -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += ["-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10", argument, Self.link]
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        scan.tap()
        return app
    }

    @MainActor
    private func checkComposer(_ app: XCUIApplication) {
        let subject = app.textFields["subjectField"]
        XCTAssertTrue(subject.waitForExistence(timeout: 30), "the composer is open")
        XCTAssertEqual(subject.value as? String, "Réunion à 14 h")
        XCTAssertTrue(app.staticTexts["anna@example.com"].exists || app.buttons["anna@example.com"].exists || app.descendants(matching: .any)["anna@example.com"].exists, "recipients")
        XCTAssertTrue(app.descendants(matching: .any)["bob@example.com"].exists)
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "mailto-composer"
        attachment.lifetime = .keepAlways
        add(attachment)
        XCTAssertFalse(app.buttons["tab-mail"].isHittable && app.buttons["composeButton"].isHittable, "the composer is over the inbox")
    }

    @MainActor
    func testALinkReceivedAtLaunchOpensTheComposerAfterTheSignIn() throws {
        checkComposer(launch("-mailtoURL"))
    }

    @MainActor
    func testALinkReceivedWhileTheAppIsInUseOpensTheComposer() throws {
        checkComposer(launch("-mailtoURLWhenSignedIn"))
    }
}
