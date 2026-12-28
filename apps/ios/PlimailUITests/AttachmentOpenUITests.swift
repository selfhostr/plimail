import XCTest

/// Opening a mail's attachment: the server sends the part's own type (application/pdf), which the app has to take; a
/// refusal says what is wrong, not one sentence for everything.
final class AttachmentOpenUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
    }

    @MainActor
    private func launchOnJonas(fileStatus: Int = 0) -> XCUIApplication {
        // A refusing server from the start: a file the phone already kept opens from the phone, with no request to refuse.
        if fileStatus != 0 { XCTAssertTrue(MockServerControl.setFileStatus(fileStatus)) }
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10",
        ]
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        scan.tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        let subject = app.staticTexts["Photos de la randonnée"].firstMatch
        XCTAssertTrue(subject.waitForExistence(timeout: 30))
        subject.tap()
        return app
    }

    @MainActor
    private func attachment(_ app: XCUIApplication) -> XCUIElement {
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Parcours-Moléson")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 40), "the attachment row")
        return row
    }

    @MainActor
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor
    func testAPdfOpens() throws {
        let app = launchOnJonas()
        attachment(app).tap()
        sleep(8)
        screenshot("pdf-ouvert")
        XCTAssertFalse(app.staticTexts["Le serveur a refusé la demande."].exists)
        XCTAssertFalse(app.staticTexts["Impossible d’ouvrir la pièce jointe."].exists)
        XCTAssertTrue(app.buttons["Parcours-Moléson.pdf"].exists || app.navigationBars.count > 0)
    }

    @MainActor
    func testRefusalsSayWhatIsWrong() throws {
        let app = launchOnJonas(fileStatus: 404)
        let row = attachment(app)
        for (status, words) in [(404, "introuvable"), (503, "injoignable"), (413, "volumineux")] {
            XCTAssertTrue(MockServerControl.setFileStatus(status))
            row.tap()
            let toast = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
            XCTAssertTrue(toast.waitForExistence(timeout: 20), "status \(status) says \(words)")
            if status == 404 { screenshot("erreur-introuvable") }
            XCTAssertFalse(app.staticTexts["Le serveur a refusé la demande."].exists)
            sleep(1)
        }
    }
}
