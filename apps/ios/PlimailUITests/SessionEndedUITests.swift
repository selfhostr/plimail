import XCTest

/// The server closes the live updates with 1008 « Unauthorized »: the app asks `auth.me` at once, and only its answer signs out.
final class SessionEndedUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
    }

    @MainActor
    private func launchSignedIn() -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10",
        ]
        app.launch()
        XCTAssertTrue(app.buttons["scanQRButton"].waitForExistence(timeout: 20))
        app.buttons["scanQRButton"].tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        return app
    }

    /// Signed out from another device while the app is on screen: it leaves at once, without a tap.
    @MainActor
    func testASessionEndedElsewhereShowsAtOnce() throws {
        let app = launchSignedIn()
        XCTAssertTrue(app.staticTexts["Dîner samedi ?"].firstMatch.waitForExistence(timeout: 30))
        sleep(2)
        XCTAssertTrue(MockServerControl.endSession())
        XCTAssertTrue(app.buttons["scanQRButton"].waitForExistence(timeout: 10), "back to the sign-in")
    }

    /// The socket is refused but the server still knows the user, or a Wi-Fi's page answers in its place: nothing changes.
    @MainActor
    func testARefusedSocketAloneSignsNobodyOut() throws {
        let app = launchSignedIn()
        XCTAssertTrue(app.staticTexts["Dîner samedi ?"].firstMatch.waitForExistence(timeout: 30))
        sleep(2)
        XCTAssertTrue(MockServerControl.endSession(meAnswers: true))
        sleep(6)
        XCTAssertTrue(app.buttons["tab-mail"].exists && !app.buttons["scanQRButton"].exists, "still signed in")
        addTeardownBlock { _ = MockServerControl.setCaptive("") }
        sleep(4)
        XCTAssertTrue(MockServerControl.setCaptive("html401"))
        XCTAssertTrue(MockServerControl.endSession())
        sleep(8)
        XCTAssertTrue(app.buttons["tab-mail"].exists && !app.buttons["scanQRButton"].exists, "a page is not the server")
    }
}
