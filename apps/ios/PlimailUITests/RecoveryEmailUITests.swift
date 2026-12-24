import XCTest

/// Réglages › Sécurité › Adresse de secours, against `MockServer/server.mjs` (`/__mock/recovery`): adding, cancelling, sending
/// the link again, changing and removing; and the servers before it.
final class RecoveryEmailUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
    }

    @MainActor
    private func launchInSettings(extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10",
        ] + extra
        app.launch()
        XCTAssertTrue(app.buttons["scanQRButton"].waitForExistence(timeout: 20))
        app.buttons["scanQRButton"].tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        press(app.buttons["profileButton"])
        press(app.buttons["settingsButton"])
        XCTAssertTrue(app.buttons["devicesRow"].waitForExistence(timeout: 20))
        return app
    }

    @MainActor
    private func press(_ element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: 20), "\(element)")
        for _ in 0..<20 where !element.isHittable { usleep(300_000) }
        element.tap()
    }

    @MainActor
    private func openPage(_ app: XCUIApplication) {
        let row = app.buttons["recoveryRow"]
        for _ in 0..<5 where !row.isHittable { app.swipeUp() }
        press(row)
    }

    @MainActor
    private func type(_ text: String, into field: XCUIElement) {
        press(field)
        field.typeText(text)
    }

    @MainActor
    private func shot(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    @MainActor
    private func reads(_ app: XCUIApplication, _ id: String, _ text: String, line: UInt = #line) {
        let element = app.staticTexts[id]
        let said = NSPredicate(format: "label == %@", text)
        XCTAssertEqual(
            XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: said, object: element)], timeout: 15), .completed,
            "\(id): \(element.exists ? element.label : "absent")", line: line)
    }

    @MainActor
    func testAddConfirmChangeAndRemove() throws {
        let app = launchInSettings()
        openPage(app)
        reads(app, "recoveryActive", "Aucune adresse de secours.")
        shot("secours-aucune")

        // Added with a wrong password first: said, and nothing is sent.
        press(app.buttons["recoveryAdd"])
        let submit = app.buttons["recoverySubmit"]
        type("ailleurs@example.org", into: app.textFields["recoveryEmailField"])
        XCTAssertFalse(submit.isEnabled, "the password is asked")
        type("faux", into: app.secureTextFields["recoveryPasswordField"])
        press(submit)
        reads(app, "errorMessage", "Le mot de passe est faux.")
        type("demo-password", into: app.secureTextFields["recoveryPasswordField"])
        shot("secours-ajouter")
        press(submit)
        reads(app, "recoveryPending", "En attente : ouvrez le lien envoyé à ailleurs@example.org.")
        reads(app, "recoveryActive", "Aucune adresse de secours.")
        sleep(3)
        shot("secours-en-attente")
        XCTAssertTrue(app.buttons["recoveryCancel"].isHittable, "nothing over the page: iOS has no password to offer to keep")

        // Cancelled without a password, asked again, the link sent once more.
        press(app.buttons["recoveryCancel"])
        reads(app, "recoverySaid", "Demande annulée.")
        XCTAssertTrue(app.staticTexts["recoveryPending"].waitForNonExistence(timeout: 10))
        press(app.buttons["recoveryAdd"])
        type("ailleurs@example.org", into: app.textFields["recoveryEmailField"])
        type("demo-password", into: app.secureTextFields["recoveryPasswordField"])
        press(submit)
        press(app.buttons["recoveryResend"])
        XCTAssertEqual(app.textFields["recoveryEmailField"].value as? String, "ailleurs@example.org")
        type("demo-password", into: app.secureTextFields["recoveryPasswordField"])
        press(submit)
        XCTAssertTrue(app.staticTexts["recoveryPending"].waitForExistence(timeout: 15))

        // The link is opened elsewhere: the page follows when the app comes back.
        XCTAssertTrue(MockServerControl.openRecoveryLink())
        XCUIDevice.shared.press(.home)
        sleep(1)
        app.activate()
        reads(app, "recoveryActive", "ailleurs@example.org")
        XCTAssertFalse(app.staticTexts["recoverySaid"].exists, "« Lien envoyé » is over")
        shot("secours-active")

        // The same address again is refused here; another one asks for the password.
        press(app.buttons["recoveryChange"])
        type("ailleurs@example.org", into: app.textFields["recoveryEmailField"])
        reads(app, "errorMessage", "C'est déjà votre adresse de secours.")
        app.navigationBars.buttons["Annuler"].firstMatch.tap()

        press(app.buttons["recoveryRemove"])
        shot("secours-retirer")
        type("demo-password", into: app.secureTextFields["recoveryPasswordField"])
        press(submit)
        reads(app, "recoveryActive", "Aucune adresse de secours.")
        reads(app, "recoverySaid", "Adresse de secours retirée.")
        XCTAssertEqual(
            MockServerControl.recoveryCalls(),
            [
                "ailleurs@example.org password", "ailleurs@example.org password", "null -", "ailleurs@example.org password",
                "ailleurs@example.org password", "null password",
            ])
    }

    /// The servers before it: one that never says what waits for its link, one without the route.
    @MainActor
    func testOlderServers() throws {
        XCTAssertTrue(MockServerControl.setRecoveryServer("old"))
        let app = launchInSettings()
        openPage(app)
        press(app.buttons["recoveryAdd"])
        type("ailleurs@example.org", into: app.textFields["recoveryEmailField"])
        type("demo-password", into: app.secureTextFields["recoveryPasswordField"])
        press(app.buttons["recoverySubmit"])
        reads(
            app, "recoverySaid",
            "Lien envoyé à ailleurs@example.org. Ouvrez-le dans les 24 heures pour activer cette adresse. D'ici là, rien ne change.")
        XCTAssertFalse(app.staticTexts["recoveryPending"].exists || app.staticTexts["errorMessage"].exists)
        app.terminate()

        XCTAssertTrue(MockServerControl.setRecoveryServer("absent"))
        let again = launchInSettings()
        for _ in 0..<4 { again.swipeUp() }
        XCTAssertTrue(again.buttons["signOutButton"].waitForExistence(timeout: 10))
        XCTAssertTrue(again.buttons["recoveryRow"].waitForNonExistence(timeout: 10), "no row for what the server does not have")
        XCTAssertFalse(again.staticTexts["errorMessage"].exists)
    }

    @MainActor
    func testLight() throws {
        let app = launchInSettings(extra: ["-appearance", "light"])
        let row = app.buttons["recoveryRow"]
        for _ in 0..<5 where !row.isHittable { app.swipeUp() }
        shot("reglages-securite-clair")
        press(row)
        press(app.buttons["recoveryAdd"])
        XCTAssertTrue(app.textFields["recoveryEmailField"].waitForExistence(timeout: 10))
        shot("secours-ajouter-clair")
    }
}
