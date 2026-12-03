import XCTest

/// Runs the app against `MockServer/server.mjs` (started by the workflow) from the server screen to a
/// message list, and keeps a screenshot of each screen in the test results.
final class SignInFlowUITests: XCTestCase {
    private var mockURL: String {
        ProcessInfo.processInfo.environment["PLIMAIL_MOCK_URL"] ?? "http://localhost:8787"
    }

    override func setUp() {
        continueAfterFailure = false
    }

    @MainActor
    func testServerSignInTOTPMailboxesAndMessages() throws {
        let app = XCUIApplication()
        app.launchArguments += ["-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR"]
        app.launch()

        let server = app.textFields["serverField"]
        XCTAssertTrue(server.waitForExistence(timeout: 15))
        screenshot("1-serveur")
        server.tap()
        server.typeText(mockURL)
        app.buttons["continueButton"].tap()

        let username = app.textFields["usernameField"]
        XCTAssertTrue(username.waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["scanQRButton"].isEnabled, "pairing waits for the device-token routes")
        username.tap()
        username.typeText("alex")
        let password = app.secureTextFields["passwordField"]
        password.tap()
        password.typeText("demo-password")
        screenshot("2-connexion")
        app.buttons["signInButton"].tap()

        let code = app.textFields["totpField"]
        XCTAssertTrue(code.waitForExistence(timeout: 15))
        code.tap()
        code.typeText("123456")
        screenshot("3-double-authentification")
        app.buttons["verifyButton"].tap()

        let inbox = app.buttons["mailbox-Personnel-INBOX"]
        XCTAssertTrue(inbox.waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["mailbox-Travail-INBOX"].exists)
        screenshot("4-boites")
        inbox.tap()

        XCTAssertTrue(app.staticTexts["Dîner samedi ?"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Photos de la randonnée"].exists)
        screenshot("5-messages")
    }

    @MainActor
    func testWrongPasswordShowsAnError() throws {
        let app = XCUIApplication()
        app.launchArguments += ["-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR"]
        app.launch()

        let server = app.textFields["serverField"]
        XCTAssertTrue(server.waitForExistence(timeout: 15))
        server.tap()
        server.typeText(mockURL)
        app.buttons["continueButton"].tap()

        let username = app.textFields["usernameField"]
        XCTAssertTrue(username.waitForExistence(timeout: 15))
        username.tap()
        username.typeText("alex")
        let password = app.secureTextFields["passwordField"]
        password.tap()
        password.typeText("wrong")
        app.buttons["signInButton"].tap()

        XCTAssertTrue(app.staticTexts["errorMessage"].waitForExistence(timeout: 15))
        XCTAssertEqual(app.staticTexts["errorMessage"].label, "Identifiant ou mot de passe incorrect.")
        screenshot("6-erreur-connexion")
    }

    @MainActor
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
