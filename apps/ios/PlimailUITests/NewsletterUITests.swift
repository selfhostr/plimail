import XCTest

/// The Newsletters page (specs/api/mail-read.md#mailnewsletters) against the mock server.
final class NewsletterUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
    }

    @MainActor
    private func openPage(_ app: XCUIApplication) {
        app.buttons["mailboxesButton"].tap()
        let box = app.buttons["newslettersBox"]
        XCTAssertTrue(box.waitForExistence(timeout: 20))
        box.tap()
        XCTAssertTrue(app.staticTexts["La Gazette du Lac"].waitForExistence(timeout: 20))
    }

    @MainActor
    func testAnOlderServerShowsNoEntry() throws {
        let app = NewsUITest.launch()
        app.buttons["mailboxesButton"].tap()
        XCTAssertTrue(app.buttons["allMailboxes"].waitForExistence(timeout: 20))
        sleep(2)
        XCTAssertFalse(app.buttons["newslettersBox"].exists)
        XCTAssertFalse(app.buttons["promotionsBox"].exists)
    }

    @MainActor
    func testUnsubscribeArchivingTheOldMails() throws {
        XCTAssertTrue(MockServerControl.enableNews())
        let app = NewsUITest.launch()
        openPage(app)
        NewsUITest.shot(self, "newsletters")
        app.buttons["unsubscribe-news@gazette.example"].tap()
        XCTAssertTrue(app.buttons["confirmNewsletter"].waitForExistence(timeout: 10))
        XCTAssertTrue(MockServerControl.newsCalls().isEmpty, "nothing is asked before the touch")
        app.buttons["old-archive"].tap()
        NewsUITest.shot(self, "newsletters-question")
        app.buttons["confirmNewsletter"].tap()
        NewsUITest.wait(for: "archive 2")
        XCTAssertTrue(MockServerControl.newsCalls().contains("unsubscribe news@gazette.example"))
    }

    /// The mail is written from the address that receives the newsletter, with its subject and text only.
    @MainActor
    func testUnsubscribeByMailFromTheReceivingAddress() throws {
        XCTAssertTrue(MockServerControl.enableNews())
        let app = NewsUITest.launch()
        openPage(app)
        let button = app.buttons["unsubscribe-club@photo.example"]
        NewsUITest.scroll(to: button, in: app)
        button.tap()
        app.buttons["confirmNewsletter"].tap()
        XCTAssertTrue(app.textFields["subjectField"].waitForExistence(timeout: 20))
        XCTAssertEqual(app.textFields["subjectField"].value as? String, "Unsubscribe")
        XCTAssertTrue(app.staticTexts["leave@lists.example"].exists || app.buttons["leave@lists.example"].exists
            || app.otherElements.containing(NSPredicate(format: "label CONTAINS %@", "leave@lists.example")).count > 0)
        XCTAssertFalse(app.staticTexts["spy@example.net"].exists)
        NewsUITest.shot(self, "newsletters-mail")
    }

    @MainActor
    func testDoneAndBlock() throws {
        XCTAssertTrue(MockServerControl.enableNews())
        let app = NewsUITest.launch()
        openPage(app)
        let done = app.buttons["done-promo@jeux.example"]
        NewsUITest.scroll(to: done, in: app)
        done.tap()
        NewsUITest.wait(for: "done promo@jeux.example")
        let block = app.buttons["block-win@loterie.example"]
        NewsUITest.scroll(to: block, in: app)
        block.tap()
        XCTAssertTrue(app.buttons["confirmBlock"].waitForExistence(timeout: 10))
        app.buttons["confirmBlock"].tap()
        NewsUITest.wait(for: "block win@loterie.example")
    }
}

/// What the Newsletters and Promotions tests share.
enum NewsUITest {
    @MainActor
    static func launch(language: String = "fr", extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(\(language))", "-AppleLocale", "\(language)_CH", "-qrPayload", pairing, "-toastSeconds", "5",
        ] + extra
        app.launch()
        XCTAssertTrue(app.buttons["scanQRButton"].waitForExistence(timeout: 20))
        app.buttons["scanQRButton"].tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        return app
    }

    @MainActor
    static func scroll(to element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<6 where !(element.exists && element.isHittable) { app.swipeUp() }
        XCTAssertTrue(element.waitForExistence(timeout: 10))
        // Scrolled too far, it is under the page's header, which takes the tap.
        let page = app.windows.firstMatch
        for _ in 0..<4 where element.frame.midY < page.frame.height * 0.2 {
            page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(
                forDuration: 0.05, thenDragTo: page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.65)))
        }
    }

    static func wait(for call: String) {
        for _ in 0..<60 where !MockServerControl.newsCalls().contains(call) { Thread.sleep(forTimeInterval: 0.5) }
        XCTAssertTrue(MockServerControl.newsCalls().contains(call), "\(call) in \(MockServerControl.newsCalls())")
    }

    @MainActor
    static func shot(_ test: XCTestCase, _ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        test.add(shot)
    }
}
