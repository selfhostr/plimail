import XCTest

/// The Messagerie tab against `MockServer/server.mjs`: the conversations, a thread, sending, a new direct message,
/// and the screen of a user who is in no organisation. Signed in by a pairing QR. The Contacts icon of Courrier is
/// checked here too.
final class ChatUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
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
        addUIInterruptionMonitor(withDescription: "system offers") { alert in
            for title in ["Autoriser", "Allow", "Plus tard", "Not Now", "Pas maintenant"] where alert.buttons[title].exists {
                alert.buttons[title].tap()
                return true
            }
            return false
        }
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
    func testConversationsThreadAndSending() throws {
        let app = launchSignedIn()
        XCTAssertFalse(app.buttons["tab-contacts"].exists, "Contacts left the bar")
        tapWhenReady(app.buttons["tab-chat"])
        XCTAssertTrue(app.staticTexts["chatTitle"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.descendants(matching: .any)["chat-general"].waitForExistence(timeout: 20), "the salon is listed")
        XCTAssertTrue(app.descendants(matching: .any)["chat-Camille Roy"].exists, "and the direct message")
        screenshot("chat-1-liste")

        tapWhenReady(app.descendants(matching: .any)["chat-general"])
        XCTAssertTrue(app.staticTexts["La réunion est à 14 h."].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["Salle B, apportez le budget."].exists, "consecutive messages of one person")
        screenshot("chat-2-fil")

        let field = app.textViews["chatField"].exists ? app.textViews["chatField"] : app.textFields["chatField"]
        tapWhenReady(field)
        field.typeText("Merci, j'arrive")
        tapWhenReady(app.buttons["chatSendButton"])
        XCTAssertTrue(app.staticTexts["Merci, j'arrive"].waitForExistence(timeout: 20), "the sent message is in the thread")
        screenshot("chat-3-envoye")
    }

    @MainActor
    func testNewDirectMessage() throws {
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-chat"])
        tapWhenReady(app.buttons["newDirectButton"])
        tapWhenReady(app.buttons["person-marc"])
        let field = app.textViews["chatField"].exists ? app.textViews["chatField"] : app.textFields["chatField"]
        XCTAssertTrue(field.waitForExistence(timeout: 20), "the new direct message opens on its thread")
        XCTAssertTrue(app.staticTexts["chatThreadEmpty"].exists || app.staticTexts["Aucun message. Dites bonjour."].exists)
    }

    @MainActor
    func testNoOrganisation() throws {
        XCTAssertTrue(MockServerControl.leaveChatOrganisation())
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-chat"])
        XCTAssertTrue(
            app.staticTexts["Vous n'êtes dans aucune organisation."].waitForExistence(timeout: 20), "the chat is closed")
        screenshot("chat-4-sans-organisation")
    }

    @MainActor
    func testContactsOpenFromCourrier() throws {
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-mail"])
        screenshot("chat-5-courrier")
        tapWhenReady(app.buttons["contactsButton"])
        XCTAssertTrue(app.staticTexts["Camille Durand"].waitForExistence(timeout: 20))
        screenshot("chat-6-contacts")
        tapWhenReady(app.buttons["contactsBack"])
        XCTAssertTrue(app.buttons["contactsButton"].waitForExistence(timeout: 10))
    }
}
