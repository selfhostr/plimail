import XCTest

/// The decorations (specs/api/chat-decorations.md) against `MockServer/server.mjs`: a ring around the chat photo of the
/// members, in the conversation list, in a conversation, in the rooms list and in a call. Look at the captures: a ring
/// must not be cut off by its row, and the photo inside it must stay readable.
final class ChatDecorationsUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
    }

    @MainActor
    private func launchSignedIn(_ appearance: String) -> XCUIApplication {
        XCTAssertTrue(MockServerControl.enableRooms())
        XCTAssertTrue(MockServerControl.enableDecorations())
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-callFakeMedia",
            "-appearance", appearance,
        ]
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        scan.tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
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
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor
    private func run(_ appearance: String) throws {
        let app = launchSignedIn(appearance)
        tapWhenReady(app.buttons["tab-chat"])
        XCTAssertTrue(app.staticTexts["chatTitle"].waitForExistence(timeout: 20))
        XCTAssertTrue(element(app, "room-Café").waitForExistence(timeout: 20))
        // The images are fetched after the directory: let them draw.
        sleep(4)
        screenshot("\(appearance)-1-liste")
        tapWhenReady(element(app, "room-Café"))
        XCTAssertTrue(element(app, "callScreen").waitForExistence(timeout: 20), "the call screen opens")
        XCTAssertTrue(app.staticTexts["callStatus"].waitForLabelContaining("Connecté"), "connected")
        sleep(3)
        screenshot("\(appearance)-3-appel")
        app.buttons["callLeave"].tap()
        XCTAssertTrue(element(app, "callScreen").waitForDisappearance(timeout: 10))
        tapWhenReady(element(app, "chat-general"))
        XCTAssertTrue(app.staticTexts["Voici le plan de la salle."].waitForExistence(timeout: 20))
        sleep(3)
        screenshot("\(appearance)-2-fil")
    }

    @MainActor func testRingsLight() throws { try run("light") }
    @MainActor func testRingsDark() throws { try run("dark") }
}
