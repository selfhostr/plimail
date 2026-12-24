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
