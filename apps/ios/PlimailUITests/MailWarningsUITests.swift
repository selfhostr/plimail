import XCTest

/// What the reader says of a mail that is not all it looks like: a sender the server could not confirm, text beside the signed
/// one, a draft saved encrypted by the web.
final class MailWarningsUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
    }

    private static let warning = "Le serveur n'a pas pu confirmer que ce mail vient bien de cette adresse."

    @MainActor
    private func launchSignedIn(language: String = "fr") -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(\(language))", "-AppleLocale", "\(language)_CH", "-qrPayload", pairing, "-toastSeconds", "10",
        ]
        app.launch()
        XCTAssertTrue(app.buttons["scanQRButton"].waitForExistence(timeout: 20))
        app.buttons["scanQRButton"].tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        return app
    }

    @MainActor
    private func open(_ subject: String, in app: XCUIApplication) {
        let row = app.staticTexts[subject].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), subject)
        row.tap()
        XCTAssertTrue(app.staticTexts["senderEmail"].waitForExistence(timeout: 30))
    }

    @MainActor
    private func openMailbox(_ id: String, in app: XCUIApplication) {
        app.buttons["mailboxesButton"].tap()
        let box = app.buttons[id]
        XCTAssertTrue(box.waitForExistence(timeout: 20), id)
        box.tap()
    }

    @MainActor
    private func shot(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    @MainActor
    func testASenderTheServerCouldNotConfirm() throws {
        XCTAssertTrue(MockServerControl.warnOfTheSender())
        let app = launchSignedIn()
        open("Dîner samedi ?", in: app)
        let line = app.staticTexts["senderWarning"]
        XCTAssertTrue(line.waitForExistence(timeout: 20))
        XCTAssertEqual(line.label, Self.warning)
        shot("expediteur-non-confirme")
        app.buttons["backButton"].tap()
        open("Photos de la randonnée", in: app)
        sleep(2)
        XCTAssertFalse(app.staticTexts["senderWarning"].exists, "nothing is said of a mail without the warning")
    }

    /// The app declares French only: on a phone in another language it says this in French, as everything else.
    @MainActor
    func testTheWarningSpeaksTheAppsLanguage() throws {
        XCTAssertTrue(MockServerControl.warnOfTheSender())
        let app = launchSignedIn(language: "de")
        open("Dîner samedi ?", in: app)
        XCTAssertTrue(app.staticTexts["senderWarning"].waitForExistence(timeout: 20))
        XCTAssertEqual(app.staticTexts["senderWarning"].label, Self.warning)
    }

    /// A third part after the signature: the mail is not called signed, and the banner says why.
    @MainActor
    func testTextBesideTheSignedOneIsNotCalledSigned() throws {
        XCTAssertTrue(MockServerControl.forgeTheSignedMail())
        let app = launchSignedIn()
        openMailbox("mailbox-Travail-INBOX", in: app)
        open("Rendez-vous signé", in: app)
        let title = app.staticTexts["pgpTitle"]
        XCTAssertTrue(title.waitForExistence(timeout: 20))
        let partial = NSPredicate(format: "label == %@", "Signature partielle")
        XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: partial, object: title)], timeout: 20), .completed, title.label)
        XCTAssertEqual(
            app.staticTexts["pgpDetail"].label,
            "Une partie seulement du message est signée : le reste a pu être ajouté par quelqu'un d'autre.")
        shot("signature-partielle")
    }

    @MainActor
    func testAnEncryptedDraftOpensNoComposer() throws {
        XCTAssertTrue(MockServerControl.encryptTheDraft())
        let app = launchSignedIn()
        openMailbox("mailbox-Personnel-Drafts", in: app)
        XCTAssertTrue(app.staticTexts["Brouillon chiffré"].waitForExistence(timeout: 20), "the list says it in words")
        app.staticTexts["Sortie vélo dimanche"].firstMatch.tap()
        let toast = app.staticTexts["toastText"]
        XCTAssertTrue(toast.waitForExistence(timeout: 15))
        XCTAssertEqual(toast.label, "Ce brouillon est chiffré. Ouvrez-le dans Plimail sur le web, avec votre clé.")
        shot("brouillon-chiffre")
        XCTAssertFalse(app.textFields["subjectField"].exists, "no composer")
    }
}
