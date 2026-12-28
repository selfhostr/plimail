import XCTest

/// The chat photo of the user shows in the Messagerie tab only (docs/design/mobile/README.md): Courrier and Agenda keep
/// the initial, and so does the profile sheet opened from them.
final class ChatPhotoOnlyUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
        XCTAssertTrue(MockServerControl.giveMeAChatPhoto())
    }

    @MainActor
    private func launchSignedIn() -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += ["-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10"]
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        scan.tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        return app
    }

    @MainActor
    private func tapWhenReady(_ element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: 20), "\(element)")
        for _ in 0..<20 where !element.isHittable { usleep(300_000) }
        element.tap()
    }

    @MainActor
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func has(_ app: XCUIApplication, _ id: String) -> Bool { app.descendants(matching: .any)[id].exists }

    @MainActor
    func testThePhotoIsInMessagerieOnly() throws {
        let app = launchSignedIn()
        // Courrier: the initial, whatever the member has set.
        XCTAssertTrue(app.buttons["profileButton"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["profileButton"].descendants(matching: .any)["avatarInitial"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["profileButton"].descendants(matching: .any)["avatarPhoto"].exists, "no photo in Courrier")
        screenshot("photo-courrier")
        // Its profile sheet: the initial, no camera, no photo button.
        tapWhenReady(app.buttons["profileButton"])
        XCTAssertTrue(app.buttons["profileAvatar"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["chatPhotoButton"].exists)
        XCTAssertFalse(has(app, "avatarPhoto"))
        XCTAssertTrue(app.staticTexts["appVersion"].exists || app.buttons["settingsButton"].exists, "Réglages and the rest stay")
        screenshot("photo-profil-courrier")
        tapWhenReady(app.buttons["profileCloseButton"])

        tapWhenReady(app.buttons["tab-agenda"])
        XCTAssertTrue(app.buttons["profileButton"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["profileButton"].descendants(matching: .any)["avatarPhoto"].exists, "no photo in Agenda")
        XCTAssertTrue(app.buttons["profileButton"].descendants(matching: .any)["avatarInitial"].exists)
        screenshot("photo-agenda")

        tapWhenReady(app.buttons["tab-chat"])
        let avatar = app.buttons["profileButton"].descendants(matching: .any)["avatarPhoto"]
        XCTAssertTrue(avatar.waitForExistence(timeout: 20), "the photo shows in Messagerie")
        screenshot("photo-messagerie")
        tapWhenReady(app.buttons["profileButton"])
        XCTAssertTrue(app.buttons["chatPhotoButton"].waitForExistence(timeout: 10), "from Messagerie the photo can be changed")
        XCTAssertTrue(app.descendants(matching: .any)["avatarPhoto"].exists)
        screenshot("photo-profil-messagerie")
        tapWhenReady(app.buttons["profileCloseButton"])

        // Back in Courrier: the initial again, at once.
        tapWhenReady(app.buttons["tab-mail"])
        XCTAssertTrue(app.buttons["profileButton"].descendants(matching: .any)["avatarInitial"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["profileButton"].descendants(matching: .any)["avatarPhoto"].exists)
    }
}
