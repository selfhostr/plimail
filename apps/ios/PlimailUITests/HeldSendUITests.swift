import XCTest

/// What happens to a mail after « Annuler » is gone (`mailSend.sendStatus`): a mail server that takes its time is said, and a
/// message that did not leave comes back in the composer.
final class HeldSendUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
    }

    @MainActor
    private func sendAReply() -> XCUIApplication {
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
        app.buttons["sendButton"].tap()
        XCTAssertTrue(app.staticTexts["toastText"].waitForLabel("Message envoyé"))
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

    /// The mail server took it and never answered: it may have left, so it is not offered to be sent again.
    @MainActor
    func testAMessageThatMayHaveLeftDoesNotComeBack() throws {
        XCTAssertTrue(MockServerControl.setHeldSend("uncertain"))
        let app = sendAReply()
        XCTAssertTrue(app.staticTexts["toastText"].waitForLabel("Le message est peut-être parti : vérifiez Envoyés.", timeout: 40))
        sleep(3)
        XCTAssertFalse(app.textFields["subjectField"].exists, "no composer")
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
}
