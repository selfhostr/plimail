import XCTest

/// Emoji-only messages are drawn big in a fixed box: touching them plays a pop, which must not move the rows around them.
final class ChatEmojiMotionUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
        XCTAssertTrue(MockServerControl.addEmojiMessages())
    }

    @MainActor
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor
    func testAPopMovesNoRow() throws {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += ["-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing]
        app.launch()
        app.buttons["scanQRButton"].tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45))
        app.buttons["tab-chat"].tap()
        let general = app.descendants(matching: .any)["chat-general"]
        XCTAssertTrue(general.waitForExistence(timeout: 20))
        general.tap()
        let text = app.staticTexts["Merci, à demain."]
        XCTAssertTrue(text.waitForExistence(timeout: 20))
        let big = app.staticTexts["😀😂👍🎉🔥✨💯🙌😎🥳"]
        XCTAssertTrue(big.waitForExistence(timeout: 10), "the ten emojis")
        sleep(1)
        let before = (text.frame, big.frame, app.staticTexts["😀😂👍"].frame)
        screenshot("emoji-before")
        for _ in 0..<3 {
            big.tap()
            usleep(150_000)
            app.staticTexts["😀😂👍"].tap()
            usleep(150_000)
        }
        // The pop lasts less than a second: read the frames during and after it.
        let during = (text.frame, big.frame)
        screenshot("emoji-during")
        sleep(2)
        let after = (text.frame, big.frame, app.staticTexts["😀😂👍"].frame)
        XCTAssertEqual(during.0, before.0, "the next row does not move while an emoji pops")
        XCTAssertEqual(after.0, before.0, "nor after")
        XCTAssertEqual(after.1, before.1, "the emoji keeps its box")
        XCTAssertEqual(after.2, before.2, "and so do the three")
        screenshot("emoji-after")
    }
}
