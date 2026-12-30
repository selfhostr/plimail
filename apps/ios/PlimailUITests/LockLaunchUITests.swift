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
    func testSigningOutFromThePinScreenAsksFirst() {
        signInAndQuit()
        XCTAssertTrue(MockServerControl.setSilent(true))
        let app = relaunch()
        XCTAssertTrue(app.staticTexts["lockTitle"].waitForExistence(timeout: 10))
        let signOut = app.buttons["Se déconnecter"].firstMatch
        XCTAssertTrue(signOut.waitForExistence(timeout: 5))
        signOut.tap()
        let question = app.alerts["Se déconnecter de Plimail ?"]
        XCTAssertTrue(question.waitForExistence(timeout: 5))
        question.buttons["Annuler"].tap()
        XCTAssertTrue(app.staticTexts["lockTitle"].exists, "still signed in, still locked")
        XCTAssertTrue(MockServerControl.setSilent(false))
        signOut.tap()
        XCTAssertTrue(question.waitForExistence(timeout: 5))
        question.buttons["Se déconnecter"].tap()
        XCTAssertTrue(app.buttons["scanQRButton"].waitForExistence(timeout: 30), "signed out")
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

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// Back in the app after the delay, the PIN screen covers whatever was open: a sheet with the keyboard up, and the
    /// preview of an attachment. Nothing under it is visible or can be touched (the lock is a window above all the others).
    @MainActor
    private func coversWhatWasOpen(_ open: (XCUIApplication) -> XCUIElement) {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10",
        ]
        app.launch()
        app.buttons["scanQRButton"].tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        let subject = app.staticTexts["Photos de la randonnée"].firstMatch
        XCTAssertTrue(subject.waitForExistence(timeout: 30))
        subject.tap()
        let covered = open(app)
        XCTAssertTrue(covered.exists)
        XCTAssertTrue(covered.isHittable, "it is on screen before the lock")
        XCUIDevice.shared.press(.home)
        sleep(65)  // longer than the account's delay
        app.activate()
        XCTAssertTrue(app.staticTexts["lockTitle"].waitForExistence(timeout: 15), "the PIN screen")
        sleep(1)
        attach(app, "locked")
        XCTAssertFalse(covered.isHittable, "what was open cannot be touched under the lock")
        XCTAssertFalse(app.keyboards.count > 0 && app.keyboards.firstMatch.isHittable && !app.staticTexts["lockTitle"].isHittable,
                       "no keyboard of the screen that was open over the lock")
    }

    @MainActor
    func testTheLockCoversASheetWithTheKeyboard() throws {
        coversWhatWasOpen { app in
            let reply = app.buttons["replyButton"]
            XCTAssertTrue(reply.waitForExistence(timeout: 15))
            XCTAssertTrue(reply.waitForEnabled())
            reply.tap()
            let toSender = app.buttons["replyMenuReply"]
            XCTAssertTrue(toSender.waitForExistence(timeout: 10))
            toSender.tap()
            let body = app.descendants(matching: .any)["bodyField"].firstMatch
            XCTAssertTrue(body.waitForExistence(timeout: 15))
            body.tap()
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10), "the keyboard is up")
            return body
        }
    }

    @MainActor
    func testTheLockCoversTheAttachmentPreview() throws {
        coversWhatWasOpen { app in
            let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Parcours-Moléson")).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 40))
            row.tap()
            let done = app.buttons["previewClose"]
            XCTAssertTrue(done.waitForExistence(timeout: 20), "the preview is open")
            return done
        }
    }
}
