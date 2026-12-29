import XCTest

/// Runs the app against `MockServer/server.mjs` (started by the workflow) from the server screen through the
/// mail screens, and keeps a screenshot of each screen in the test results.
final class SignInFlowUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        // The mock's state as at launch: what an earlier test answered or imported is not this one's.
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
    }

    /// A Plimail QR as the browser shows it: a pairing code (flow A) or a sign-in request (flow B) of the mock API.
    private func qr(_ kind: String, _ secret: String) -> String { "\(mockURL)/qr#\(kind)=\(secret)" }

    private var pairingCode: String { "pair" + String(repeating: "A", count: 39) }
    private var loginRequest: String { "login" + String(repeating: "B", count: 38) }

    @MainActor
    private func launch(scanning payload: String, extraArguments: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        // Three messages a page: the fixtures then take several pages, as a real mailbox does. The simulator has no
        // camera: the scanner reads `-qrPayload` instead. A tap can take ten seconds here, longer than a toast.
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-pageSize", "3", "-qrPayload", payload,
            "-toastSeconds", "20",
        ] + extraArguments
        app.launch()
        return app
    }

    /// Réglages is in the profile sheet, behind the avatar of the tab.
    @MainActor
    private func openSettings(_ app: XCUIApplication) {
        tap(app.buttons["profileButton"], in: app)
        tap(app.buttons["settingsButton"], in: app)
    }

    @MainActor
    private func launchAtCredentials(_ shot: String? = nil) -> XCUIApplication {
        let app = launch(scanning: qr("login", loginRequest))

        // The welcome screen has no server field: the credentials button opens the form that asks for it.
        XCTAssertTrue(app.buttons["scanQRButton"].waitForExistence(timeout: 15))
        XCTAssertFalse(app.textFields["serverField"].exists, "no server on the welcome screen")
        if let shot { screenshot(shot) }
        let server = app.textFields["serverField"]
        XCTAssertTrue(tap(app.buttons["credentialsButton"], in: app, until: server))
        type(mockURL, into: server, in: app)
        if shot != nil { screenshot("1b-identifiants") }
        return app
    }

    @MainActor
    func testServerSignInTOTPAndMail() throws {
        let app = launchAtCredentials("1-accueil")

        let username = app.textFields["usernameField"]
        type("alex", into: username, in: app)
        let password = app.secureTextFields["passwordField"]
        type("demo-password", into: password, in: app)
        screenshot("2-identifiant")
        let code = app.textFields["totpField"]
        XCTAssertTrue(tap(app.buttons["signInButton"], in: app, until: code))
        closeSavePasswordOffer(app)
        type("123456", into: code, in: app)
        screenshot("3-double-authentification")
        _ = tap(app.buttons["verifyButton"], in: app, until: app.staticTexts["Dîner samedi ?"])

        // The first sign-in opens on the first account's inbox (`-reset` forgets the view a previous run left).
        XCTAssertTrue(waitPastSavePasswordPrompt(app, until: app.staticTexts["Dîner samedi ?"]))
        XCTAssertEqual(app.staticTexts["listTitle"].label, "Boîte de réception, Personnel")
        XCTAssertFalse(app.buttons["chip-all"].exists, "no account to choose inside one mailbox")
        XCTAssertFalse(app.staticTexts["Ordre du jour de jeudi"].exists, "only the first account's mail")
        // Every mailbox: every account's inbox, newest first, and the accounts to choose from.
        openEveryMailbox(app)
        XCTAssertTrue(app.staticTexts["Ordre du jour de jeudi"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["chip-all"].exists && app.buttons["chip-AL"].exists && app.buttons["chip-CO"].exists)
        XCTAssertTrue(app.staticTexts["Dîner samedi ?"].exists)
        screenshot("4-courrier")

        // One account through its chip.
        // The offer to save the password can close just as the chip is tapped and take the tap with it: once more.
        let work = app.staticTexts.matching(NSPredicate(format: "identifier == 'listTitle' AND label BEGINSWITH 'Boîte de réception, Travail'"))
            .firstMatch
        XCTAssertTrue(tap(app.buttons["chip-CO"], in: app, until: work))
        XCTAssertTrue(app.staticTexts["Dîner samedi ?"].waitForDisappearance())
        XCTAssertTrue(app.staticTexts["Ordre du jour de jeudi"].exists)

        // The mailboxes, the one of the list open, then another and one of its folders.
        let workInbox = app.buttons["mailbox-Travail-INBOX"]
        XCTAssertTrue(tap(app.buttons["mailboxesButton"], in: app, until: workInbox))
        XCTAssertTrue(app.descendants(matching: .any)["accountError-CO"].exists, "the account whose sync failed")
        screenshot("5-boites")
        let inbox = app.buttons["mailbox-Personnel-INBOX"]
        XCTAssertFalse(inbox.exists, "one mailbox open at a time")
        XCTAssertTrue(tap(app.buttons["account-Personnel"], in: app, until: inbox))
        tap(inbox, in: app)
        XCTAssertTrue(app.staticTexts["listTitle"].waitForLabel("Boîte de réception, Personnel"))
        XCTAssertTrue(app.staticTexts["Ordre du jour de jeudi"].waitForDisappearance())
        XCTAssertTrue(app.staticTexts["Photos de la randonnée"].waitForExistence(timeout: 15))
        screenshot("6-boite-de-reception")
        // The sixth message is on the second page: scrolling down reads it.
        let lastOfPageTwo = app.staticTexts["Votre vélo est prêt"]
        for _ in 0..<4 where !lastOfPageTwo.exists { app.swipeUp() }
        XCTAssertTrue(lastOfPageTwo.waitForExistence(timeout: 15), "the next page, read while scrolling")
        app.swipeDown()
        app.swipeDown()

        // Reading: the sender's address under the name, the hidden images, then archive and "Annuler".
        tap(app.staticTexts["Dîner samedi ?"], in: app)
        let email = app.staticTexts["senderEmail"]
        XCTAssertTrue(email.waitForExistence(timeout: 15))
        XCTAssertTrue(email.label.contains("camille@example.net"))
        XCTAssertEqual(app.staticTexts["senderName"].label, "Camille Durand")
        XCTAssertTrue(app.buttons["showImagesButton"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.webViews.firstMatch.waitForHeight(above: 40), "the body is drawn, not collapsed")
        let greeting = NSPredicate(format: "label CONTAINS %@", "Bonjour Alex")
        XCTAssertTrue(
            app.webViews.staticTexts.matching(greeting).firstMatch.waitForExistence(timeout: 15), "the body's text")
        screenshot("8-lecture")
        tap(app.buttons["showImagesButton"], in: app)
        XCTAssertTrue(app.buttons["showImagesButton"].waitForDisappearance())
        tap(app.buttons["archiveButton"], in: app)
        XCTAssertTrue(app.staticTexts["listTitle"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Dîner samedi ?"].waitForDisappearance(timeout: 5))
        let undo = app.buttons["toastUndo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 5))
        undo.tap()  // at once: the toast goes after a few seconds
        XCTAssertTrue(app.staticTexts["Dîner samedi ?"].waitForExistence(timeout: 5))

        // Selecting: a long press starts it, the bar offers the batch actions, "Terminé" ends it.
        app.staticTexts["Dîner samedi ?"].press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["selectionArchive"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["selectionMove"].exists)
        XCTAssertTrue(app.buttons["selectionMore"].exists, "star and junk sit under Plus")
        app.buttons["selectAllButton"].tap()
        XCTAssertTrue(app.buttons["selectAllButton"].label == "Tout désélectionner", "every row is selected")
        app.buttons["selectionDoneButton"].tap()
        XCTAssertTrue(app.buttons["selectionArchive"].waitForDisappearance(timeout: 5))

        // Writing: a reply from the reader, to the sender, in the thread, sent.
        tap(app.staticTexts["Dîner samedi ?"], in: app)
        let reply = app.buttons["replyButton"]
        XCTAssertTrue(reply.waitForExistence(timeout: 15))
        XCTAssertTrue(reply.waitForEnabled())
        tap(reply, in: app)
        // One "Répondre" opens the three answers.
        let replyToSender = app.buttons["replyMenuReply"]
        XCTAssertTrue(replyToSender.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["replyMenuAll"].exists)
        XCTAssertTrue(app.buttons["replyMenuForward"].exists)
        tap(replyToSender, in: app)
        let subject = app.textFields["subjectField"]
        XCTAssertTrue(subject.waitForExistence(timeout: 15))
        XCTAssertEqual(subject.value as? String, "Re: Dîner samedi ?")
        XCTAssertTrue(app.buttons["camille@example.net"].exists, "the sender as a chip")
        let text = app.descendants(matching: .any)["bodyField"]
        tap(text, in: app)
        text.typeText("Avec plaisir, à samedi !")
        screenshot("10-ecrire")
        tap(app.buttons["sendButton"], in: app)
        XCTAssertTrue(app.staticTexts["toastText"].waitForLabel("Message envoyé"))
        XCTAssertTrue(subject.waitForDisappearance())
        tap(app.buttons["backButton"], in: app)

        // The server's search: it finds a draft, which no loaded list holds.
        openEveryMailbox(app)
        XCTAssertTrue(tap(app.buttons["searchButton"], in: app, until: app.textFields["searchField"]))
        let search = app.textFields["searchField"]
        tap(search, in: app)
        search.typeText("vélo\n")  // Return closes the keyboard, which would cover the bar later
        XCTAssertTrue(app.staticTexts["Sortie vélo dimanche"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Résultats"].exists)
        screenshot("15-recherche")
        tap(app.buttons["searchCancelButton"], in: app)

        // A draft opens in the composer, saves itself as it changes, and is kept on closing.
        let drafts = app.buttons["mailbox-Personnel-Drafts"]
        XCTAssertTrue(tap(app.buttons["mailboxesButton"], in: app, until: drafts))
        tap(drafts, in: app)
        XCTAssertTrue(app.staticTexts["listTitle"].waitForLabel("Brouillons, Personnel"))
        let draft = app.staticTexts["Sortie vélo dimanche"]
        XCTAssertTrue(draft.waitForExistence(timeout: 15))
        tap(draft, in: app)
        let draftSubject = app.textFields["subjectField"]
        XCTAssertTrue(draftSubject.waitForExistence(timeout: 15))
        XCTAssertEqual(draftSubject.value as? String, "Sortie vélo dimanche")
        XCTAssertTrue(app.buttons["jonas@example.com"].exists, "its recipient")
        XCTAssertTrue(app.buttons["lea.rossi@example.net"].exists, "its Bcc")
        tap(draftSubject, in: app)
        draftSubject.typeText(" matin")
        XCTAssertTrue(app.staticTexts["draftStatus"].waitForLabel("Brouillon enregistré", timeout: 20))
        screenshot("16-brouillon")
        tap(app.buttons["cancelComposeButton"], in: app)
        let keep = app.buttons["Enregistrer le brouillon"]
        XCTAssertTrue(keep.waitForExistence(timeout: 5))
        tap(keep, in: app)
        XCTAssertTrue(draftSubject.waitForDisappearance())

        // The agenda: today's events, and the answer to an invitation, in the "Planning" (the grid's cards carry
        // the answer only in their sheet). The header's list button opens it.
        tap(app.buttons["tab-agenda"], in: app)
        XCTAssertTrue(
            tap(app.buttons["agendaListButton"], in: app, until: app.descendants(matching: .any)["agendaList"]),
            "the Planning")
        XCTAssertTrue(app.staticTexts["Point hebdo"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Réunion de jeudi (déplacée)"].exists)
        screenshot("11-agenda")

        // Invitations are answered in "À traiter" (the bell, shown while one waits), not in the Planning.
        let bell = app.buttons["agendaInboxButton"]
        XCTAssertTrue(bell.waitForExistence(timeout: 15))
        tap(bell, in: app)
        let accepts = app.buttons.matching(identifier: "acceptInvitationButton")
        XCTAssertTrue(accepts.firstMatch.waitForExistence(timeout: 15))
        let before = accepts.count
        accepts.element(boundBy: 0).tap()
        XCTAssertEqual(
            XCTWaiter().wait(
                for: [expectation(for: NSPredicate(format: "count == %d", before - 1), evaluatedWith: accepts)],
                timeout: 10), .completed, "answering takes the invitation off the list")
        XCTAssertTrue(bell.waitForExistence(timeout: 5), "one invitation still waits: the bell stays")
        // The Planning reloads behind the sheet, which stays while an invitation is left.
        let done = app.buttons["agendaInboxDoneButton"]
        sleep(3)
        XCTAssertTrue(done.exists, "the sheet stays open while something is left to process")
        XCTAssertEqual(accepts.count, 1)
        done.tap()

        // Contacts, behind the icon of Courrier's capsule: the list by letter, then the collected ones only.
        tap(app.buttons["tab-mail"], in: app)
        tap(app.buttons["contactsButton"], in: app)
        XCTAssertTrue(app.staticTexts["Camille Durand"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Claire Dubois"].exists, "a name made of first and last name")
        screenshot("12-contacts")
        tap(app.buttons["contactSearchButton"], in: app)
        tap(app.buttons["filter-collected"], in: app)
        XCTAssertTrue(app.staticTexts["Camille Durand"].waitForDisappearance())
        XCTAssertTrue(app.staticTexts["Jonas Weber"].exists)

        // Editing a contact (the creation form, filled in), then deleting it with "Annuler" in the toast.
        tap(app.buttons["filter-saved"], in: app)
        // Close the search: its keyboard would cover the toast of the deletion below, and "Annuler" with it.
        tap(app.buttons["searchCancelButton"], in: app)
        XCTAssertTrue(app.staticTexts["Camille Durand"].waitForExistence(timeout: 15))
        tap(app.staticTexts["Camille Durand"], in: app)
        XCTAssertTrue(tap(app.buttons["contactMenu"], in: app, until: app.buttons["editContactButton"]))
        tap(app.buttons["editContactButton"], in: app)
        let organization = app.textFields["contactOrganizationField"]
        XCTAssertTrue(organization.waitForExistence(timeout: 15))
        tap(organization, in: app)
        organization.typeText("Atelier Durand")
        tap(app.buttons["saveContactButton"], in: app)
        XCTAssertTrue(app.staticTexts["Atelier Durand"].waitForExistence(timeout: 15), "the detail shows the edit")
        XCTAssertTrue(app.staticTexts["toastText"].waitForLabel("Contact modifié"))
        screenshot("12b-contact-modifie")
        XCTAssertTrue(tap(app.buttons["contactMenu"], in: app, until: app.buttons["deleteContactButton"]))
        tap(app.buttons["deleteContactButton"], in: app)
        let confirm = app.buttons["confirmDeleteContact"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 15))
        tap(confirm, in: app)
        // Quickly, as for the archive above: the toast goes after a few seconds and the server is then told.
        let undoDelete = app.buttons["toastUndo"]
        XCTAssertTrue(undoDelete.waitForExistence(timeout: 15))
        screenshot("12c-apres-suppression")
        XCTAssertTrue(app.staticTexts["Camille Durand"].waitForDisappearance(timeout: 5), "gone from the list at once")
        undoDelete.tap()
        XCTAssertTrue(app.staticTexts["Camille Durand"].waitForExistence(timeout: 30), "\"Annuler\" puts it back")

        // Settings: the user, the accounts, the signed-in devices.
        tap(app.buttons["contactsBack"], in: app)
        tap(app.buttons["tab-mail"], in: app)
        openSettings(app)
        XCTAssertTrue(app.buttons["devicesRow"].waitForExistence(timeout: 15))
        screenshot("13-reglages")
        tap(app.buttons["devicesRow"], in: app)
        XCTAssertTrue(app.staticTexts["Firefox · Linux"].waitForExistence(timeout: 15))
        screenshot("14-appareils")
        tap(app.navigationBars.buttons.element(boundBy: 0), in: app)

        // Approving a browser's sign-in (flow B): who asks, the PIN, then the answer.
        tap(app.buttons["connectComputerRow"], in: app)
        let address = app.staticTexts["approveAddress"]
        XCTAssertTrue(address.waitForExistence(timeout: 15))
        XCTAssertEqual(address.label, "198.51.100.7")
        XCTAssertTrue(app.staticTexts["Lausanne, Suisse"].exists)
        XCTAssertFalse(app.buttons["approveButton"].isEnabled, "the PIN comes first")
        let approvePin = app.secureTextFields["approvePinField"]
        XCTAssertLessThan(
            approvePin.frame.maxY, app.buttons["approveButton"].frame.minY, "the PIN is in sight, not under the buttons")
        tap(approvePin, in: app)
        approvePin.typeText("1234")
        screenshot("17-approuver")
        tap(app.buttons["approveButton"], in: app)
        XCTAssertTrue(app.staticTexts["toastText"].waitForLabel("Ordinateur connecté"))

        // The lock: a minute away (the account's delay), then the PIN.
        XCUIDevice.shared.press(.home)
        sleep(65)
        app.activate()
        XCTAssertTrue(app.staticTexts["lockTitle"].waitForExistence(timeout: 15))
        screenshot("18-verrouillage")
        // The lock is above whatever screen was open (here Réglages), not behind it.
        XCTAssertTrue(app.buttons["key-1"].waitForHittable(timeout: 5), "the lock is on screen, not behind the mail")
        // Four boxes for the account's four-digit PIN: the fourth digit unlocks by itself, without "OK".
        for digit in ["1", "2", "3", "4"] { tap(app.buttons["key-\(digit)"], in: app) }
        sleep(3)
        screenshot("18b-deverrouille")
        XCTAssertTrue(app.staticTexts["lockTitle"].waitForDisappearance())
        XCTAssertTrue(app.buttons["devicesRow"].exists)
    }

    /// Flow A: the phone scans the QR a signed-in browser shows, waits for the confirmation there, and is signed
    /// in with a device token, without a password.
    @MainActor
    func testPairingByQR() throws {
        let app = launch(scanning: qr("pair", pairingCode))
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        tap(scan, in: app)
        XCTAssertTrue(app.staticTexts["pairingTitle"].waitForExistence(timeout: 15))
        screenshot("19-appairage")
        XCTAssertTrue(app.staticTexts["Dîner samedi ?"].waitForExistence(timeout: 30), "signed in once confirmed")
    }

    /// The largest text size most people use with VoiceOver off (Settings > Accessibility > Larger Text): the list
    /// takes several lines a row, and a mail still opens, with its sender and its actions in reach.
    @MainActor
    func testMailOpensAtAccessibilityTextSize() throws {
        let app = launch(
            scanning: qr("pair", pairingCode),
            extraArguments: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL"])
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        tap(scan, in: app)
        let subject = app.staticTexts["Dîner samedi ?"]
        XCTAssertTrue(waitPastSavePasswordPrompt(app, until: subject), "the list, at the large size")
        screenshot("20-grande-taille-liste")
        tap(subject, in: app)
        XCTAssertTrue(app.staticTexts["senderName"].waitForExistence(timeout: 15))
        XCTAssertEqual(app.staticTexts["senderName"].label, "Camille Durand")
        XCTAssertTrue(app.buttons["archiveButton"].waitForExistence(timeout: 15), "the actions are not cut off")
        screenshot("21-grande-taille-lecture")
    }

    /// OpenPGP on the phone: a signed message's verdict, an encrypted one opened with the key's passphrase (the
    /// vectors of PGPCore/testdata, made by OpenPGP.js), then the keys page.
    @MainActor
    func testOpenPGPReading() throws {
        let app = launch(scanning: qr("pair", pairingCode))
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        tap(scan, in: app)
        XCTAssertTrue(waitPastSavePasswordPrompt(app, until: app.staticTexts["Dîner samedi ?"]))
        let work = app.staticTexts.matching(NSPredicate(format: "identifier == 'listTitle' AND label BEGINSWITH 'Boîte de réception, Travail'"))
            .firstMatch
        openEveryMailbox(app)
        XCTAssertTrue(tap(app.buttons["chip-CO"], in: app, until: work))

        // Signed by Alice, whose key the keyring holds and the user verified.
        let signed = app.staticTexts["Rendez-vous signé"]
        for _ in 0..<4 where !signed.exists { app.swipeUp() }
        XCTAssertTrue(signed.waitForExistence(timeout: 15))
        tap(signed, in: app)
        let title = app.staticTexts["pgpTitle"]
        XCTAssertTrue(title.waitForLabel("Signature valide, clé vérifiée", timeout: 30))
        screenshot("22-pgp-signe")
        tap(app.buttons["backButton"], in: app)

        // Encrypted to the user's key and signed: locked until its passphrase is given, then read as text.
        let encrypted = app.staticTexts["Message chiffré"]
        for _ in 0..<4 where !encrypted.exists { app.swipeUp() }
        XCTAssertTrue(encrypted.waitForExistence(timeout: 15))
        tap(encrypted, in: app)
        let unlock = app.buttons["pgpUnlockButton"]
        XCTAssertTrue(unlock.waitForExistence(timeout: 30))
        screenshot("23-pgp-chiffre")
        let passphrase = app.secureTextFields["pgpPassphraseField"]
        XCTAssertTrue(tap(unlock, in: app, until: passphrase))
        tap(passphrase, in: app)
        passphrase.typeText("bob passphrase")
        tap(app.buttons["pgpUnlockSubmit"], in: app)
        let plain = app.staticTexts["pgpPlainText"]
        XCTAssertTrue(plain.waitForExistence(timeout: 30))
        XCTAssertTrue(plain.label.contains("Le rendez-vous est confirmé à 14 h."))
        XCTAssertTrue(title.waitForLabel("Chiffré et signé"))
        XCTAssertTrue(app.staticTexts["readSubject"].waitForLabel("Réunion secrète"), "the protected subject")
        XCTAssertTrue(app.descendants(matching: .any)["pgpAttachments"].exists, "the decrypted file")
        screenshot("24-pgp-dechiffre")
        tap(app.buttons["backButton"], in: app)

        // The keys: the user's own with its fingerprint, the keyring.
        tap(app.buttons["tab-mail"], in: app)
        openSettings(app)
        let keys = app.buttons["pgpRow"]
        XCTAssertTrue(keys.waitForExistence(timeout: 15))
        tap(keys, in: app)
        XCTAssertTrue(app.descendants(matching: .any)["pgpOwnKey"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.descendants(matching: .any)["pgpRingKey-alice@example.test"].exists)
        XCTAssertTrue(app.buttons["pgpImportRow"].exists)
        screenshot("25-cles-pgp")
    }

    @MainActor
    func testWrongPasswordShowsAnError() throws {
        let app = launchAtCredentials()
        let username = app.textFields["usernameField"]
        type("alex", into: username, in: app)
        let password = app.secureTextFields["passwordField"]
        type("wrong", into: password, in: app)
        tap(app.buttons["signInButton"], in: app)

        let error = app.staticTexts["errorMessage"]
        XCTAssertTrue(error.waitForExistence(timeout: 15))
        XCTAssertEqual(error.label, "Identifiant ou mot de passe incorrect.")
        screenshot("7-erreur-connexion")
    }

    /// Signed in once, then started again with no network: the list and the message opened before are there, under
    /// "Hors ligne" and behind the PIN, and an action that changes mail says it needs a connection.
    @MainActor
    func testOfflineShowsTheKeptMail() throws {
        let app = launchAtCredentials()
        let username = app.textFields["usernameField"]
        type("alex", into: username, in: app)
        let password = app.secureTextFields["passwordField"]
        type("demo-password", into: password, in: app)
        let code = app.textFields["totpField"]
        XCTAssertTrue(tap(app.buttons["signInButton"], in: app, until: code))
        closeSavePasswordOffer(app)
        type("123456", into: code, in: app)
        _ = tap(app.buttons["verifyButton"], in: app, until: app.staticTexts["Dîner samedi ?"])
        XCTAssertTrue(waitPastSavePasswordPrompt(app, until: app.staticTexts["Dîner samedi ?"]))
        tap(app.staticTexts["Dîner samedi ?"], in: app)
        // The headers and the body arrive together and are kept together: the sender's address shows that both did.
        // (The web view's text can take longer than that to reach the accessibility tree on a slow runner.)
        XCTAssertTrue(app.staticTexts["senderEmail"].waitForExistence(timeout: 30))
        sleep(2)
        app.terminate()

        addTeardownBlock { _ = MockServerControl.setOnline(true) }
        XCTAssertTrue(MockServerControl.setOnline(false))
        let offline = XCUIApplication()
        offline.launchArguments += ["-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-offline", "YES", "-toastSeconds", "10"]
        offline.launch()
        XCTAssertTrue(offline.descendants(matching: .any)["offlineBanner"].waitForExistence(timeout: 30))
        XCTAssertTrue(offline.staticTexts["Dîner samedi ?"].waitForExistence(timeout: 15), "the kept list")
        XCTAssertEqual(offline.staticTexts["listTitle"].label, "Boîte de réception, Personnel", "the kept accounts")
        // Closed for longer than the account's delay: the kept mail opens behind the PIN, which only the server checks.
        if offline.staticTexts["lockTitle"].waitForExistence(timeout: 5) {
            screenshot("20-hors-ligne-verrou")
            // The fourth digit sends the PIN; refused offline, it stays typed and "OK" sends it again.
            for digit in ["1", "2", "3", "4"] { offline.buttons["key-\(digit)"].tap() }
            tap(offline.buttons["lockSubmit"], in: offline)
            XCTAssertTrue(
                offline.staticTexts["lockMessage"].waitForLabel("Vous êtes hors ligne. Réessayez une fois connecté."),
                "no unlocking without the server")
            XCTAssertTrue(MockServerControl.setOnline(true))
            tap(offline.buttons["lockSubmit"], in: offline)
            XCTAssertTrue(offline.staticTexts["lockTitle"].waitForDisappearance())
        }
        screenshot("20-hors-ligne")
        tap(offline.staticTexts["Dîner samedi ?"], in: offline)
        let greeting = NSPredicate(format: "label CONTAINS %@", "Bonjour Alex")
        XCTAssertTrue(offline.webViews.firstMatch.waitForHeight(above: 40), "the kept body is drawn")
        XCTAssertTrue(
            offline.webViews.staticTexts.matching(greeting).firstMatch.waitForExistence(timeout: 30), "the kept body")
        XCTAssertTrue(offline.staticTexts["senderEmail"].label.contains("camille@example.net"))
        screenshot("21-lecture-hors-ligne")
        tap(offline.buttons["archiveButton"], in: offline)
        let toast = offline.staticTexts["toastText"]
        XCTAssertTrue(toast.waitForExistence(timeout: 5))
        XCTAssertEqual(toast.label, "Hors ligne : cette action demande une connexion.")
        XCTAssertTrue(offline.staticTexts["readSubject"].exists, "the message stays open")
    }

    /// The burger, then « Toutes les boîtes ».
    @MainActor
    private func openEveryMailbox(_ app: XCUIApplication) {
        let all = app.buttons["allMailboxes"]
        XCTAssertTrue(tap(app.buttons["mailboxesButton"], in: app, until: all))
        tap(all, in: app)
        XCTAssertTrue(app.staticTexts["listTitle"].waitForLabel("Toutes les boîtes"))
    }

    /// Taps `element`, first closing the offer to save the password that iOS may show over the screen at any
    /// moment after the sign-in, long after the first screen of mail.
    @MainActor
    private func tap(_ element: XCUIElement, in app: XCUIApplication) {
        let offers = ["Not Now", "Plus tard", "Pas maintenant"].map { app.buttons[$0] }
        // The offer can slide in at any moment: wait until the element can be touched, closing the offer meanwhile.
        for _ in 0..<30 {
            if let offer = offers.first(where: \.exists) {
                offer.tap()
                sleep(1)
            } else if element.exists, element.isHittable {
                break
            } else {
                usleep(500_000)
            }
        }
        element.tap()
    }

    /// Types `text` into a field once it holds the keyboard focus. The tap that gives it can be lost: the offer to
    /// save the password slides in when the password field goes, and takes the focus with it; the field is then
    /// tapped again rather than typed into without the focus, which fails the test.
    @MainActor
    private func type(_ text: String, into field: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<3 {
            tap(field, in: app)
            if field.waitForKeyboardFocus() { break }
        }
        field.typeText(text)
        // The same offer, sliding in while the keys go, swallows the last ones: the rest is typed once it is closed.
        guard field.elementType == .textField else { return }
        for _ in 0..<3 {
            sleep(1)
            guard field.exists else { return }
            let typed = field.value as? String ?? ""
            guard typed != text, text.hasPrefix(typed) else { return }
            tap(field, in: app)
            _ = field.waitForKeyboardFocus()
            field.typeText(String(text.dropFirst(typed.count)))
        }
    }

    /// Taps `element` until `target` shows: once more when the first tap was lost (it can land while the keyboard
    /// still moves), never when the screen already changed.
    @MainActor
    private func tap(_ element: XCUIElement, in app: XCUIApplication, until target: XCUIElement) -> Bool {
        for _ in 0..<2 {
            tap(element, in: app)
            if target.waitForExistence(timeout: 15) { return true }
            guard element.exists, element.isHittable else { return target.exists }
        }
        return target.exists
    }

    /// Closes the offer to save the password, which slides in a few seconds after the password field went: over the
    /// code field, between the check that it can be touched and the tap. Some systems never show it.
    @MainActor
    private func closeSavePasswordOffer(_ app: XCUIApplication) {
        let labels = ["Not Now", "Plus tard", "Pas maintenant"]
        let offer = app.buttons.matching(NSPredicate(format: "label IN %@", labels)).firstMatch
        guard offer.waitForExistence(timeout: 10) else { return }
        offer.tap()
        _ = offer.waitForDisappearance()
    }

    /// Waits for `element` while closing the offer to save the password that iOS may show after a sign-in,
    /// at any moment: the element must be there with no offer on screen for three checks in a row.
    @MainActor
    private func waitPastSavePasswordPrompt(_ app: XCUIApplication, until element: XCUIElement) -> Bool {
        let offers = ["Not Now", "Plus tard", "Pas maintenant"].map { app.buttons[$0] }
        var calm = 0
        for _ in 0..<40 {
            if let offer = offers.first(where: \.exists) {
                offer.tap()
                calm = 0
            } else if element.exists {
                calm += 1
                if calm == 3 { return true }
            }
            sleep(1)
        }
        screenshot("echec-attente")
        return false
    }

    @MainActor
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}

extension XCUIElement {
    /// Whether the keyboard types into this element now (`hasKeyboardFocus`, which XCUIElement answers by key).
    func waitForKeyboardFocus(timeout: TimeInterval = 5) -> Bool {
        let predicate = NSPredicate(format: "hasKeyboardFocus == true")
        return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: self)], timeout: timeout)
            == .completed
    }

    func waitForDisappearance(timeout: TimeInterval = 15) -> Bool {
        let predicate = NSPredicate(format: "exists == false")
        return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: self)], timeout: timeout)
            == .completed
    }

    /// Polls the frame: a web view that never measured its page stays 1 pt tall.
    func waitForHeight(above minimum: CGFloat, timeout: TimeInterval = 15) -> Bool {
        let end = Date.now.addingTimeInterval(timeout)
        while Date.now < end {
            if exists, frame.height > minimum { return true }
            usleep(250_000)
        }
        return false
    }

    func waitForHittable(timeout: TimeInterval = 15) -> Bool {
        let predicate = NSPredicate(format: "isHittable == true")
        return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: self)], timeout: timeout)
            == .completed
    }

    func waitForEnabled(timeout: TimeInterval = 15) -> Bool {
        let predicate = NSPredicate(format: "isEnabled == true")
        return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: self)], timeout: timeout)
            == .completed
    }

    func waitForLabel(_ label: String, timeout: TimeInterval = 15) -> Bool {
        let predicate = NSPredicate(format: "label == %@", label)
        return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: self)], timeout: timeout)
            == .completed
    }
}
