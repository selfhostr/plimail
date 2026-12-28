import XCTest

/// « Garder les conversations ensemble »: a frame per conversation in the list, one compact row per mail, and every
/// gesture on a row touching that mail only, by its id. Runs against `MockServer/server.mjs`, whose first inbox holds
/// « Budget du projet Lac » (three mails, the user's reply in Envoyés and an older mail in Archives) and, on request,
/// a conversation of nine. What the server holds afterwards is compared with what the app did.
final class ConversationUITests: XCTestCase {
    private let mockURL = MockServerControl.url
    private let first = "c1a20011-3b4c-4d5e-9f6a-7b8c9d0e1f2a"
    private let second = "c1a20012-3b4c-4d5e-9f6a-7b8c9d0e1f2a"
    private let third = "c1a20013-3b4c-4d5e-9f6a-7b8c9d0e1f2a"
    private let reply = "c1a20014-3b4c-4d5e-9f6a-7b8c9d0e1f2a"
    /// The nine of the long conversation, newest first: the second is the user's reply, the seventh and eighth unread.
    private func lisbon(_ n: Int) -> String { "d1a2000\(n)-3b4c-4d5e-9f6a-7b8c9d0e1f2a" }

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
        XCTAssertTrue(MockServerControl.conversations(recent: true))
    }

    @MainActor
    private func launchSignedIn(extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "3",
        ] + extra
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        scan.tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        // The conversation is the top of the list (a long one pushes the other mails down).
        XCTAssertTrue(app.staticTexts["conversationSubject"].firstMatch.waitForExistence(timeout: 30))
        addUIInterruptionMonitor(withDescription: "notifications") { alert in
            for title in ["Autoriser", "Allow", "Not Now", "Plus tard", "Pas maintenant"] where alert.buttons[title].exists {
                alert.buttons[title].tap()
                return true
            }
            return false
        }
        return app
    }

    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// Any element whose label holds `text` (a compact row reads as one element).
    @MainActor
    private func element(_ app: XCUIApplication, containing text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).element(boundBy: 0)
    }

    private func waitForServer(timeout: TimeInterval = 40, _ done: (_ inbox: [String], _ sent: [String]) -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let state = MockServerControl.state(), done(state.inbox, state.sent) { return true }
            sleep(1)
        }
        return false
    }

    /// Swipes the row left from its right edge until the trailing buttons show (a gesture can be lost while the list settles).
    @MainActor
    private func swipeLeft(_ row: XCUIElement, until button: XCUIElement) {
        for _ in 0..<4 where !button.exists {
            row.coordinate(withNormalizedOffset: CGVector(dx: 0.985, dy: 0.5)).press(
                forDuration: 0.1, thenDragTo: row.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)),
                withVelocity: .slow, thenHoldForDuration: 0.5)
            _ = button.waitForExistence(timeout: 3)
        }
    }

    @MainActor
    private func scrollTo(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !(element.exists && element.isHittable) { app.swipeUp() }
        XCTAssertTrue(element.waitForExistence(timeout: 10), "\(element) is on screen")
    }

    // MARK: The list

    /// A frame with the subject and the number of mails, a row per mail newest first, the user's reply as « Moi · Envoyé ».
    @MainActor
    func testTheListShowsAFrameWithOneRowPerMail() throws {
        let app = launchSignedIn()
        let subject = app.staticTexts["conversationSubject"].firstMatch
        XCTAssertTrue(subject.waitForExistence(timeout: 30))
        XCTAssertEqual(subject.label, "Budget du projet Lac")
        XCTAssertEqual(app.staticTexts["conversationCount"].firstMatch.label, "4 mails", "three in the folder and the reply")
        XCTAssertTrue(element(app, containing: "Ajoutée, merci.").exists)
        XCTAssertTrue(element(app, containing: "Il manque la ligne").exists)
        XCTAssertTrue(element(app, containing: "Voici le budget").exists)
        let own = element(app, containing: "Je regarde les déplacements")
        XCTAssertTrue(own.exists)
        XCTAssertTrue(own.label.contains("Moi") && own.label.contains("Envoyé"), own.label)
        // Newest first, the reply between the two it came between.
        let y = ["Ajoutée, merci.", "Je regarde les déplacements", "Il manque la ligne", "Voici le budget"]
            .map { element(app, containing: $0).frame.minY }
        XCTAssertEqual(y, y.sorted(), "the mails read newest first")
        XCTAssertGreaterThan(subject.frame.minY, 0)
        XCTAssertLessThan(subject.frame.minY, y[0], "the header is above its mails")
        screenshot("1-liste-avec-conversation")
    }

    /// Nine mails: the five newest and the unread ones show, « Voir les 2 autres » holds the rest, and the header's
    /// menu takes the folder's eight mails, the two behind it included, and leaves the reply.
    @MainActor
    func testALongConversationFoldsAndItsHeaderTakesTheHiddenMailsToo() throws {
        XCTAssertTrue(MockServerControl.conversations(long: true))
        let app = launchSignedIn()
        let more = app.buttons["conversationMore"]
        XCTAssertTrue(more.waitForExistence(timeout: 30))
        XCTAssertEqual(more.label, "Voir les 2 autres")
        XCTAssertTrue(element(app, containing: "Voici les dates possibles").exists, "an unread older mail shows")
        screenshot("2-conversation-longue")
        let menu = app.buttons["conversationMenu"].firstMatch
        menu.tap()
        let archive = app.buttons["conversationArchive"]
        XCTAssertTrue(archive.waitForExistence(timeout: 5))
        XCTAssertTrue(archive.label.contains("8"), "the eight mails of the folder: \(archive.label)")
        archive.tap()
        XCTAssertTrue(
            waitForServer { inbox, sent in (1...9).allSatisfy { $0 == 2 || !inbox.contains(self.lisbon($0)) } && sent.contains(self.lisbon(2)) },
            "the eight left the inbox, the reply stays in Envoyés")
    }

    @MainActor
    func testVoirLesAutresOpensTheRest() throws {
        XCTAssertTrue(MockServerControl.conversations(long: true))
        let app = launchSignedIn()
        let more = app.buttons["conversationMore"]
        XCTAssertTrue(more.waitForExistence(timeout: 30))
        XCTAssertTrue(element(app, containing: "Les billets sont pris").exists)
        // On a small screen the row starts behind the bar, which would take the tap.
        let compose = app.buttons["composeButton"]
        // By short drags held at their end: a swipe goes on by itself, and took the row past the top.
        for _ in 0..<8 where more.frame.maxY > compose.frame.minY {
            let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.6))
            from.press(
                forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -120)), withVelocity: .slow,
                thenHoldForDuration: 0.3)
        }
        XCTAssertLessThanOrEqual(more.frame.maxY, compose.frame.minY)
        more.tap()
        XCTAssertTrue(more.waitForDisappearance(timeout: 5))
        scrollTo(element(app, containing: "Et si on partait à Lisbonne"), in: app)
    }

    // MARK: Reading

    /// The reader lists every mail of the conversation, the open one expanded in place, a mail that sits elsewhere
    /// with its folder; a tap opens another in place.
    @MainActor
    func testTheReaderOpensTheConversationInPlace() throws {
        let app = launchSignedIn()
        let row = element(app, containing: "Il manque la ligne")
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        row.tap()
        let count = app.staticTexts["conversationOf"]
        XCTAssertTrue(count.waitForExistence(timeout: 20))
        XCTAssertEqual(count.label, "Conversation de 5 mails")
        XCTAssertEqual(app.staticTexts["readSubject"].label, "Budget du projet Lac")
        let tags = app.staticTexts.matching(identifier: "folderTag").allElementsBoundByIndex.map(\.label)
        XCTAssertTrue(tags.contains("Archives") && tags.contains("Envoyés"), "\(tags)")
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "openMail").firstMatch.exists)
        // The body has loaded: the card is not empty in the capture.
        sleep(4)
        screenshot("3-conversation-ouverte")
        // Another mail opens in place; the bar then acts on it.
        let other = element(app, containing: "Ajoutée, merci.")
        XCTAssertTrue(other.exists)
        other.tap()
        XCTAssertTrue(app.staticTexts["senderName"].waitForExistence(timeout: 10))
        app.buttons["archiveButton"].tap()
        XCTAssertTrue(
            waitForServer { inbox, sent in
                !inbox.contains(self.third) && inbox.contains(self.first) && inbox.contains(self.second) && sent.contains(self.reply)
            }, "only the mail opened in place was archived")
    }

    /// Opened on the user's own reply, the bar cannot archive, delete or move it.
    @MainActor
    func testAnOpenSentReplyCannotBeArchivedOrDeleted() throws {
        let app = launchSignedIn()
        let own = element(app, containing: "Je regarde les déplacements")
        XCTAssertTrue(own.waitForExistence(timeout: 30))
        own.tap()
        XCTAssertTrue(app.buttons["archiveButton"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["conversationOf"].waitForExistence(timeout: 20))
        sleep(2)
        XCTAssertFalse(app.buttons["archiveButton"].isEnabled)
        XCTAssertFalse(app.buttons["deleteButton"].isEnabled)
        XCTAssertFalse(app.buttons["moveButton"].isEnabled)
        XCTAssertTrue(app.buttons["replyButton"].isEnabled, "it can still be answered")
    }

    // MARK: Acting on one mail

    @MainActor
    func testSwipingOneMailOfAFrameArchivesThatMailOnly() throws {
        let app = launchSignedIn()
        let row = element(app, containing: "Il manque la ligne")
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        let archive = app.buttons["Archiver"]
        swipeLeft(row, until: archive)
        XCTAssertTrue(archive.exists, "the swipe shows Archiver")
        archive.tap()
        XCTAssertTrue(
            waitForServer { inbox, sent in
                !inbox.contains(self.second) && inbox.contains(self.first) && inbox.contains(self.third) && sent.contains(self.reply)
            }, "that mail only")
    }

    /// The user's reply is context: no swipe takes it out of Envoyés.
    @MainActor
    func testASentReplyHasNoArchiveSwipe() throws {
        let app = launchSignedIn()
        let own = element(app, containing: "Je regarde les déplacements")
        XCTAssertTrue(own.waitForExistence(timeout: 30))
        own.coordinate(withNormalizedOffset: CGVector(dx: 0.985, dy: 0.5)).press(
            forDuration: 0.1, thenDragTo: own.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)),
            withVelocity: .slow, thenHoldForDuration: 0.5)
        XCTAssertFalse(app.buttons["Archiver"].waitForExistence(timeout: 2))
        XCTAssertFalse(app.buttons["Corbeille"].exists)
    }

    @MainActor
    func testSelectingOneMailArchivesThatMailOnly() throws {
        let app = launchSignedIn()
        let row = element(app, containing: "Il manque la ligne")
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        row.press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["selectionArchive"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["listTitle"].label, "1 sélectionné")
        app.buttons["selectionArchive"].tap()
        XCTAssertTrue(
            waitForServer { inbox, _ in !inbox.contains(self.second) && inbox.contains(self.first) && inbox.contains(self.third) },
            "the selected mail only")
    }

    /// The header takes the folder's mails, hidden ones included, and never the reply: by the selection, too.
    @MainActor
    func testTheHeaderSelectsEveryMailOfTheFolder() throws {
        XCTAssertTrue(MockServerControl.conversations(long: true))
        let app = launchSignedIn()
        let more = app.buttons["conversationMore"]
        XCTAssertTrue(more.waitForExistence(timeout: 30))
        element(app, containing: "Les billets sont pris").press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["selectionArchive"].waitForExistence(timeout: 5))
        app.staticTexts["conversationSubject"].firstMatch.tap()
        XCTAssertEqual(app.staticTexts["listTitle"].label, "8 sélectionnés", "the eight of the folder, hidden ones included")
        app.buttons["selectionArchive"].tap()
        XCTAssertTrue(
            waitForServer { inbox, sent in
                (1...9).allSatisfy { $0 == 2 || !inbox.contains(self.lisbon($0)) } && sent.contains(self.lisbon(2))
            }, "the reply is not in the selection")
    }

    /// The header's menu archives the folder's mails of this conversation and leaves the reply.
    @MainActor
    func testTheHeaderArchivesTheConversationButNotTheReply() throws {
        let app = launchSignedIn()
        let menu = app.buttons["conversationMenu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 30))
        menu.tap()
        XCTAssertTrue(app.buttons["conversationArchive"].waitForExistence(timeout: 5))
        app.buttons["conversationArchive"].tap()
        XCTAssertTrue(
            waitForServer { inbox, sent in
                ![self.first, self.second, self.third].contains(where: inbox.contains) && sent.contains(self.reply)
            }, "the three of the folder went, the reply stays")
    }

    /// « Annuler » puts the mail back in its place: the frame is whole again.
    @MainActor
    func testUndoPutsTheMailBackInItsFrame() throws {
        let app = launchSignedIn()
        let row = element(app, containing: "Il manque la ligne")
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        let archive = app.buttons["Archiver"]
        swipeLeft(row, until: archive)
        archive.tap()
        XCTAssertTrue(row.waitForNonExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["conversationCount"].firstMatch.label, "3 mails")
        screenshot("4-apres-archivage")
        let undo = app.buttons["Annuler"]
        XCTAssertTrue(undo.waitForExistence(timeout: 5))
        undo.tap()
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["conversationCount"].firstMatch.label, "4 mails")
        let y = ["Ajoutée, merci.", "Je regarde les déplacements", "Il manque la ligne", "Voici le budget"]
            .map { element(app, containing: $0).frame.minY }
        XCTAssertEqual(y, y.sorted(), "back between its neighbours")
        sleep(8)
        let state = try XCTUnwrap(MockServerControl.state())
        XCTAssertTrue(state.inbox.contains(second), "nothing was sent to the server")
    }

    /// A mail archived and waiting for its toast does not come back when the list is read again.
    @MainActor
    func testAMailWaitingForItsToastDoesNotComeBack() throws {
        let app = launchSignedIn()
        let row = element(app, containing: "Il manque la ligne")
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        let archive = app.buttons["Archiver"]
        swipeLeft(row, until: archive)
        archive.tap()
        XCTAssertTrue(row.waitForNonExistence(timeout: 10))
        // The list is read again while the toast waits.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).press(
            forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)))
        sleep(2)
        XCTAssertFalse(row.exists, "still gone while the undo is pending")
    }

    /// An unread mail that was drawn and is read since stays where it was.
    @MainActor
    func testAReadRowStaysInItsFrame() throws {
        XCTAssertTrue(MockServerControl.conversations(long: true))
        let app = launchSignedIn()
        let unread = element(app, containing: "Voici les dates possibles")
        XCTAssertTrue(unread.waitForExistence(timeout: 30))
        unread.tap()
        XCTAssertTrue(app.staticTexts["conversationOf"].waitForExistence(timeout: 20))
        sleep(2)
        app.buttons["backButton"].tap()
        XCTAssertTrue(app.staticTexts["listTitle"].waitForExistence(timeout: 15))
        XCTAssertTrue(unread.waitForExistence(timeout: 10), "it did not fold behind « Voir les N autres »")
        XCTAssertTrue(element(app, containing: "Je suis partant").exists, "nor did the other unread one")
    }

    // MARK: Réglages

    @MainActor
    private func openSettings(_ app: XCUIApplication) {
        let profile = app.buttons["profileButton"]
        XCTAssertTrue(profile.waitForExistence(timeout: 15))
        profile.tap()
        let settings = app.buttons["settingsButton"]
        XCTAssertTrue(settings.waitForExistence(timeout: 15))
        settings.tap()
    }

    /// On by default; off writes the preference and leaves one mail per row.
    @MainActor
    func testSettingOffGivesOneMailPerRow() throws {
        let app = launchSignedIn()
        XCTAssertTrue(app.staticTexts["conversationSubject"].firstMatch.waitForExistence(timeout: 30))
        openSettings(app)
        let toggle = app.switches["keepConversationsToggle"]
        for _ in 0..<8 where !(toggle.exists && toggle.isHittable) { app.swipeUp() }
        XCTAssertTrue(toggle.waitForExistence(timeout: 15))
        XCTAssertEqual(toggle.value as? String, "1", "on by default")
        toggle.tap()
        let deadline = Date().addingTimeInterval(15)
        var written = false
        while Date() < deadline, !written {
            written = MockServerControl.state()?.prefs["keepConversationsTogether"] as? Bool == false
            if !written { sleep(1) }
        }
        XCTAssertTrue(written, "written to the account")
        app.buttons["backButton"].tap()
        let done = app.buttons["profileCloseButton"]
        if done.waitForExistence(timeout: 5) { done.tap() }
        XCTAssertTrue(app.staticTexts["listTitle"].waitForExistence(timeout: 15))
        sleep(3)
        XCTAssertFalse(app.staticTexts["conversationSubject"].firstMatch.exists, "no frame")
        XCTAssertFalse(element(app, containing: "Je regarde les déplacements").exists, "the reply is not a row of the inbox")
        screenshot("5-reglage-desactive")
    }

    // MARK: Large text

    @MainActor
    func testLargeTextKeepsTheFrameReadable() throws {
        XCTAssertTrue(MockServerControl.conversations(long: true))
        let app = launchSignedIn(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"])
        XCTAssertTrue(app.staticTexts["conversationSubject"].firstMatch.waitForExistence(timeout: 30))
        screenshot("6-grand-texte")
        app.swipeUp()
        screenshot("6-grand-texte-suite")
    }
}
