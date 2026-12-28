import XCTest

/// The scheduled mails (`mailSend.listScheduled`), from « Boîtes » and from the composer.
final class ScheduledMailsUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
    }

    @MainActor
    private func open() -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "6",
        ]
        app.launch()
        XCTAssertTrue(app.buttons["scanQRButton"].waitForExistence(timeout: 20))
        app.buttons["scanQRButton"].tap()
        XCTAssertTrue(app.staticTexts["Dîner samedi ?"].firstMatch.waitForExistence(timeout: 45))
        app.buttons["mailboxesButton"].tap()
        let entry = app.descendants(matching: .any)["scheduledMails"].firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 15))
        entry.tap()
        return app
    }

    @MainActor
    private func choose(_ action: String, on mail: Int, _ app: XCUIApplication) {
        let row = app.buttons["scheduled-5f0f4b2a-1b7e-4c3d-8a55-0c9d6a1e7b0\(mail)"]
        XCTAssertTrue(row.waitForExistence(timeout: 20) && row.waitForEnabled())
        row.tap()
        XCTAssertTrue(app.buttons["scheduled-\(action)"].waitForExistence(timeout: 10))
        app.buttons["scheduled-\(action)"].tap()
    }

    private func asked() -> [String] { MockServerControl.composed("scheduledAsked").compactMap { $0["action"] as? String } }

    @MainActor
    func testCancelAndUndo() throws {
        let app = open()
        XCTAssertTrue(app.staticTexts["Compte rendu"].waitForExistence(timeout: 20))
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "programmes"
        shot.lifetime = .keepAlways
        add(shot)
        choose("cancel", on: 1, app)
        XCTAssertTrue(app.buttons["scheduledUndo"].waitForExistence(timeout: 10))
        app.buttons["scheduledUndo"].tap()
        sleep(2)
        XCTAssertEqual(asked(), ["cancel", "restore"])
    }

    /// It may have left: sent now, it asks first.
    @MainActor
    func testAnUncertainMailAsksBeforeItGoesAgain() throws {
        let app = open()
        choose("sendNow", on: 2, app)
        XCTAssertTrue(app.buttons["confirmScheduled"].waitForExistence(timeout: 10))
        app.buttons["confirmScheduled"].tap()
        XCTAssertTrue(app.staticTexts["scheduledNotice"].waitForLabel("Envoi dans 10 secondes."))
    }

    /// Back in the composer with its file, and cancelled on the server.
    @MainActor
    func testBackToDraft() throws {
        let app = open()
        choose("backToDraft", on: 1, app)
        XCTAssertTrue(app.textFields["subjectField"].waitForExistence(timeout: 20))
        XCTAssertEqual(app.textFields["subjectField"].value as? String, "Compte rendu")
        XCTAssertTrue(app.staticTexts["note.txt"].exists)
        XCTAssertEqual(asked(), ["cancel"])
    }
}
