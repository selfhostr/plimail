import XCTest

/// What the reader says of a mail that is not all it looks like: a sender the server could not confirm, text beside the signed
/// one, a draft saved encrypted by the web; and a draft's files, which must not get lost on the way.
final class MailWarningsUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
    }

    private static let warning = "Le serveur n'a pas pu confirmer que ce mail vient bien de cette adresse."

    @MainActor
    private func launchSignedIn(language: String = "fr", extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(\(language))", "-AppleLocale", "\(language)_CH", "-qrPayload", pairing, "-toastSeconds", "10",
        ] + extra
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
        // The folders show once their mailbox is open ("mailbox-<account>-<path>").
        if !box.waitForExistence(timeout: 3) { app.buttons["account-" + id.components(separatedBy: "-")[1]].tap() }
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

    /// The app is translated: on a phone in German, it says this in German.
    @MainActor
    func testTheWarningSpeaksTheAppsLanguage() throws {
        XCTAssertTrue(MockServerControl.warnOfTheSender())
        let app = launchSignedIn(language: "de")
        open("Dîner samedi ?", in: app)
        XCTAssertTrue(app.staticTexts["senderWarning"].waitForExistence(timeout: 20))
        XCTAssertEqual(app.staticTexts["senderWarning"].label,
                       "Der Server konnte nicht bestätigen, dass diese E-Mail wirklich von dieser Adresse kommt.")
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

    @MainActor
    private func openTheDraft(_ app: XCUIApplication) {
        openMailbox("mailbox-Personnel-Drafts", in: app)
        XCTAssertTrue(app.staticTexts["Sortie vélo dimanche"].waitForExistence(timeout: 20))
        app.staticTexts["Sortie vélo dimanche"].firstMatch.tap()
        XCTAssertTrue(app.textFields["subjectField"].waitForExistence(timeout: 20))
    }

    private func parts(_ body: [String: Any]?) -> [String] {
        (body?["forwardedAttachments"] as? [[String: Any]] ?? []).compactMap { $0["part"] as? String }
    }

    /// A draft opened again shows its files, keeps them when it is saved again, and sends them.
    @MainActor
    func testADraftOpenedAgainKeepsItsFiles() throws {
        XCTAssertTrue(MockServerControl.giveTheDraftFiles())
        let app = launchSignedIn()
        openTheDraft(app)
        XCTAssertTrue(app.staticTexts["parcours.pdf"].waitForExistence(timeout: 10), "its files are shown")
        shot("brouillon-pieces-jointes")
        app.textFields["subjectField"].tap()
        app.textFields["subjectField"].typeText(" matin")
        app.buttons["cancelComposeButton"].tap()
        XCTAssertTrue(app.buttons["Enregistrer le brouillon"].waitForExistence(timeout: 10))
        app.buttons["Enregistrer le brouillon"].tap()
        XCTAssertTrue(app.textFields["subjectField"].waitForDisappearance(timeout: 15))
        XCTAssertEqual(parts(MockServerControl.composed("drafts").last), ["2", "3"])

        app.staticTexts["Sortie vélo dimanche"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Retirer carte.png"].waitForExistence(timeout: 20))
        app.buttons["Retirer carte.png"].tap()
        app.buttons["sendButton"].tap()
        XCTAssertTrue(app.staticTexts["toastText"].waitForLabel("Message envoyé"))
        XCTAssertEqual(parts(MockServerControl.composed("sent").last), ["2"], "but the one removed")
    }

    /// A draft of the web with a picture in its text: it is said, and it does not save itself without the picture.
    @MainActor
    func testADraftWithPicturesIsNotReplacedOnItsOwn() throws {
        XCTAssertTrue(MockServerControl.giveTheDraftPictures())
        let app = launchSignedIn()
        openTheDraft(app)
        XCTAssertTrue(app.staticTexts["errorMessage"].label.hasPrefix("Ce brouillon a des images dans son texte"))
        shot("brouillon-images")
        app.textFields["subjectField"].tap()
        app.textFields["subjectField"].typeText(" matin")
        sleep(6)
        XCTAssertTrue(MockServerControl.composed("drafts").isEmpty, "not saved on its own")
        app.buttons["cancelComposeButton"].tap()
        XCTAssertTrue(app.buttons["Enregistrer le brouillon"].waitForExistence(timeout: 10), "only when asked")
    }

    /// A file that could not be attached: « Envoyer » asks, and sends only when told to.
    @MainActor
    func testSendStopsForAMissedFile() throws {
        let app = launchSignedIn(extra: ["-uiTestMissedFile", "devis.pdf"])
        openTheDraft(app)
        app.buttons["sendButton"].tap()
        let anyway = app.buttons["sendWithoutMissed"]
        XCTAssertTrue(anyway.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["« devis.pdf » n'a pas pu être joint. Envoyer le message sans ce fichier ?"].exists)
        shot("fichier-manquant")
        app.buttons["Continuer l'écriture"].tap()
        XCTAssertTrue(anyway.waitForDisappearance(timeout: 10))
        XCTAssertTrue(MockServerControl.composed("sent").isEmpty, "nothing left")
        app.buttons["sendButton"].tap()
        XCTAssertTrue(anyway.waitForExistence(timeout: 10))
        anyway.tap()
        XCTAssertTrue(app.staticTexts["toastText"].waitForLabel("Message envoyé"))
        XCTAssertEqual(MockServerControl.composed("sent").count, 1)
    }
}
