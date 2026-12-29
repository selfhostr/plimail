import XCTest

/// Messagerie has the same round button as Courrier and Agenda: same place, whatever the list does, opens the creation (a message or a group), and is not over an open conversation.
final class ChatComposeButtonUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
    }

    @MainActor
    private func launchSignedIn() -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += ["-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10", "-appearance", "light"]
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
    func testTheRoundButtonNeverChangesAndCreates() throws {
        XCTAssertTrue(MockServerControl.addManyChatSalons())
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-chat"])
        let button = app.buttons["newDirectButton"]
        XCTAssertTrue(button.waitForExistence(timeout: 20), "the floating button is in Messagerie")
        XCTAssertEqual(app.buttons.matching(identifier: "newDirectButton").count, 1, "and only that one: none at the top right")
        XCTAssertEqual(button.label, "Nouveau message", "VoiceOver reads what it does")
        let frame = button.frame
        XCTAssertEqual(frame.width, frame.height, accuracy: 1, "round")
        XCTAssertLessThan(frame.width, 64, "without a label")
        XCTAssertGreaterThan(frame.minY, app.frame.height * 0.6, "at the bottom")
        XCTAssertGreaterThan(frame.maxX, app.frame.width - 24, "at the right")
        screenshot("compose-messagerie")

        let list = app.collectionViews.firstMatch
        for _ in 0..<3 { list.swipeUp() }
        sleep(1)
        screenshot("compose-messagerie-defile")
        XCTAssertEqual(button.frame, frame, "it does not move nor shrink when the list scrolls")

        tapWhenReady(button)
        XCTAssertTrue(app.buttons["newDirectAction"].waitForExistence(timeout: 10), "a message")
        XCTAssertTrue(app.buttons["newGroupAction"].exists, "or a group")
        tapWhenReady(app.buttons["newGroupAction"])
        XCTAssertTrue(app.textFields["chatGroupName"].waitForExistence(timeout: 10), "the group creation opens")
    }

    @MainActor
    func testNoFloatingButtonInAConversationAndTheLastRowIsReachable() throws {
        XCTAssertTrue(MockServerControl.addManyChatSalons())
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-chat"])
        let list = app.collectionViews.firstMatch
        XCTAssertTrue(list.waitForExistence(timeout: 20))
        for _ in 0..<6 { list.swipeUp() }
        let last = app.descendants(matching: .any)["chat-salon-14"]
        XCTAssertTrue(last.waitForExistence(timeout: 5))
        let button = app.buttons["newDirectButton"]
        XCTAssertTrue(last.frame.maxY <= button.frame.minY + 1 || last.frame.maxX < button.frame.minX, "the last row is not under the button")
        tapWhenReady(last)
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["newDirectButton"].exists, "no floating button over the field")
    }

    /// The three tabs side by side for the review.
    @MainActor
    func testCaptureOfTheThreeTabs() throws {
        let app = launchSignedIn()
        screenshot("compose-courrier")
        tapWhenReady(app.buttons["tab-agenda"])
        XCTAssertTrue(app.buttons["newEventButton"].waitForExistence(timeout: 20))
        screenshot("compose-agenda")
        tapWhenReady(app.buttons["tab-chat"])
        XCTAssertTrue(app.buttons["newDirectButton"].waitForExistence(timeout: 20))
        screenshot("compose-messagerie-3")
    }
}
