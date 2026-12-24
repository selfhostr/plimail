import XCTest

/// The lock at a cold start (specs/mobile-offline.md, "The lock without a network"): with a kept session the PIN screen,
/// and so Face ID, comes at once, whatever the server does: it answers nothing, or answers late.
final class LockLaunchUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
        addTeardownBlock {
            _ = MockServerControl.setSilent(false)
            _ = MockServerControl.setSlow(ms: 0)
        }
    }

    /// Signs in as Jonas, whose account has a PIN and locks after a minute, and quits once the session is kept.
    @MainActor
    private func signInAndQuit() {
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
        XCTAssertTrue(app.staticTexts["Photos de la randonnée"].firstMatch.waitForExistence(timeout: 30))
        sleep(3)
        app.terminate()
    }

    @MainActor
    private func relaunch() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-toastSeconds", "10"]
        app.launch()
        return app
    }

    @MainActor
    func testTheLockComesAtOnceWhenTheServerAnswersNothing() throws {
        signInAndQuit()
        XCTAssertTrue(MockServerControl.setSilent(true))
        let app = relaunch()
        let start = Date()
        XCTAssertTrue(app.staticTexts["lockTitle"].waitForExistence(timeout: 10), "the PIN screen, not a wait for the server")
        let elapsed = Date().timeIntervalSince(start)
        print("lock screen with a silent server after \(String(format: "%.2f", elapsed)) s")
        XCTAssertLessThan(elapsed, 4)
    }

    @MainActor
    func testTheLockComesAtOnceWhenTheServerIsSlow() throws {
        signInAndQuit()
        XCTAssertTrue(MockServerControl.setSlow(ms: 12_000))
        let app = relaunch()
        let start = Date()
        XCTAssertTrue(app.staticTexts["lockTitle"].waitForExistence(timeout: 10))
        let elapsed = Date().timeIntervalSince(start)
        print("lock screen with a slow server after \(String(format: "%.2f", elapsed)) s")
        XCTAssertLessThan(elapsed, 4)
        // The server answers meanwhile and the app stays locked: its answer is not an unlock.
        sleep(14)
        XCTAssertTrue(app.staticTexts["lockTitle"].exists)
    }

    /// The way round the lock that was open: covered, back to the home screen (which wrote a fresh departure), closed
    /// from the switcher, opened again within the delay. The mock account locks after a minute.
    @MainActor
    func testALockedAppLeftAndClosedStaysLocked() throws {
        signInAndQuit()
        sleep(65)  // longer than the delay: the next launch is covered
        let app = relaunch()
        XCTAssertTrue(app.staticTexts["lockTitle"].waitForExistence(timeout: 15), "covered after the delay")
        XCUIDevice.shared.press(.home)
        sleep(2)
        app.terminate()
        let again = relaunch()  // a few seconds later, well inside the delay
        XCTAssertTrue(again.staticTexts["lockTitle"].waitForExistence(timeout: 15), "still covered: it was never unlocked")
        // Closed again without leaving through the home screen, and back at once.
        again.terminate()
        let third = relaunch()
        XCTAssertTrue(third.staticTexts["lockTitle"].waitForExistence(timeout: 15), "closed from the lock screen: covered")
    }
}
