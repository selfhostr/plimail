import XCTest

/// The conversation with the assistant against `MockServer/server.mjs` (`/__mock/ai`): the switch of the search, what was looked
/// up, and the question before other mails are.
final class AssistantUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
        XCTAssertTrue(MockServerControl.enableAssistant())
    }

    @MainActor
    private func ask(_ text: String, in app: XCUIApplication) {
        let field = app.descendants(matching: .any)["aiInput"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 20))
        field.tap()
        field.typeText(text)
        app.buttons["aiSend"].tap()
    }

    @MainActor
    func testTheAssistantAsksBeforeItLooksAtOtherMails() throws {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10", "-openAssistant",
        ]
        app.launch()
        XCTAssertTrue(app.buttons["scanQRButton"].waitForExistence(timeout: 20))
        app.buttons["scanQRButton"].tap()
        let toggle = app.switches["Chercher dans mes mails"].firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 45))
        // The knob, not the words, once the screen has come in.
        for _ in 0..<3 where toggle.value as? String != "0" {
            sleep(1)
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        }
        XCTAssertEqual(toggle.value as? String, "0")

        ask("Compare avec les autres devis", in: app)
        let asked = app.staticTexts["aiAsk"]
        XCTAssertTrue(asked.waitForExistence(timeout: 20))
        XCTAssertEqual(
            asked.label, "L'assistant voudrait aussi chercher dans vos autres mails : « from:marc devis », « Mails non lus ».")
        attach("assistant-demande")
        app.buttons["aiAllow"].tap()
        XCTAssertTrue(app.staticTexts["Le devis de Marc est moins cher."].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["Recherche : from:marc devis"].exists)
        XCTAssertTrue(app.staticTexts["Lu : Devis de Marc"].exists)
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Agenda, 14'")).firstMatch.exists)
        XCTAssertFalse(app.staticTexts["Il me manque les autres devis."].exists, "the same question, answered again")
        XCTAssertFalse(asked.exists)
        attach("assistant-consulte")

        // The next question is asked for again.
        ask("Compare encore", in: app)
        XCTAssertTrue(asked.waitForExistence(timeout: 20))
        let contexts = MockServerControl.assistantContexts()
        XCTAssertEqual(contexts.map { $0["search"] as? Bool }, [false, false, false])
        XCTAssertEqual(contexts.map { $0["otherMails"] as? Bool }, [nil, true, nil])
    }

    private func attach(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
