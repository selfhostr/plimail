import XCTest

/// Adding a mail account address first, and signing one in again, against `MockServer/server.mjs`, whose answers to an address
/// and to a code are set by `MockServerControl.setSignIn`.
final class AccountSignInUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
    }

    @MainActor
    private func launchInSettings(extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += ["-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing] + extra
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        reveal(scan, in: app)
        scan.tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        addUIInterruptionMonitor(withDescription: "system offers") { alert in
            for title in ["Autoriser", "Allow", "Plus tard", "Not Now", "Pas maintenant"] where alert.buttons[title].exists {
                alert.buttons[title].tap()
                return true
            }
            return false
        }
        tap(app.buttons["profileButton"].firstMatch, in: app)
        tap(app.buttons["settingsButton"], in: app)
        XCTAssertTrue(app.buttons["addAccountRow"].waitForExistence(timeout: 20))
        return app
    }

    @MainActor
    private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !(element.exists && element.isHittable) { app.swipeUp() }
    }

    @MainActor
    private func tap(_ element: XCUIElement, in app: XCUIApplication) {
        XCTAssertTrue(element.waitForExistence(timeout: 20), "\(element)")
        for _ in 0..<10 where !element.isHittable { usleep(300_000) }
        reveal(element, in: app)
        element.tap()
    }

    /// Settings, « Ajouter un compte », the address, « Continuer ».
    @MainActor
    private func add(_ address: String, in app: XCUIApplication) {
        tap(app.buttons["addAccountRow"], in: app)
        let field = app.textFields["newAccountEmail"]
        tap(field, in: app)
        field.typeText(address)
        tap(app.buttons["continueAccount"], in: app)
    }

    @MainActor
    private func code(_ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: "microsoftCode").firstMatch
    }

    @MainActor
    private func text(_ identifier: String, _ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func waitForCalls(_ what: String, timeout: TimeInterval = 20, _ done: ([String]) -> Bool) {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if done(MockServerControl.signInCalls()) { return }
            usleep(500_000)
        }
        XCTFail("\(what): \(MockServerControl.signInCalls())")
    }

    @MainActor
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// Hotmail: the code, whole, read character by character; it is copied; then the account is there without a touch.
    @MainActor
    func testAPersonalMicrosoftAccountIsAddedWithACode() throws {
        let app = launchInSettings()
        add("alex@hotmail.com", in: app)
        XCTAssertTrue(code(app).waitForExistence(timeout: 15))
        XCTAssertEqual(code(app).value as? String, "A, B, C, D, tiret, 1, 2, 3, 1")
        XCTAssertEqual(app.secureTextFields.count, 0, "never a password for Microsoft")
        tap(app.buttons["copyCode"], in: app)
        XCTAssertEqual(app.buttons["copyCode"].label, "Copié")
        screenshot("microsoft-code")
        waitForCalls("checked at the interval") { $0.filter { $0 == "check" }.count >= 2 }
        XCTAssertTrue(MockServerControl.setSignIn("outcome=done"))
        XCTAssertTrue(app.buttons["addAccountRow"].waitForExistence(timeout: 20), "back in the settings by itself")
        XCTAssertTrue(app.staticTexts["alex@outlook.com"].waitForExistence(timeout: 10) || app.buttons.matching(NSPredicate(format: "label CONTAINS 'alex@outlook.com'")).firstMatch.exists)
        XCTAssertFalse(MockServerControl.signInCalls().contains("cancel"))
    }

    /// Microsoft's page opens in the browser; nothing is asked meanwhile, and the return finds the account signed in.
    @MainActor
    func testTheReturnFromTheBrowserEndsTheSignIn() throws {
        let app = launchInSettings()
        add("alex@outlook.com", in: app)
        XCTAssertTrue(code(app).waitForExistence(timeout: 15))
        tap(app.buttons["openMicrosoft"], in: app)
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 20))
        sleep(2)
        let before = MockServerControl.signInCalls().count
        sleep(5)
        XCTAssertEqual(MockServerControl.signInCalls().count, before, "nothing is asked behind the browser")
        XCTAssertTrue(MockServerControl.setSignIn("outcome=done"))
        app.activate()
        XCTAssertTrue(app.buttons["addAccountRow"].waitForExistence(timeout: 20))
    }

    @MainActor
    func testLeavingTheScreenCancels() throws {
        let app = launchInSettings()
        add("alex@live.com", in: app)
        XCTAssertTrue(code(app).waitForExistence(timeout: 15))
        app.navigationBars.buttons.firstMatch.tap()
        waitForCalls("cancelled") { $0.last == "cancel" }
    }

    /// A refusal, then an expired code, then IMAP off: a sentence and a button each.
    @MainActor
    func testEveryRefusalHasASentenceAndAButton() throws {
        XCTAssertTrue(MockServerControl.setSignIn("outcome=denied"))
        let app = launchInSettings()
        add("alex@outlook.com", in: app)
        XCTAssertTrue(text("signInFailure", app).waitForExistence(timeout: 20))
        XCTAssertEqual(text("signInFailure", app).label, "L'accès a été refusé chez Microsoft.")
        XCTAssertTrue(MockServerControl.setSignIn("outcome=pending&life=5"))
        tap(app.buttons["signInAgain"], in: app)
        XCTAssertTrue(code(app).waitForExistence(timeout: 15))
        XCTAssertEqual(code(app).value as? String, "A, B, C, D, tiret, 1, 2, 3, 2", "a new code")
        XCTAssertTrue(text("signInFailure", app).waitForExistence(timeout: 20))
        XCTAssertEqual(app.buttons["signInAgain"].label, "Nouveau code")
        XCTAssertTrue(MockServerControl.setSignIn("outcome=done&life=900&imap=off"))
        tap(app.buttons["signInAgain"], in: app)
        XCTAssertTrue(text("imapOff", app).waitForExistence(timeout: 20))
        screenshot("microsoft-imap")
        XCTAssertTrue(MockServerControl.setSignIn("imap=on"))
        tap(app.buttons["imapRetry"], in: app)
        XCTAssertTrue(app.buttons["addAccountRow"].waitForExistence(timeout: 20))
        XCTAssertEqual(MockServerControl.signInCalls().filter { $0 == "start" }.count, 3, "no new code for IMAP")
    }

    @MainActor
    func testALostServerKeepsTheCode() throws {
        let app = launchInSettings()
        add("alex@outlook.com", in: app)
        XCTAssertTrue(code(app).waitForExistence(timeout: 15))
        XCTAssertTrue(MockServerControl.setSignIn("outcome=offline"))
        XCTAssertTrue(text("signInOffline", app).waitForExistence(timeout: 15))
        XCTAssertTrue(code(app).exists)
        XCTAssertTrue(MockServerControl.setSignIn("outcome=done"))
        // The app tries again by itself (the screen says so), so the button can be gone before it is tapped: the sign-in
        // simply has to end.
        XCTAssertTrue(app.buttons["addAccountRow"].waitForExistence(timeout: 75), "the sign-in ends by itself")
    }

    /// Gmail: the two steps, then the app password alone, sent without the spaces Google shows.
    @MainActor
    func testGmailAsksForAnAppPassword() throws {
        let app = launchInSettings()
        add("alex@gmail.com", in: app)
        XCTAssertTrue(text("gmailStep1", app).waitForExistence(timeout: 15))
        XCTAssertTrue(text("gmailStep2", app).exists)
        XCTAssertEqual(app.secureTextFields.count, 1, "one password and no server to type")
        screenshot("gmail")
        tap(app.secureTextFields["appPassword"], in: app)
        app.secureTextFields["appPassword"].typeText("abcd efgh ijkl mnop\n")
        tap(app.buttons["saveAccount"], in: app)
        waitForCalls("added") { $0.contains("add alex@gmail.com imap.gmail.com 16") }
    }

    /// Microsoft 365, and Google with its own app: a sentence, no field, and the address can be changed.
    @MainActor
    func testWhatThePhoneCannotSignInSaysWho() throws {
        XCTAssertTrue(MockServerControl.setSignIn("google=on"))
        let app = launchInSettings()
        add("alex@bureau.example", in: app)
        XCTAssertTrue(text("signInSentence", app).waitForExistence(timeout: 15))
        XCTAssertTrue(text("signInSentence", app).label.contains("administrateur"))
        XCTAssertEqual(app.secureTextFields.count, 0)
        tap(app.buttons["changeAddress"], in: app)
        let field = app.textFields["newAccountEmail"]
        tap(field, in: app)
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 40) + "alex@gmail.com")
        tap(app.buttons["continueAccount"], in: app)
        XCTAssertTrue(text("signInSentence", app).waitForExistence(timeout: 15))
        XCTAssertTrue(text("signInSentence", app).label.contains("ordinateur"))
    }

    /// Any other provider has the usual form; so has every address on a server older than `signIn`.
    @MainActor
    func testTheUsualFormOnAnOlderServer() throws {
        XCTAssertTrue(MockServerControl.setSignIn("server=old"))
        let app = launchInSettings()
        add("alex@example.org", in: app)
        XCTAssertTrue(app.secureTextFields["accountPassword"].waitForExistence(timeout: 15))
    }

    /// An account whose sign-in ended: « Se reconnecter » asks a code for that account; another address is refused by name.
    @MainActor
    func testAnAccountIsSignedInAgain() throws {
        XCTAssertTrue(MockServerControl.setSignIn("microsoft=broken&outcome=wrong_account"))
        let app = launchInSettings()
        tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'contact@outlook.com'")).firstMatch, in: app)
        tap(app.buttons["reconnectAccount"], in: app)
        XCTAssertTrue(text("signInFailure", app).waitForExistence(timeout: 20))
        XCTAssertTrue(text("signInFailure", app).label.contains("autre@outlook.com"))
        XCTAssertTrue(MockServerControl.signInCalls().contains { $0.hasPrefix("start ") }, "the account is named")
        XCTAssertTrue(MockServerControl.setSignIn("outcome=done"))
        tap(app.buttons["signInAgain"], in: app)
        XCTAssertTrue(app.buttons["reconnectAccount"].waitForExistence(timeout: 20), "back to the account")
    }

    /// The largest text of iOS (run it on an iPhone SE too): the code is inside the screen, and so are its buttons once scrolled.
    @MainActor
    func testTheCodeIsWholeWithTheLargestText() throws {
        let app = launchInSettings(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        add("alex@outlook.com", in: app)
        XCTAssertTrue(code(app).waitForExistence(timeout: 15))
        let screen = app.windows.firstMatch.frame
        XCTAssertGreaterThanOrEqual(code(app).frame.minX, screen.minX)
        XCTAssertLessThanOrEqual(code(app).frame.maxX, screen.maxX)
        XCTAssertEqual(code(app).value as? String, "A, B, C, D, tiret, 1, 2, 3, 1")
        screenshot("microsoft-code-large")
        reveal(app.buttons["openMicrosoft"], in: app)
        XCTAssertTrue(app.buttons["openMicrosoft"].isHittable)
    }
}
