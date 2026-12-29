import XCTest

/// The Promotions folder (specs/api/promotions.md) against the mock server.
final class PromotionsUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
        XCTAssertTrue(MockServerControl.enableNews())
    }

    @MainActor
    private func openPromotions(_ app: XCUIApplication) {
        app.buttons["mailboxesButton"].tap()
        // The folder of the first account: there is no entry of its own.
        let box = app.buttons.matching(NSPredicate(format: "identifier ENDSWITH %@", "-Promotions")).firstMatch
        XCTAssertTrue(box.waitForExistence(timeout: 20))
        NewsUITest.shot(self, "boxes")
        box.tap()
        XCTAssertTrue(app.staticTexts["Soldes : -30 % ce week-end"].waitForExistence(timeout: 30))
    }

    @MainActor
    func testNotAPromotionAndUndo() throws {
        let app = NewsUITest.launch()
        openPromotions(app)
        NewsUITest.shot(self, "promotions")
        app.staticTexts["Soldes : -30 % ce week-end"].tap()
        let button = app.buttons["notPromotionButton"]
        XCTAssertTrue(button.waitForExistence(timeout: 30))
        // The body draws after the headers.
        XCTAssertTrue(app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 20))
        NewsUITest.shot(self, "promotions-mail")
        button.tap()
        NewsUITest.wait(for: "notPromotion")
        let undo = app.buttons["toastUndo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 10))
        undo.tap()
        NewsUITest.wait(for: "undo true")
    }

    /// The button the reader already had: the mail the sender asks for opens in the composer.
    @MainActor
    func testUnsubscribeFromTheMailWritesTheSendersMail() throws {
        let app = NewsUITest.launch()
        openPromotions(app)
        app.staticTexts["Soldes : -30 % ce week-end"].tap()
        XCTAssertTrue(app.buttons["notPromotionButton"].waitForExistence(timeout: 30))
        app.buttons["moreButton"].tap()
        XCTAssertTrue(app.buttons["unsubscribeButton"].waitForExistence(timeout: 10))
        app.buttons["unsubscribeButton"].tap()
        XCTAssertTrue(app.buttons["confirmUnsubscribe"].waitForExistence(timeout: 10))
        app.buttons["confirmUnsubscribe"].tap()
        XCTAssertTrue(app.textFields["subjectField"].waitForExistence(timeout: 20))
        XCTAssertEqual(app.textFields["subjectField"].value as? String, "Unsubscribe")
    }

    @MainActor
    func testSettingPutsBackAndFilesRecent() throws {
        let app = NewsUITest.launch()
        app.buttons["profileButton"].firstMatch.tap()
        XCTAssertTrue(app.buttons["settingsButton"].waitForExistence(timeout: 20))
        app.buttons["settingsButton"].tap()
        let row = app.buttons["promotionsRow"]
        NewsUITest.scroll(to: row, in: app)
        row.tap()
        let toggle = app.switches.firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 20))
        NewsUITest.shot(self, "promotions-settings")
        toggle.switches.firstMatch.tap()
        XCTAssertTrue(app.buttons["putBack"].waitForExistence(timeout: 20))
        NewsUITest.shot(self, "promotions-putback")
        app.buttons["putBack"].tap()
        NewsUITest.wait(for: "putBack")
        XCTAssertTrue(app.switches.firstMatch.waitForExistence(timeout: 10))
        sleep(1)
        app.switches.firstMatch.switches.firstMatch.tap()
        XCTAssertTrue(app.buttons["fileRecent"].waitForExistence(timeout: 20))
        app.buttons["fileRecent"].tap()
        NewsUITest.wait(for: "fileRecent")
    }
}
