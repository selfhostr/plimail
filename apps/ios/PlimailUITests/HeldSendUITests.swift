import XCTest

/// What happens to a mail after « Annuler » is gone (`mailSend.sendStatus`): a mail server that takes its time is said, and a
/// message that did not leave comes back in the composer.
final class HeldSendUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
    }

    @MainActor
    private func sendAReply(answered: Bool = true, send: Bool = true) -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "6",
        ]
        app.launch()
        XCTAssertTrue(app.buttons["scanQRButton"].waitForExistence(timeout: 20))
        app.buttons["scanQRButton"].tap()
        let row = app.staticTexts["Dîner samedi ?"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 45))
        row.tap()
        let reply = app.buttons["replyButton"]
        XCTAssertTrue(reply.waitForExistence(timeout: 15) && reply.waitForEnabled())
        reply.tap()
        XCTAssertTrue(app.buttons["replyMenuReply"].waitForExistence(timeout: 10))
        app.buttons["replyMenuReply"].tap()
        let body = app.descendants(matching: .any)["bodyField"].firstMatch
        XCTAssertTrue(body.waitForExistence(timeout: 15))
        body.tap()
        body.typeText("Avec plaisir")
        guard send else { return app }
        app.buttons["sendButton"].tap()
        if answered { XCTAssertTrue(app.staticTexts["toastText"].waitForLabel("Message envoyé")) }
        return app
    }

    @MainActor
    func testAMessageThatDidNotLeaveComesBack() throws {
        XCTAssertTrue(MockServerControl.setHeldSend("failed"))
        let app = sendAReply()
        XCTAssertTrue(app.textFields["subjectField"].waitForExistence(timeout: 40), "back in the composer")
        XCTAssertTrue(app.staticTexts["errorMessage"].waitForLabel("L'envoi a échoué. L'envoi est désactivé sur ce serveur."), "and it says why")
        XCTAssertEqual(app.textFields["subjectField"].value as? String, "Re: Dîner samedi ?")
        XCTAssertTrue((app.descendants(matching: .any)["bodyField"].firstMatch.value as? String ?? "").contains("Avec plaisir"))
    }

    /// The mail server took it and never answered: it may have left, so it does not come back by itself. Opened again, it is
    /// whole, and does not go a second time without a question.
    @MainActor
    func testAMessageThatMayHaveLeftDoesNotComeBack() throws {
        XCTAssertTrue(MockServerControl.setHeldSend("uncertain"))
        let app = sendAReply()
        XCTAssertTrue(app.staticTexts["toastText"].waitForLabel("Le message est peut-être parti : vérifiez Envoyés.", timeout: 40))
        sleep(3)
        XCTAssertFalse(app.textFields["subjectField"].exists, "no composer")
        app.buttons["doubtBarClose"].tap()
        XCTAssertTrue(app.buttons["Garder"].waitForExistence(timeout: 10), "the cross asks")
        app.buttons["Garder"].tap()
        XCTAssertTrue(app.buttons["doubtBarReopen"].waitForExistence(timeout: 10))
        app.buttons["doubtBarReopen"].tap()
        XCTAssertTrue(app.textFields["subjectField"].waitForExistence(timeout: 20))
        XCTAssertTrue((app.descendants(matching: .any)["bodyField"].firstMatch.value as? String ?? "").contains("Avec plaisir"))
        app.buttons["sendButton"].tap()
        XCTAssertTrue(app.buttons["sendAgain"].waitForExistence(timeout: 10), "it asks")
        XCTAssertEqual(MockServerControl.composed("sent").count, 1)
    }

    @MainActor
    func testASlowMailServerIsSaid() throws {
        XCTAssertTrue(MockServerControl.setHeldSend("sending", awaiting: true))
        let app = sendAReply()
        let toast = app.staticTexts["toastText"]
        XCTAssertTrue(toast.waitForLabel("Le serveur de mail vérifie le message.", timeout: 60))
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "envoi-serveur-lent"
        shot.lifetime = .keepAlways
        add(shot)
        XCTAssertTrue(MockServerControl.setHeldSend("sent"))
        XCTAssertTrue(toast.waitForLabel("Message envoyé", timeout: 20))
        XCTAssertFalse(app.textFields["subjectField"].exists)
    }

    /// Cancelled, the message is only in the composer: closing it asks, though nothing was typed since.
    @MainActor
    func testClosingACancelledSendAsks() throws {
        let app = sendAReply()
        app.buttons["toastUndo"].tap()
        XCTAssertTrue(app.textFields["subjectField"].waitForExistence(timeout: 20), "back in the composer")
        XCTAssertTrue(app.buttons["cancelComposeButton"].waitForExistence(timeout: 10))
        app.buttons["cancelComposeButton"].tap()
        XCTAssertTrue(app.buttons["Enregistrer le brouillon"].waitForExistence(timeout: 10), "it asks")
    }

    /// The answer is lost and the text changed: the first may have left, so it asks, then sends under another key.
    @MainActor
    func testAnotherTextAfterALostAnswerIsAskedAbout() throws {
        XCTAssertTrue(MockServerControl.loseTheNextAnswer())
        let app = sendAReply(answered: false)
        let send = app.buttons["sendButton"]
        XCTAssertTrue(app.staticTexts["errorMessage"].waitForExistence(timeout: 20))
        let body = app.descendants(matching: .any)["bodyField"].firstMatch
        body.tap()
        body.typeText(" !")
        send.tap()
        let again = app.buttons["sendAgain"]
        XCTAssertTrue(again.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Le message précédent est peut-être déjà parti. Envoyer aussi cette version ?"].exists)
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "deja-parti"
        shot.lifetime = .keepAlways
        add(shot)
        XCTAssertEqual(MockServerControl.composed("sent").count, 1, "nothing more left yet")
        again.tap()
        XCTAssertTrue(app.staticTexts["toastText"].waitForLabel("Message envoyé"))
        let keys = MockServerControl.composed("sent").compactMap { $0["key"] as? String }
        XCTAssertEqual(Set(keys).count, 2, "\(keys)")
    }

    @MainActor
    private func relaunch(_ app: XCUIApplication) -> XCUIApplication {
        app.terminate()
        let next = XCUIApplication()
        next.launchArguments += ["-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-toastSeconds", "6"]
        next.launch()
        // The account has a PIN: the app opens on it, and shows nothing of a kept message before.
        XCTAssertTrue(next.staticTexts["lockTitle"].waitForExistence(timeout: 15))
        XCTAssertTrue(next.buttons["key-1"].waitForHittable(timeout: 10))
        XCTAssertFalse(next.textFields["subjectField"].exists, "nothing is open behind the lock")
        for digit in ["1", "2", "3", "4"] { next.buttons["key-\(digit)"].tap() }
        XCTAssertTrue(next.staticTexts["lockTitle"].waitForNonExistence(timeout: 10))
        return next
    }

    /// The app is killed while a message is being written: it is open again at the next launch, and thrown away, it is gone.
    @MainActor
    func testAMessageBeingWrittenSurvivesAKilledApp() throws {
        let app = sendAReply(send: false)
        sleep(2)
        let next = relaunch(app)
        XCTAssertTrue(next.textFields["subjectField"].waitForExistence(timeout: 45), "it comes back by itself")
        XCTAssertEqual(next.textFields["subjectField"].value as? String, "Re: Dîner samedi ?")
        XCTAssertTrue((next.descendants(matching: .any)["bodyField"].firstMatch.value as? String ?? "").contains("Avec plaisir"))
        next.buttons["cancelComposeButton"].tap()
        let gone = next.buttons.matching(NSPredicate(format: "identifier IN %@", ["discardAndClose", "deleteDraftAndClose"])).firstMatch
        XCTAssertTrue(gone.waitForExistence(timeout: 10))
        gone.tap()
        XCTAssertTrue(next.textFields["subjectField"].waitForNonExistence(timeout: 10))
        let last = relaunch(next)
        XCTAssertTrue(last.staticTexts["Dîner samedi ?"].firstMatch.waitForExistence(timeout: 45))
        sleep(6)
        XCTAssertFalse(last.textFields["subjectField"].exists)
    }

    /// Killed after a send whose answer was lost: the doubt is still there, and the same message goes under the same key.
    @MainActor
    func testTheKeyOfAMessageInDoubtSurvivesAKilledApp() throws {
        XCTAssertTrue(MockServerControl.loseTheNextAnswer())
        let app = sendAReply(answered: false)
        XCTAssertTrue(app.staticTexts["errorMessage"].waitForExistence(timeout: 20))
        let next = relaunch(app)
        XCTAssertTrue(next.textFields["subjectField"].waitForExistence(timeout: 45))
        XCTAssertTrue(next.staticTexts["errorMessage"].waitForLabel("Le message est peut-être parti : vérifiez Envoyés."))
        next.buttons["sendButton"].tap()
        XCTAssertTrue(next.staticTexts["toastText"].waitForLabel("Message envoyé"))
        XCTAssertEqual(Set(MockServerControl.composed("sent").compactMap { $0["key"] as? String }).count, 1)
    }

    /// The server itself says that the key is known with another content: the same question, not a failure.
    @MainActor
    func testTheServerSayingAnotherMessageIsAskedAbout() throws {
        XCTAssertTrue(MockServerControl.refuseTheNextAsChanged())
        let app = sendAReply(answered: false)
        let again = app.buttons["sendAgain"]
        XCTAssertTrue(again.waitForExistence(timeout: 20))
        XCTAssertFalse(app.staticTexts["errorMessage"].exists, "not told as a failure")
        again.tap()
        XCTAssertTrue(app.staticTexts["toastText"].waitForLabel("Message envoyé"))
        XCTAssertEqual(Set(MockServerControl.composed("sent").compactMap { $0["key"] as? String }).count, 2)
    }

    /// « Envoyer plus tard » when an earlier version is scheduled already: the way to the scheduled mails, not a failure.
    @MainActor
    func testAnEarlierVersionAlreadyScheduledShowsTheWayThere() throws {
        let app = sendAReply(send: false)
        XCTAssertTrue(MockServerControl.refuseTheNextAsChanged())
        app.buttons["Options"].firstMatch.tap()
        XCTAssertTrue(app.buttons["sendLaterOption"].waitForExistence(timeout: 10))
        app.buttons["sendLaterOption"].tap()
        let tomorrow = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Demain matin")).firstMatch
        XCTAssertTrue(tomorrow.waitForExistence(timeout: 10))
        tomorrow.tap()
        XCTAssertTrue(app.buttons["seeScheduled"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.staticTexts["errorMessage"].exists, "not told as a failure")
        app.buttons["sendAgain"].tap()
        XCTAssertTrue(app.staticTexts["toastText"].waitForExistence(timeout: 20))
        XCTAssertEqual(Set(MockServerControl.composed("scheduled").compactMap { $0["clientKey"] as? String }).count, 2)
    }
}
