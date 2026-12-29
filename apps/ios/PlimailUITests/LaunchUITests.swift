import XCTest

/// A launch shows the list this phone kept, whatever the server does, and nothing before it; the server's word comes after.
final class LaunchUITests: XCTestCase {
    private let subject = "Photos de la randonnée"

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
        addTeardownBlock {
            _ = MockServerControl.setSilent(false)
            _ = MockServerControl.reset()
        }
    }

    /// Signs in, waits for the list to be kept, leaves by the Home button and closes the app: within the lock's delay.
    @MainActor
    private func signInAndClose() {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += ["-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing]
        app.launch()
        XCTAssertTrue(app.buttons["scanQRButton"].waitForExistence(timeout: 20))
        app.buttons["scanQRButton"].tap()
        XCTAssertTrue(app.staticTexts[subject].firstMatch.waitForExistence(timeout: 60), "signed in")
        sleep(3)
        XCUIDevice.shared.press(.home)
        sleep(1)
        app.terminate()
    }

    @MainActor
    private func relaunch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR"] + extra
        app.launch()
        return app
    }

    /// The server answers nothing: `launch()` returns once the app is idle, and the list is there already.
    @MainActor
    func testTheKeptListIsThereBeforeTheServerAnswers() throws {
        signInAndClose()
        XCTAssertTrue(MockServerControl.setSilent(true))
        let app = relaunch()
        XCTAssertTrue(app.staticTexts[subject].firstMatch.waitForExistence(timeout: 1), "the kept list, without the server")
    }

    /// The session was ended elsewhere: the kept list, then the sign-in, and nothing of the mail at the next launch.
    @MainActor
    func testARefusedSessionLeadsToTheSignIn() throws {
        signInAndClose()
        XCTAssertTrue(MockServerControl.endSession())
        let app = relaunch()
        XCTAssertTrue(app.buttons["scanQRButton"].waitForExistence(timeout: 15), "asked to sign in")
        app.terminate()
        let again = relaunch()
        XCTAssertTrue(again.buttons["scanQRButton"].waitForExistence(timeout: 15))
        XCTAssertFalse(again.staticTexts[subject].exists)
    }

    /// A sign-in that never ended (`signingIn` stays set): what is kept may be somebody else's, so the server says first who it is.
    @MainActor
    func testNothingKeptShowsAfterASignInThatDidNotEnd() throws {
        signInAndClose()
        XCTAssertTrue(MockServerControl.setSilent(true))
        let app = relaunch(["-signingIn", "YES"])
        XCTAssertFalse(app.staticTexts[subject].firstMatch.waitForExistence(timeout: 6), "nothing without the server's word")
        XCTAssertFalse(app.buttons["tab-mail"].exists)
    }

    /// Nothing to open and no server: the first screen comes and stays, the server is not asked again and again behind it.
    @MainActor
    func testAServerOutOfReachIsNotAskedForEver() throws {
        signInAndClose()
        XCTAssertTrue(MockServerControl.setOnline(false))
        addTeardownBlock { _ = MockServerControl.setOnline(true) }
        let app = relaunch(["-signingIn", "YES"])
        XCTAssertTrue(app.buttons["scanQRButton"].waitForExistence(timeout: 20))
        for _ in 0..<20 {
            XCTAssertTrue(app.buttons["scanQRButton"].exists, "the screen went away by itself")
            usleep(150_000)
        }
    }

    /// The PIN was set on the web since the last launch: the server's answer locks the app.
    @MainActor
    func testAPinSetElsewhereLocksOnceTheServerSaysSo() throws {
        XCTAssertTrue(MockServerControl.setPin(false))
        signInAndClose()
        XCTAssertTrue(MockServerControl.setPin(true))
        sleep(62)  // longer than the account's delay
        let app = relaunch()
        XCTAssertTrue(app.staticTexts["lockTitle"].waitForExistence(timeout: 15))
    }
}
