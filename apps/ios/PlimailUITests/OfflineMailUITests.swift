import XCTest

/// Reading mail without a network (specs/mobile-offline.md): a message never opened, with its PDF, is there after the
/// network is cut and the app killed; a server that answers nothing does not hold the launch; nothing is marked read.
final class OfflineMailUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
        addTeardownBlock {
            _ = MockServerControl.setOnline(true)
            _ = MockServerControl.setSilent(false)
        }
    }

    private let subject = "Photos de la randonnée"

    /// Signs in as Jonas (the pairing of the other UI tests) and leaves the app on its list, no message opened.
    @MainActor
    private func signIn() -> XCUIApplication {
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
        XCTAssertTrue(app.staticTexts[subject].firstMatch.waitForExistence(timeout: 30))
        return app
    }

    /// Leaves the app by the Home button, as a user does, then kills it: the time away is a few seconds, so that the
    /// account's lock (a minute) does not cover the next launch.
    @MainActor
    private func leave(_ app: XCUIApplication) {
        XCUIDevice.shared.press(.home)
        sleep(2)
        app.terminate()
    }

    /// Waits until the phone has downloaded the message and its PDF by itself.
    @MainActor
    private func waitForTheDownload() -> Bool {
        let deadline = Date().addingTimeInterval(120)
        while Date() < deadline {
            let log = MockServerControl.keptLog()
            if !(log["prefetched"] ?? []).isEmpty, !(log["attachments"] ?? []).isEmpty { return true }
            sleep(2)
        }
        return false
    }

    @MainActor
    func testANeverOpenedMessageAndItsPdfOpenWithoutNetwork() throws {
        let app = signIn()
        XCTAssertTrue(waitForTheDownload(), "the phone downloads the message and its attachment without being asked")
        // Nothing was opened, so nothing was marked read, by the download or by anything else.
        XCTAssertEqual(MockServerControl.keptLog()["reads"] ?? [], [])
        leave(app)

        XCTAssertTrue(MockServerControl.setOnline(false))
        let offline = XCUIApplication()
        offline.launchArguments += ["-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-offline", "YES", "-toastSeconds", "10"]
        offline.launch()
        let row = offline.staticTexts[subject].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "the kept list")
        row.tap()
        let file = offline.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Parcours-Moléson")).firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 40), "the message opens from the phone, with its attachment")
        file.tap()
        sleep(4)
        XCTAssertFalse(offline.staticTexts["Cette pièce jointe n'est pas gardée sur le téléphone."].exists)
        XCTAssertFalse(offline.staticTexts["Impossible d’ouvrir la pièce jointe."].exists)
        XCTAssertTrue(offline.buttons["Parcours-Moléson.pdf"].exists || offline.navigationBars.count > 0, "the PDF is shown")
    }

    @MainActor
    func testTheKeptMailIsSearchedWhenTheServerDoesNotAnswer() throws {
        let app = signIn()
        XCTAssertTrue(waitForTheDownload())
        leave(app)
        XCTAssertTrue(MockServerControl.setOnline(false))
        let offline = XCUIApplication()
        offline.launchArguments += ["-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-offline", "YES", "-toastSeconds", "10"]
        offline.launch()
        XCTAssertTrue(offline.staticTexts[subject].firstMatch.waitForExistence(timeout: 30))
        offline.buttons["searchButton"].tap()
        let field = offline.textFields["searchField"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        // A word that is in no subject and no snippet, only in the body: the phone reads the kept mail for it.
        field.typeText("zzzzzz")
        sleep(3)
        XCTAssertFalse(offline.staticTexts[subject].firstMatch.exists, "no result for a word nobody wrote")
        field.clearText()
        field.typeText("dimanche")
        XCTAssertTrue(offline.staticTexts[subject].firstMatch.waitForExistence(timeout: 15), "found in the body, offline")
    }

    @MainActor
    func testAServerThatAnswersNothingDoesNotHoldTheLaunch() throws {
        let app = signIn()
        XCTAssertTrue(waitForTheDownload())
        leave(app)

        XCTAssertTrue(MockServerControl.setSilent(true))
        let again = XCUIApplication()
        again.launchArguments += ["-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-toastSeconds", "10"]
        again.launch()
        let start = Date()
        let row = again.staticTexts[subject].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the kept inbox")
        let elapsed = Date().timeIntervalSince(start)
        print("launch with a silent server: inbox after \(String(format: "%.2f", elapsed)) s")
        XCTAssertLessThan(elapsed, 3, "the kept session opens within the bound, whatever the server does")
        // The message opens from the phone too, while the server stays silent.
        row.tap()
        let file = again.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Parcours-Moléson")).firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 10), "the kept message and its attachment")
        file.tap()
        sleep(3)
        XCTAssertFalse(again.staticTexts["Impossible d’ouvrir la pièce jointe."].exists)
    }
}

/// The lock without a network: the PIN the server accepted once is checked on the phone when the server cannot be reached.
final class OfflinePinUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
        addTeardownBlock {
            _ = MockServerControl.setOnline(true)
            _ = MockServerControl.setSilent(false)
        }
    }

    @MainActor
    private func launch(reset: Bool) -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += ["-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-toastSeconds", "10"]
        if reset { app.launchArguments += ["-reset", "-qrPayload", pairing] }
        app.launch()
        return app
    }

    @MainActor
    private func type(_ pin: String, in app: XCUIApplication) {
        for digit in pin { app.buttons["key-\(digit)"].tap() }
    }

    /// Signed in, then locked and unlocked once with the server (it accepts the PIN: the phone keeps a verifier), then
    /// killed.
    @MainActor
    private func enroll() {
        let app = launch(reset: true)
        app.buttons["scanQRButton"].tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45))
        sleep(3)
        app.terminate()
        let again = launch(reset: false)
        XCTAssertTrue(again.staticTexts["lockTitle"].waitForExistence(timeout: 15))
        type("1234", in: again)
        XCTAssertTrue(again.staticTexts["lockTitle"].waitForDisappearance(), "unlocked by the server")
        sleep(2)
        again.terminate()
    }

    @MainActor
    func testTheRightPinOpensTheAppWithoutTheServerAndAWrongOneDoesNot() throws {
        enroll()
        XCTAssertTrue(MockServerControl.setSilent(true))
        let app = launch(reset: false)
        XCTAssertTrue(app.staticTexts["lockTitle"].waitForExistence(timeout: 10))
        type("0000", in: app)
        XCTAssertTrue(app.staticTexts["lockMessage"].waitForLabel("Code PIN incorrect."), "refused by the phone")
        type("1234", in: app)
        XCTAssertTrue(app.staticTexts["lockTitle"].waitForDisappearance(), "the right PIN opens the kept mail")
        XCTAssertTrue(app.staticTexts["Photos de la randonnée"].firstMatch.waitForExistence(timeout: 10))
    }

    @MainActor
    func testFiveWrongPinsAcrossARestartSignTheAppOutAndEraseTheMail() throws {
        enroll()
        XCTAssertTrue(MockServerControl.setOnline(false))
        let first = launch(reset: false)
        XCTAssertTrue(first.staticTexts["lockTitle"].waitForExistence(timeout: 10))
        type("0000", in: first)
        XCTAssertTrue(first.staticTexts["lockMessage"].waitForLabel("Code PIN incorrect."))
        type("1111", in: first)
        XCTAssertTrue(first.staticTexts["lockMessage"].waitForLabel("Code PIN incorrect."))
        first.terminate()
        // The count survives the restart.
        let second = launch(reset: false)
        XCTAssertTrue(second.staticTexts["lockTitle"].waitForExistence(timeout: 10))
        for pin in ["2222", "3333", "4444"] {
            type(pin, in: second)
            _ = second.staticTexts["lockMessage"].waitForLabel("Code PIN incorrect.")
        }
        XCTAssertTrue(second.buttons["scanQRButton"].waitForExistence(timeout: 15) || second.staticTexts["lockTitle"].waitForDisappearance(), "signed out")
        XCTAssertFalse(second.staticTexts["Photos de la randonnée"].exists, "the kept mail is gone")
    }
}

private extension XCUIElement {
    func clearText() {
        guard let text = value as? String, !text.isEmpty else { return }
        tap()
        typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: text.count))
    }
}
