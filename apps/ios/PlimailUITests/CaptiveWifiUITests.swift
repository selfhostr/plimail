import XCTest

/// A Wi-Fi with a sign-in page answers in place of the server (specs/mobile-offline.md): a redirect to another host, a 200
/// or a 401 in HTML. The phone stays signed in, the kept mail opens, and nothing goes to the page the redirect names.
final class CaptiveWifiUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
        addTeardownBlock { _ = MockServerControl.setCaptive("") }
    }

    private let subject = "Photos de la randonnée"

    @MainActor
    private func signInAndLeave() {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10",
        ]
        app.launch()
        app.buttons["scanQRButton"].tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        let row = app.staticTexts[subject].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        row.tap()
        XCTAssertTrue(app.staticTexts["senderEmail"].waitForExistence(timeout: 30), "opened once, so that it is kept")
        sleep(2)
        // Home, then killed within the account's minute: no lock covers the next launch.
        XCUIDevice.shared.press(.home)
        sleep(2)
        app.terminate()
    }

    @MainActor
    private func check(_ mode: String) {
        signInAndLeave()
        XCTAssertTrue(MockServerControl.setCaptive(mode))
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-toastSeconds", "10"]
        app.launch()
        let row = app.staticTexts[subject].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 45), "\(mode): the kept mail opens")
        XCTAssertFalse(app.buttons["scanQRButton"].exists, "\(mode): not signed out")
        row.tap()
        XCTAssertTrue(app.staticTexts["senderEmail"].waitForExistence(timeout: 30), "\(mode): the kept message opens")
        sleep(8)
        XCTAssertTrue(app.staticTexts["senderEmail"].exists && !app.buttons["scanQRButton"].exists, "\(mode): still in the app after the page answered")
        let portal = MockServerControl.portalLog()
        XCTAssertEqual(portal.hits, 0, "\(mode): the redirect to another host is not followed")
        XCTAssertEqual(portal.withCredentials, 0)
        XCUIDevice.shared.press(.home)
        sleep(2)
        app.terminate()

        // The Wi-Fi is left: the session is still there, nothing was erased.
        XCTAssertTrue(MockServerControl.setCaptive(""))
        let back = XCUIApplication()
        back.launchArguments += ["-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-toastSeconds", "10"]
        back.launch()
        // The mail, or the PIN screen that covers it: either way the phone is still signed in.
        let there = back.staticTexts[subject].firstMatch.waitForExistence(timeout: 45) || back.staticTexts["lockTitle"].exists
        XCTAssertTrue(there, "\(mode): signed in, mail there")
        XCTAssertFalse(back.buttons["scanQRButton"].exists)
    }

    @MainActor func testARedirectToAnotherHost() { check("redirect") }
    @MainActor func testA200InHtml() { check("html200") }
    @MainActor func testA401InHtml() { check("html401") }
}
