import XCTest

/// « Répondre » on a chat message: the bar above the field, the line above the answer, a tap on it, an old quote written in
/// the text, a deleted original, and a server before replies, against `MockServer/server.mjs` (`chat?replies=1`, `=old`).
final class ChatReplyUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
        XCTAssertTrue(MockServerControl.addChatReplies())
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
    private func openGeneral(_ app: XCUIApplication) {
        tapWhenReady(app.buttons["tab-chat"])
        tapWhenReady(app.descendants(matching: .any)["chat-general"])
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20))
    }

    @MainActor
    private func line(_ app: XCUIApplication, _ label: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: "chatReplyLine")
            .matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    /// The answers of the seed show who they answer, the old quote shows like a reply, and a deleted original is worded.
    @MainActor
    func testRepliesShowWhatTheyAnswer() throws {
        let app = launchSignedIn()
        openGeneral(app)
        XCTAssertTrue(line(app, "En réponse à Camille Roy : On mange à midi ?").waitForExistence(timeout: 20))
        XCTAssertTrue(line(app, "En réponse à Alex Martin : Oui, 12 h 30.").exists, "the old quote, like a reply")
        XCTAssertFalse(app.staticTexts["> Alex Martin: Oui, 12 h 30."].exists, "the quote is not repeated in the bubble")
        XCTAssertTrue(line(app, "En réponse à Alex Martin : Message supprimé").exists, "a deleted original")
    }

    /// « Répondre » puts the bar above the field (kept until cancelled), and the answer goes with its line.
    @MainActor
    func testReplyBarThenSend() throws {
        let app = launchSignedIn()
        openGeneral(app)
        let question = app.staticTexts["On mange à midi ?"].firstMatch
        XCTAssertTrue(question.waitForExistence(timeout: 20))
        question.press(forDuration: 0.9)
        tapWhenReady(app.buttons["chatReplyMessage"])
        XCTAssertTrue(app.descendants(matching: .any)["chatReplyBanner"].waitForExistence(timeout: 10))
        tapWhenReady(app.buttons["chatReplyCancel"])
        XCTAssertTrue(app.descendants(matching: .any)["chatReplyBanner"].waitForNonExistence(timeout: 10))
        // The keyboard is up since « Répondre »: on the tall screens it lifts the question under the title bar, where a press
        // reaches the bar and not the message. Back in sight first, as a user would.
        let title = app.staticTexts["chatThreadTitle"]
        for _ in 0..<4 where question.frame.minY < title.frame.maxY + 40 {
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
            start.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.42)))
        }
        question.press(forDuration: 0.9)
        tapWhenReady(app.buttons["chatReplyMessage"])
        let field = app.textFields["chatField"].exists ? app.textFields["chatField"] : app.textViews["chatField"]
        tapWhenReady(field)
        field.typeText("Avec plaisir")
        tapWhenReady(app.buttons["chatSendButton"])
        XCTAssertTrue(app.descendants(matching: .any)["chatReplyBanner"].waitForNonExistence(timeout: 10), "gone once sent")
        XCTAssertTrue(app.staticTexts["Avec plaisir"].waitForExistence(timeout: 15))
        XCTAssertEqual(line(app, "En réponse à Camille Roy : On mange à midi ?").exists, true)
    }

    /// A server before replies: « Répondre » still works, and writes the quote in the text as before.
    @MainActor
    func testOlderServerKeepsTheQuote() throws {
        XCTAssertTrue(MockServerControl.setChatRepliesOld())
        let app = launchSignedIn()
        openGeneral(app)
        let question = app.staticTexts["On mange à midi ?"].firstMatch
        XCTAssertTrue(question.waitForExistence(timeout: 20))
        question.press(forDuration: 0.9)
        tapWhenReady(app.buttons["chatReplyMessage"])
        let field = app.textFields["chatField"].exists ? app.textFields["chatField"] : app.textViews["chatField"]
        tapWhenReady(field)
        field.typeText("Oui")
        tapWhenReady(app.buttons["chatSendButton"])
        XCTAssertTrue(app.staticTexts["Oui"].waitForExistence(timeout: 15), "the quote is read back as a reply, the text stays")
        XCTAssertTrue(line(app, "En réponse à Camille Roy : On mange à midi ?").waitForExistence(timeout: 10))
    }
}
