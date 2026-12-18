import XCTest

/// The chat's last server lot against `MockServer/server.mjs`: the activity signal, the custom status and the job
/// title, open groups, editing and deleting a message, the names behind a reaction, and the photo, status and job read
/// from the members.
final class ChatLot4UITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }
    private static let general = "b1000000-0000-4000-8000-000000000001"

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
    private func openThread(_ app: XCUIApplication, _ name: String = "general") {
        tapWhenReady(app.buttons["tab-chat"])
        tapWhenReady(app.descendants(matching: .any)["chat-\(name)"])
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20))
    }

    @MainActor
    private func field(_ app: XCUIApplication) -> XCUIElement {
        app.textViews["chatField"].exists ? app.textViews["chatField"] : app.textFields["chatField"]
    }

    /// Waits for `check` to hold on what the mock's WebSocket received.
    private func waitForActivity(_ message: String, _ check: (Int, [[String: Any]]) -> Bool) {
        var last: (sockets: Int, frames: [[String: Any]])?
        for _ in 0..<60 {
            last = MockServerControl.wsActivity()
            if let last, check(last.sockets, last.frames) { return }
            usleep(300_000)
        }
        XCTFail("\(message): the mock saw \(String(describing: last))")
    }

    // MARK: Activity signal

    @MainActor
    func testTheServerIsToldWhatTheUserLooksAt() throws {
        let app = launchSignedIn()
        waitForActivity("the app says it is in front as soon as the socket opens") { sockets, frames in
            sockets == 1 && frames.last?["visible"] as? Bool == true && frames.last?["conversationId"] is NSNull
        }
        openThread(app)
        waitForActivity("the open conversation") { _, frames in frames.last?["conversationId"] as? String == Self.general && frames.last?["visible"] as? Bool == true }
        tapWhenReady(app.navigationBars.buttons.element(boundBy: 0))
        waitForActivity("no conversation once back on the list") { _, frames in
            frames.last?["conversationId"] is NSNull && frames.count >= 3
        }
        // Behind the home screen the socket closes (the server then counts the app as hidden) and the next one says
        // "visible" again: the signal goes out after each reconnection.
        let before = MockServerControl.wsActivity()?.frames.count ?? 0
        XCUIDevice.shared.press(.home)
        waitForActivity("the socket closes behind the home screen") { sockets, _ in sockets == 0 }
        app.activate()
        waitForActivity("the signal after the reconnection") { sockets, frames in
            sockets == 1 && frames.count > before && frames.last?["visible"] as? Bool == true
        }
    }

    // MARK: Custom profile

    @MainActor
    func testCustomStatusAndJobTitleAreSaved() throws {
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-chat"])
        tapWhenReady(app.buttons["profileButton"])
        // A job title is saved when the keyboard goes.
        let title = app.textFields["profileJobTitle"]
        tapWhenReady(title)
        title.typeText("Directeur technique\n")
        for _ in 0..<30 where MockServerControl.chatProfile()?.jobTitle != "Directeur technique" { usleep(300_000) }
        XCTAssertEqual(MockServerControl.chatProfile()?.jobTitle, "Directeur technique", "the title reached the server")

        tapWhenReady(app.buttons["profileCustomStatus"])
        // Nothing to say: the app says so without asking the server.
        tapWhenReady(app.buttons["customStatusSave"])
        XCTAssertTrue(app.staticTexts["Écrivez un texte ou choisissez un emoji."].waitForExistence(timeout: 10))
        tapWhenReady(app.buttons["statusEmoji-🏖️"])
        let text = app.textFields["customStatusText"]
        tapWhenReady(text)
        text.typeText("En vacances")
        app.staticTexts["Effacer après"].tap()
        tapWhenReady(app.buttons["expiry-hour"])
        screenshot("lot4-statut-perso")
        tapWhenReady(app.buttons["customStatusSave"])
        let line = app.buttons["profileCustomStatus"]
        XCTAssertTrue(line.waitForExistence(timeout: 20))
        XCTAssertEqual(line.value as? String, "🏖️ En vacances")
        let saved = MockServerControl.chatProfile()?.status
        XCTAssertEqual(saved?["text"] as? String, "En vacances")
        XCTAssertEqual(saved?["emoji"] as? String, "🏖️")
        let end = (saved?["expiresAt"] as? String).flatMap { try? Date($0, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) }
        XCTAssertNotNil(end, "an end was sent")
        XCTAssertEqual(end?.timeIntervalSinceNow ?? 0, 3600, accuracy: 120, "one hour from now")
        screenshot("lot4-profil-statut-fonction")

        // And it goes away.
        tapWhenReady(app.buttons["profileCustomStatus"])
        tapWhenReady(app.buttons["customStatusClear"])
        for _ in 0..<30 where MockServerControl.chatProfile()?.status != nil { usleep(300_000) }
        XCTAssertNil(MockServerControl.chatProfile()?.status, "cleared")
    }

    @MainActor
    func testADirectMessageShowsTheJobAndTheStatusAndTheStatusEndsByItself() throws {
        let app = launchSignedIn()
        // Given once signed in (the sign-in takes longer than the status lasts), before the Messagerie tab reads it.
        XCTAssertTrue(MockServerControl.giveCamilleAShortStatus())
        tapWhenReady(app.buttons["tab-chat"])
        let row = app.descendants(matching: .any)["chat-Camille Roy"]
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        XCTAssertTrue(row.label.contains("☎️"), "the status shows in the list: \(row.label)")
        screenshot("lot4-liste-statut")
        tapWhenReady(app.descendants(matching: .any)["chat-Camille Roy"])
        let subtitle = app.staticTexts["chatThreadSubtitle"]
        XCTAssertTrue(subtitle.waitForExistence(timeout: 20))
        XCTAssertTrue(subtitle.label.contains("Responsable"), "the job: \(subtitle.label)")
        XCTAssertTrue(subtitle.label.contains("Au téléphone"), "the status: \(subtitle.label)")
        screenshot("lot4-entete-direct")
        // No request, no tap: the status ends and the header draws again without it.
        let gone = NSPredicate(format: "label CONTAINS 'Au téléphone'")
        expectation(for: NSCompoundPredicate(notPredicateWithSubpredicate: gone), evaluatedWith: subtitle)
        waitForExpectations(timeout: 50)
        XCTAssertTrue(subtitle.label.contains("Responsable"))
    }

    // MARK: Groups

    @MainActor
    func testAMemberManagesTheirOwnGroupOnly() throws {
        XCTAssertTrue(MockServerControl.setChatRole("member"))
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-chat"])
        tapWhenReady(app.descendants(matching: .any)["chat-general"])
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["chatManageGroup"].exists, "general is Camille's: a member cannot manage it")
        tapWhenReady(app.navigationBars.buttons.element(boundBy: 0))

        tapWhenReady(app.buttons["newDirectButton"])
        tapWhenReady(app.buttons["newGroupAction"])
        let name = app.textFields["chatGroupName"]
        tapWhenReady(name)
        name.typeText("Mon groupe")
        tapWhenReady(app.buttons["person-camille"])
        tapWhenReady(app.buttons["chatGroupCreate"])
        XCTAssertEqual(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20) ? app.staticTexts["chatThreadTitle"].label : "", "Mon groupe")
        tapWhenReady(app.buttons["chatManageGroup"])
        screenshot("lot4-gerer-groupe")
        tapWhenReady(app.buttons["manage-marc"])
        let rename = app.textFields["chatGroupRename"]
        tapWhenReady(rename)
        rename.typeText("2")
        tapWhenReady(app.buttons["chatGroupSave"])
        let title = app.staticTexts["chatThreadTitle"]
        let renamed = NSPredicate(format: "label == %@", "Mon groupe2")
        expectation(for: renamed, evaluatedWith: title)
        waitForExpectations(timeout: 20)
    }

    @MainActor
    func testAnAdminRenamesAndDeletesAnyGroup() throws {
        let app = launchSignedIn()
        openThread(app)
        tapWhenReady(app.buttons["chatManageGroup"])
        let rename = app.textFields["chatGroupRename"]
        XCTAssertTrue(rename.waitForExistence(timeout: 20))
        tapWhenReady(app.buttons["chatGroupDelete"])
        tapWhenReady(app.buttons["chatGroupDeleteConfirm"])
        XCTAssertTrue(app.descendants(matching: .any)["chat-Camille Roy"].waitForExistence(timeout: 20), "back on the list")
        XCTAssertFalse(app.descendants(matching: .any)["chat-general"].exists, "the group is gone")
    }

    // MARK: Messages

    @MainActor
    func testEditAndDeleteOwnMessage() throws {
        let app = launchSignedIn()
        openThread(app)
        let others = app.staticTexts["Bien reçu."]
        XCTAssertTrue(others.waitForExistence(timeout: 20))
        others.press(forDuration: 0.9)
        XCTAssertTrue(app.buttons["react-👍"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["chatEditMessage"].exists, "someone else's message cannot be edited")
        XCTAssertFalse(app.buttons["chatDeleteMessage"].exists, "nor deleted")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()

        let box = field(app)
        tapWhenReady(box)
        box.typeText("Premier jet")
        tapWhenReady(app.buttons["chatSendButton"])
        let mine = app.staticTexts["Premier jet"]
        XCTAssertTrue(mine.waitForExistence(timeout: 20))
        mine.press(forDuration: 0.9)
        tapWhenReady(app.buttons["chatEditMessage"])
        XCTAssertTrue(app.otherElements["chatEditBanner"].waitForExistence(timeout: 10) || app.staticTexts["Modifier le message"].exists)
        screenshot("lot4-modifier")
        let editing = field(app)
        for _ in 0..<4 {
            tapWhenReady(editing)
            if editing.waitForKeyboardFocus() { break }
        }
        editing.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 14))
        editing.typeText("Version finale")
        tapWhenReady(app.buttons["chatSendButton"])
        XCTAssertTrue(app.staticTexts["Version finale"].waitForExistence(timeout: 20), "the text changed in place")
        XCTAssertFalse(app.staticTexts["Premier jet"].exists)
        XCTAssertTrue(app.staticTexts["chatEdited"].waitForExistence(timeout: 10), "(modifié)")
        screenshot("lot4-modifie")

        app.staticTexts["Version finale"].press(forDuration: 0.9)
        tapWhenReady(app.buttons["chatDeleteMessage"])
        tapWhenReady(app.buttons["chatDeleteCancel"])
        XCTAssertTrue(app.buttons["chatDeleteConfirm"].waitForNonExistence(timeout: 5) || !app.buttons["chatDeleteConfirm"].isHittable)
        tapWhenReady(app.buttons["chatDeleteMessage"])
        tapWhenReady(app.buttons["chatDeleteConfirm"])
        XCTAssertTrue(app.staticTexts["Message supprimé"].waitForExistence(timeout: 20), "it keeps its place, as deleted")
        XCTAssertFalse(app.staticTexts["Version finale"].exists)
        screenshot("lot4-supprime")
    }

    @MainActor
    func testWhoReactedShowsOnALongPressOnAChip() throws {
        let app = launchSignedIn()
        openThread(app)
        let thumbs = app.buttons["reaction-👍"]
        XCTAssertTrue(thumbs.waitForExistence(timeout: 20))
        thumbs.press(forDuration: 0.9)
        let names = app.staticTexts["reactionNames"]
        XCTAssertTrue(names.waitForExistence(timeout: 10))
        XCTAssertEqual(names.label, "Camille Roy et marc")
        screenshot("lot4-qui-a-reagi")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
        XCTAssertTrue(names.waitForNonExistence(timeout: 10))
        // A plain tap still adds or removes the user's own.
        let party = app.buttons["reaction-🎉"]
        party.press(forDuration: 0.9)
        XCTAssertEqual(app.staticTexts["reactionNames"].label, "Vous")
    }
}
