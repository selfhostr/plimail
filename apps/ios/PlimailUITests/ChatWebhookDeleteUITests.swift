import XCTest

/// Who may delete a webhook's message (a manager of the team, or the person who made the webhook), the confirmation
/// sheet, and the group button an external user does not get, against `MockServer/server.mjs`.
final class ChatWebhookDeleteUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
    }

    @MainActor
    private func launchSignedIn() -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10",
        ]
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
    private func openGeneral(_ app: XCUIApplication) {
        tapWhenReady(app.buttons["tab-chat"])
        tapWhenReady(app.descendants(matching: .any)["chat-general"])
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20))
    }

    @MainActor
    private func openActions(_ app: XCUIApplication, on text: String) {
        let message = app.staticTexts[text]
        XCTAssertTrue(message.waitForExistence(timeout: 20), text)
        message.press(forDuration: 0.9)
        XCTAssertTrue(app.buttons["react-👍"].waitForExistence(timeout: 10), "the actions open")
    }

    @MainActor
    private func closeActions(_ app: XCUIApplication) {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
        XCTAssertTrue(app.buttons["react-👍"].waitForNonExistence(timeout: 10))
    }

    /// A plain member of the team: the message of the webhook they made, and only that one, can be deleted.
    @MainActor
    func testAMemberDeletesTheMessageOfTheirOwnWebhookOnly() throws {
        XCTAssertTrue(MockServerControl.setChatRole("member"))
        XCTAssertTrue(MockServerControl.addChatWebhooks())
        let app = launchSignedIn()
        openGeneral(app)
        openActions(app, on: "Disque à 91 %")
        XCTAssertFalse(app.buttons["chatDeleteMessage"].exists, "someone else's webhook: nothing to delete")
        screenshot("webhook-member-other")
        closeActions(app)

        // The list of webhooks is read after the messages: give it a moment.
        openActions(app, on: "Build vert sur main")
        XCTAssertTrue(app.buttons["chatDeleteMessage"].waitForExistence(timeout: 15), "the webhook the user made")
        XCTAssertFalse(app.buttons["chatEditMessage"].exists, "a webhook's message is never edited")
        tapWhenReady(app.buttons["chatDeleteMessage"])
        let confirm = app.buttons["chatDeleteConfirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 10))
        XCTAssertTrue(confirm.isHittable, "the confirmation is not cut off")
        XCTAssertTrue(XCUIScreen.main.screenshot().image.size.height >= confirm.frame.maxY, "and is on the screen")
        screenshot("webhook-confirm")
        tapWhenReady(confirm)
        XCTAssertTrue(app.staticTexts["Message supprimé"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.staticTexts["Build vert sur main"].exists)
    }

    /// An organisation admin manages the team: both webhooks' messages can be deleted.
    @MainActor
    func testAnAdminDeletesAnyWebhookMessage() throws {
        XCTAssertTrue(MockServerControl.addChatWebhooks())
        let app = launchSignedIn()
        openGeneral(app)
        openActions(app, on: "Disque à 91 %")
        XCTAssertTrue(app.buttons["chatDeleteMessage"].waitForExistence(timeout: 10))
        tapWhenReady(app.buttons["chatDeleteMessage"])
        XCTAssertTrue(app.buttons["chatDeleteConfirm"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["chatDeleteConfirm"].isHittable, "the confirmation is not cut off")
        screenshot("webhook-admin-confirm")
        tapWhenReady(app.buttons["chatDeleteCancel"])
        closeActions(app)
        openActions(app, on: "Build vert sur main")
        XCTAssertTrue(app.buttons["chatDeleteMessage"].waitForExistence(timeout: 10))
    }

    /// An external user (`createChannels: false`) is offered no group: the button goes straight to a message.
    @MainActor
    func testWithoutCreateChannelsThereIsNoNewGroup() throws {
        XCTAssertTrue(MockServerControl.setChatCreateChannels(false))
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-chat"])
        tapWhenReady(app.buttons["newDirectButton"])
        XCTAssertFalse(app.buttons["newGroupAction"].waitForExistence(timeout: 3), "no Nouveau groupe")
        XCTAssertTrue(app.staticTexts["Nouveau message"].waitForExistence(timeout: 10), "the new message sheet opens at once")
        screenshot("no-new-group")
    }
}
