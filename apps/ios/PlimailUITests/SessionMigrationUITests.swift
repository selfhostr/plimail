import XCTest

/// Run by hand against two builds of the app, one after the other, on the same simulator (never in the normal run: it
/// needs `PLIMAIL_MIGRATION` set to `signin` or `resume`). `signin` signs in with the older build; `resume` is run with the
/// newer one installed over it, and also after a simulator restart and after a force-quit in the middle of the launch: the
/// session must be there each time, with no sign-in screen.
final class SessionMigrationUITests: XCTestCase {
    private var mode: String { ProcessInfo.processInfo.environment["PLIMAIL_MIGRATION"] ?? "" }

    @MainActor
    func testSignIn() throws {
        try XCTSkipUnless(mode == "signin")
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += ["-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing]
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 20))
        scan.tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        sleep(3)
    }

    @MainActor
    func testStillSignedIn() throws {
        try XCTSkipUnless(mode == "resume" || mode == "killed")
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR"]
        if mode == "killed" {
            // Forced closed in the middle of the first launch of this build: then launched again.
            app.launch()
            usleep(400_000)
            app.terminate()
        }
        app.launch()
        // Signed in is the mail, or the PIN screen over it: the account locks a minute after it was left (0.1.34 kept that
        // setting, so the lock covers the first launch of the next build, as it should).
        let mail = app.buttons["tab-mail"]
        let lock = app.staticTexts["lockTitle"]
        let deadline = Date().addingTimeInterval(45)
        while Date() < deadline, !mail.exists, !lock.exists { usleep(500_000) }
        XCTAssertTrue(mail.exists || lock.exists, "still signed in, no sign-in screen")
        XCTAssertFalse(app.buttons["scanQRButton"].exists)
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "resumed-\(mode)"
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
