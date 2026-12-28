import XCTest

/// The link cards under a message (a large picture, a small icon, a video) with their removal by the author, and the edit
/// of a post's title and text, against `MockServer/server.mjs` (`chat?previews=1`, `chat?posts=1`).
final class ChatPreviewsEditUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
        XCTAssertTrue(MockServerControl.addChatLinkPreviews())
        XCTAssertTrue(MockServerControl.addChatPosts())
    }

    @MainActor
    private func launchSignedIn(extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10",
        ] + extra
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

    @MainActor
    private func card(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)["linkPreview-\(id)"] }

    @MainActor
    private func open(_ app: XCUIApplication, _ channel: String) {
        tapWhenReady(app.buttons["tab-chat"])
        tapWhenReady(app.descendants(matching: .any)["chat-\(channel)"])
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20))
    }

    @MainActor
    private func look(_ app: XCUIApplication, _ suffix: String) {
        open(app, "general")
        XCTAssertTrue(card(app, "pv-video").waitForExistence(timeout: 20), "the video card")
        XCTAssertTrue(card(app, "pv-icon").exists, "the small icon card")
        screenshot("cartes-bas-\(suffix)")
        for _ in 0..<3 { app.swipeDown() }
        XCTAssertTrue(card(app, "pv-large").waitForExistence(timeout: 10), "the large picture card")
        screenshot("cartes-haut-\(suffix)")
    }

    @MainActor
    func testCardsLight() throws { look(launchSignedIn(extra: ["-appearance", "light"]), "clair") }

    @MainActor
    func testCardsDark() throws { look(launchSignedIn(extra: ["-appearance", "dark"]), "sombre") }

    /// Only the author takes a card off, for everyone.
    @MainActor
    func testTheAuthorRemovesTheirCardOnly() throws {
        let app = launchSignedIn()
        open(app, "general")
        XCTAssertTrue(card(app, "pv-video").waitForExistence(timeout: 20))
        card(app, "pv-video").press(forDuration: 0.9)
        sleep(1)
        XCTAssertFalse(app.buttons["removePreview"].exists, "not on someone else's message")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
        let icon = card(app, "pv-icon")
        XCTAssertTrue(icon.waitForExistence(timeout: 10))
        icon.press(forDuration: 0.9)
        screenshot("carte-retrait")
        tapWhenReady(app.buttons["removePreview"])
        XCTAssertTrue(icon.waitForNonExistence(timeout: 15), "the card is gone")
        XCTAssertTrue(card(app, "pv-video").exists, "the others stay")
    }

    /// The author renames a post and rewrites its text; it shows at once, marked as edited.
    @MainActor
    func testEditAPostsTitleAndText() throws {
        let app = launchSignedIn(extra: ["-appearance", "dark"])
        open(app, "annonces")
        tapWhenReady(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "🎉 Réunion mardi")).firstMatch)
        XCTAssertTrue(app.descendants(matching: .any)["postHeading"].waitForExistence(timeout: 20))
        tapWhenReady(app.buttons["postEdit"])
        let title = app.textFields["postEditTitle"]
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        screenshot("post-modifier")
        title.tap()
        title.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 20))
        title.typeText("Réunion jeudi")
        let content = app.textFields["postEditContent"].exists ? app.textFields["postEditContent"] : app.textViews["postEditContent"]
        content.tap()
        content.typeText(" Apportez vos notes.")
        screenshot("post-modifier-saisi")
        tapWhenReady(app.buttons["postEditSave"])
        XCTAssertTrue(app.buttons["postEditSave"].waitForNonExistence(timeout: 15), "the sheet closes")
        XCTAssertTrue(app.staticTexts["Réunion jeudi"].waitForExistence(timeout: 15), "the new title")
        screenshot("post-modifie")
    }
}
