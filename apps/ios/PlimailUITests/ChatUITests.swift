import XCTest

/// The Messagerie tab against `MockServer/server.mjs`: the conversations, a thread, sending, a new direct message, a
/// new group, a picture sent, a reaction, a GIF, the status, and the screen of a user who is in no organisation. Signed in by a pairing QR. The Contacts icon of Courrier is
/// checked here too.
final class ChatUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
    }

    @MainActor
    private func launchSignedIn(extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10",
        ] + extra
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        scan.tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        addUIInterruptionMonitor(withDescription: "system offers") { alert in
            for title in ["Autoriser", "Allow", "Plus tard", "Not Now", "Pas maintenant"] where alert.buttons[title].exists {
                alert.buttons[title].tap()
                return true
            }
            return false
        }
        return app
    }

    @MainActor
    private func tapWhenReady(_ element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: 20), "\(element)")
        for _ in 0..<20 where !element.isHittable { usleep(300_000) }
        element.tap()
    }

    @MainActor
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor
    func testConversationsThreadAndSending() throws {
        let app = launchSignedIn()
        XCTAssertFalse(app.buttons["tab-contacts"].exists, "Contacts left the bar")
        tapWhenReady(app.buttons["tab-chat"])
        XCTAssertTrue(app.staticTexts["chatTitle"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.descendants(matching: .any)["chat-general"].waitForExistence(timeout: 20), "the salon is listed")
        XCTAssertTrue(app.descendants(matching: .any)["chat-Camille Roy"].exists, "and the direct message")
        screenshot("chat-1-liste")

        tapWhenReady(app.descendants(matching: .any)["chat-general"])
        XCTAssertTrue(app.staticTexts["La réunion est à 14 h."].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["Salle B, apportez le budget."].exists, "consecutive messages of one person")
        screenshot("chat-2-fil")

        let field = app.textViews["chatField"].exists ? app.textViews["chatField"] : app.textFields["chatField"]
        tapWhenReady(field)
        field.typeText("Merci, j'arrive")
        tapWhenReady(app.buttons["chatSendButton"])
        XCTAssertTrue(app.staticTexts["Merci, j'arrive"].waitForExistence(timeout: 20), "the sent message is in the thread")
        screenshot("chat-3-envoye")
    }

    @MainActor
    func testNewDirectMessage() throws {
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-chat"])
        // The mock's user is an organisation admin: the button offers a message or a group.
        tapWhenReady(app.buttons["newDirectButton"])
        tapWhenReady(app.buttons["newDirectAction"])
        tapWhenReady(app.buttons["person-marc"])
        let field = app.textViews["chatField"].exists ? app.textViews["chatField"] : app.textFields["chatField"]
        XCTAssertTrue(field.waitForExistence(timeout: 20), "the new direct message opens on its thread")
        XCTAssertTrue(app.staticTexts["chatThreadEmpty"].exists || app.staticTexts["Aucun message. Dites bonjour."].exists)
    }

    @MainActor
    private func openChatThread(_ app: XCUIApplication, _ name: String = "general") {
        tapWhenReady(app.buttons["tab-chat"])
        tapWhenReady(app.descendants(matching: .any)["chat-\(name)"])
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20))
    }

    @MainActor
    private func chatField(_ app: XCUIApplication) -> XCUIElement {
        app.textViews["chatField"].exists ? app.textViews["chatField"] : app.textFields["chatField"]
    }

    /// "Messagerie" is drawn by the view the Agenda's "Décembre" is: same place, same height, the button on the same line,
    /// and the organisation's name is not under it.
    @MainActor
    func testHeaderMatchesTheAgendaAndHasNoOrganisation() throws {
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-agenda"])
        let agenda = app.staticTexts["agendaTitle"]
        XCTAssertTrue(agenda.waitForExistence(timeout: 20))
        let agendaFrame = agenda.frame
        screenshot("chat-h-agenda")
        tapWhenReady(app.buttons["tab-chat"])
        let title = app.staticTexts["chatTitle"]
        XCTAssertTrue(title.waitForExistence(timeout: 20))
        XCTAssertTrue(app.descendants(matching: .any)["chat-general"].waitForExistence(timeout: 20))
        XCTAssertEqual(title.frame.minX, agendaFrame.minX, accuracy: 1, "same left edge")
        XCTAssertEqual(title.frame.minY, agendaFrame.minY, accuracy: 1, "same vertical position")
        XCTAssertEqual(title.frame.height, agendaFrame.height, accuracy: 1, "same type size")
        XCTAssertTrue(app.buttons["newDirectButton"].exists, "the floating Nouveau message button, as Courrier's and the Agenda's")
        XCTAssertFalse(app.buttons["newDirectButton"].frame.midY < title.frame.maxY, "and no creation button in the header")
        XCTAssertFalse(app.staticTexts["Lac"].exists, "the organisation's name is gone")
        screenshot("chat-h-liste")
    }

    @MainActor
    func testCreateAGroup() throws {
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-chat"])
        tapWhenReady(app.buttons["newDirectButton"])
        tapWhenReady(app.buttons["newGroupAction"])
        let name = app.textFields["chatGroupName"]
        tapWhenReady(name)
        name.typeText("Projet lac")
        XCTAssertFalse(app.buttons["chatGroupCreate"].isEnabled, "a group needs people")
        tapWhenReady(app.buttons["person-camille"])
        tapWhenReady(app.buttons["person-marc"])
        XCTAssertTrue(app.buttons["chip-camille"].waitForExistence(timeout: 10), "the chosen people show as chips")
        XCTAssertTrue(app.buttons["chip-marc"].exists)
        screenshot("chat-g-nouveau-groupe")
        tapWhenReady(app.buttons["chatGroupCreate"])
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20))
        XCTAssertEqual(app.staticTexts["chatThreadTitle"].label, "Projet lac", "the new group's thread opens")
    }

    /// Any member creates a group (the menu offers it to a plain member too); the server then lets its creator manage it.
    @MainActor
    func testAMemberCreatesAGroupToo() throws {
        XCTAssertTrue(MockServerControl.setChatRole("member"))
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-chat"])
        tapWhenReady(app.buttons["newDirectButton"])
        XCTAssertTrue(app.buttons["newGroupAction"].waitForExistence(timeout: 20), "a member may create a group")
        XCTAssertTrue(app.buttons["newDirectAction"].exists)
    }

    @MainActor
    func testSendAnImage() throws {
        let app = launchSignedIn(extra: ["-chatSampleImage"])
        openChatThread(app)
        tapWhenReady(app.buttons["chatAttachButton"])
        tapWhenReady(app.buttons["attachSampleImage"])
        XCTAssertTrue(app.images["draft-essai.png"].waitForExistence(timeout: 10), "the preview shows before sending")
        screenshot("chat-i-apercu")
        tapWhenReady(app.buttons["chatSendButton"])
        XCTAssertTrue(app.buttons["chatImage-essai.png"].waitForExistence(timeout: 30), "the picture is in the thread")
        XCTAssertFalse(app.images["draft-essai.png"].exists, "and the draft is empty")
    }

    @MainActor
    func testThreadShowsAPictureAGifAndReactions() throws {
        let app = launchSignedIn()
        openChatThread(app)
        XCTAssertTrue(app.buttons["chatImage-plan-salle-b.png"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["chatImage-bravo.gif"].exists)
        XCTAssertTrue(app.buttons["reaction-👍"].exists && app.buttons["reaction-🎉"].exists)
        screenshot("chat-f-image-gif-reactions")
        tapWhenReady(app.buttons["chatImage-plan-salle-b.png"])
        XCTAssertTrue(app.otherElements["chatImageViewer"].waitForExistence(timeout: 10) || app.images["chatImageViewer"].exists)
        screenshot("chat-f-plein-ecran")
        tapWhenReady(app.buttons["chatImageClose"])
        XCTAssertTrue(app.buttons["chatImage-plan-salle-b.png"].waitForExistence(timeout: 10))
    }

    @MainActor
    func testReactToAMessage() throws {
        let app = launchSignedIn()
        openChatThread(app)
        let message = app.staticTexts["Salle B, apportez le budget."]
        XCTAssertTrue(message.waitForExistence(timeout: 20))
        message.press(forDuration: 0.9)
        screenshot("chat-r-palette")
        tapWhenReady(app.buttons["react-❤️"])
        let chip = app.buttons["reaction-❤️"]
        XCTAssertTrue(chip.waitForExistence(timeout: 20), "the reaction shows under the message")
        XCTAssertEqual(chip.label, "❤️ 1")
        // A tap on the chip takes it off again.
        chip.tap()
        XCTAssertTrue(chip.waitForDisappearance(timeout: 20))
    }

    @MainActor
    func testSendAGif() throws {
        let app = launchSignedIn()
        openChatThread(app)
        tapWhenReady(app.buttons["chatGifButton"])
        tapWhenReady(app.buttons["gif-bravo"])
        XCTAssertTrue(app.buttons["chatGif"].waitForExistence(timeout: 30), "the GIF is in the thread")
        // The link itself is not shown as text.
        XCTAssertFalse(app.staticTexts["https://media.giphy.com/media/bravo/giphy.gif"].exists)
    }

    @MainActor
    func testGifButtonIsHiddenWhenTheServerHasNoGifSearch() throws {
        XCTAssertTrue(MockServerControl.setChatGifs(false))
        let app = launchSignedIn()
        openChatThread(app)
        XCTAssertTrue(chatField(app).waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["chatGifButton"].exists)
    }

    private func waitForStatus(_ expected: String?) -> Bool {
        for _ in 0..<30 {
            if MockServerControl.chatPresenceStatus() == expected { return true }
            usleep(300_000)
        }
        return false
    }

    @MainActor
    func testStatusAndNotDisturbInProfile() throws {
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-chat"])
        XCTAssertTrue(app.descendants(matching: .any)["chat-general"].waitForExistence(timeout: 20))
        tapWhenReady(app.buttons["profileButton"])
        tapWhenReady(app.buttons["profileStatusRow"])
        tapWhenReady(app.buttons["status-dnd"])
        XCTAssertTrue(waitForStatus("dnd"), "the status reached the server")
        XCTAssertEqual(app.buttons["profileStatusRow"].value as? String, "Ne pas déranger")
        screenshot("chat-s-statut")
        tapWhenReady(app.buttons["profileStatusRow"])
        screenshot("chat-s-statut-menu")
        tapWhenReady(app.buttons["status-auto"])
        XCTAssertTrue(waitForStatus(nil), "and back to automatic")
    }

    @MainActor
    func testNoOrganisation() throws {
        XCTAssertTrue(MockServerControl.leaveChatOrganisation())
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-chat"])
        XCTAssertTrue(
            app.staticTexts["Vous n'êtes dans aucune organisation."].waitForExistence(timeout: 20), "the chat is closed")
        screenshot("chat-4-sans-organisation")
    }

    @MainActor
    func testContactsOpenFromCourrier() throws {
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-mail"])
        screenshot("chat-5-courrier")
        tapWhenReady(app.buttons["contactsButton"])
        XCTAssertTrue(app.staticTexts["Camille Durand"].waitForExistence(timeout: 20))
        screenshot("chat-6-contacts")
        tapWhenReady(app.buttons["contactsBack"])
        XCTAssertTrue(app.buttons["contactsButton"].waitForExistence(timeout: 10))
    }
}
