import XCTest

/// Leaving a channel, deleting a channel and deleting a direct message against `MockServer/server.mjs`: from the long press
/// of the list and from the sheet of the open conversation, each after a question.
final class ChatActionsUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
        XCTAssertTrue(MockServerControl.enableChatActions())
    }

    @MainActor
    private func openList() -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing,
        ]
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        scan.tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        // The system asks once whether the app may notify, over whatever is on screen.
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Autoriser"]
        if allow.waitForExistence(timeout: 8) { allow.tap() }
        tapWhenReady(app.buttons["tab-chat"])
        XCTAssertTrue(element(app, "chat-general").waitForExistence(timeout: 20))
        sleep(2)
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id] }

    @MainActor
    private func tapWhenReady(_ element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: 20), "\(element)")
        for _ in 0..<20 where !element.isHittable { usleep(300_000) }
        element.tap()
    }

    @MainActor
    func testADirectMessageIsDeletedFromTheLongPress() {
        let app = openList()
        element(app, "chat-Camille Roy").press(forDuration: 1)
        tapWhenReady(app.buttons["chatDirectDelete"])
        tapWhenReady(app.buttons["chatDirectDeleteConfirm"])
        // The row gives way to the person, with no conversation.
        XCTAssertTrue(element(app, "chat-Camille Roy").waitForNonExistence(timeout: 10))
        XCTAssertTrue(element(app, "chatPerson-camille").waitForExistence(timeout: 10))
    }

    @MainActor
    func testAMemberLeavesAChannelFromItsSheet() {
        XCTAssertTrue(MockServerControl.setChatRole("member"))
        let app = openList()
        tapWhenReady(element(app, "chat-general"))
        tapWhenReady(app.buttons["chatSettings"])
        tapWhenReady(app.buttons["chatChannelLeave"])
        tapWhenReady(app.buttons["chatChannelLeaveConfirm"])
        XCTAssertTrue(element(app, "chat-Camille Roy").waitForExistence(timeout: 10), "back on the list")
        XCTAssertTrue(element(app, "chat-general").waitForNonExistence(timeout: 10))
    }

    @MainActor
    func testAChannelReadIsMarkedUnreadAgain() {
        XCTAssertTrue(MockServerControl.setChatRole("member"))
        let app = openList()
        let row = element(app, "chat-general")
        row.press(forDuration: 1)
        XCTAssertTrue(app.buttons["chatChannelLeave"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["chatChannelDelete"].exists, "made by someone else")
        XCTAssertFalse(app.buttons["chatMarkUnread"].exists, "something is unread")
        tapWhenReady(app.buttons["chatMarkRead"])
        sleep(1)
        row.press(forDuration: 1)
        tapWhenReady(app.buttons["chatMarkUnread"])
        sleep(1)
        row.press(forDuration: 1)
        XCTAssertTrue(app.buttons["chatMarkRead"].waitForExistence(timeout: 5), "unread again, and it stays so")
        XCTAssertFalse(app.buttons["chatMarkUnread"].exists)
    }

    @MainActor
    func testAnAdministratorDeletesAChannelFromTheLongPress() {
        let app = openList()
        element(app, "chat-general").press(forDuration: 1)
        XCTAssertTrue(app.buttons["chatChannelDelete"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["chatChannelLeave"].exists, "an administrator stays")
        app.buttons["chatChannelDelete"].tap()
        tapWhenReady(app.buttons["chatChannelDeleteConfirm"])
        XCTAssertTrue(element(app, "chat-general").waitForNonExistence(timeout: 10))
    }
}
