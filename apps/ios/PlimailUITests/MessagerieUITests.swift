import XCTest

/// The Messagerie as a whole against `MockServer/server.mjs`: the order of the list, its search, the long press, the sheet of
/// the notifications, the top line of a conversation with the person's photo, and the rows that a decoration does not move.
/// The captures are taken light and dark, and with a large text.
final class MessagerieUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
        XCTAssertTrue(MockServerControl.enableRooms())
        XCTAssertTrue(MockServerControl.enableBots())
        XCTAssertTrue(MockServerControl.enableDecorations())
        XCTAssertTrue(MockServerControl.setNotificationPlaces(true))
    }

    @MainActor
    private func launchSignedIn(_ appearance: String = "light", extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-callFakeMedia",
            "-appearance", appearance,
        ] + extra
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        scan.tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        // The system asks once whether the app may notify, over whatever is on screen.
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Autoriser"]
        if allow.waitForExistence(timeout: 8) { allow.tap() }
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id] }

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
    private func openList(_ app: XCUIApplication) {
        tapWhenReady(app.buttons["tab-chat"])
        XCTAssertTrue(element(app, "chat-general").waitForExistence(timeout: 20))
        XCTAssertTrue(element(app, "room-Café").waitForExistence(timeout: 20))
        sleep(2)  // the decorations are read after the list
    }

    @MainActor
    private func back(_ app: XCUIApplication) {
        tapWhenReady(app.buttons["chatBackButton"])
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForNonExistence(timeout: 10))
    }

    // MARK: The list

    @MainActor
    func testPeopleComeFirstAndBotsLast() throws {
        let app = launchSignedIn()
        openList(app)
        let person = element(app, "chat-Camille Roy").frame
        let other = element(app, "chatPerson-marc").frame
        let channel = element(app, "chat-general").frame
        let room = element(app, "room-Café").frame
        XCTAssertLessThan(person.minY, other.minY, "who the user writes with, then the others")
        XCTAssertLessThan(other.minY, channel.minY, "the people before the channels")
        XCTAssertLessThan(channel.minY, room.minY, "the channels before the voice rooms")
        for _ in 0..<4 { app.collectionViews.firstMatch.swipeUp() }
        let bots = element(app, "chat-bots")
        XCTAssertTrue(bots.waitForExistence(timeout: 5))
        XCTAssertTrue(bots.label.contains("djsnake"), "a bot is shown by its name: \(bots.label)")
        XCTAssertGreaterThan(bots.frame.minY, element(app, "room-Réunion").frame.minY, "the bots are last")
        // The same row for all: height, edges.
        XCTAssertEqual(person.height, channel.height, accuracy: 1)
        XCTAssertEqual(bots.frame.height, channel.height, accuracy: 1)
    }

    /// The decorated and the plain avatars have the same place and the same size.
    @MainActor
    func testADecorationMovesNothing() throws {
        XCTAssertTrue(MockServerControl.giveMeAChatPhoto())
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-chat"])
        // Before its image is there, and after.
        XCTAssertTrue(element(app, "chat-Camille Roy").waitForExistence(timeout: 20))
        let title = app.staticTexts["chatTitle"].frame
        let row = element(app, "chat-Camille Roy").frame
        sleep(4)
        XCTAssertEqual(app.staticTexts["chatTitle"].frame, title)
        XCTAssertEqual(element(app, "chat-Camille Roy").frame, row)
        XCTAssertEqual(row.height, element(app, "chatPerson-marc").frame.height, accuracy: 1)
    }

    @MainActor
    func testTheDecorationIsThereOnReturn() throws {
        XCTAssertTrue(MockServerControl.giveMeAChatPhoto())
        let app = launchSignedIn()
        openList(app)
        sleep(4)  // the photo, the ring of the title row and the one of the list
        screenshot("retour-avant")
        let fetched = MockServerControl.decorationFetches().count
        XCTAssertGreaterThan(fetched, 0)
        XCUIDevice.shared.press(.home)
        sleep(3)
        app.activate()
        XCTAssertTrue(app.staticTexts["chatTitle"].waitForExistence(timeout: 10))
        screenshot("retour-aussitot")
        sleep(3)
        XCTAssertEqual(MockServerControl.decorationFetches().count, fetched, "no image is read again: \(MockServerControl.decorationFetches())")
    }

    @MainActor
    func testTheSearchFindsPeopleChannelsAndRooms() throws {
        let app = launchSignedIn()
        openList(app)
        tapWhenReady(app.buttons["chatSearchButton"])
        let field = app.textFields["chatSearchField"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["newDirectButton"].exists)
        field.typeText("ca")
        XCTAssertTrue(element(app, "chat-Camille Roy").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "room-Café").exists, "without the accent")
        XCTAssertFalse(element(app, "chat-general").exists)
        screenshot("recherche")
        field.typeText("zzz")
        XCTAssertTrue(app.staticTexts["Aucun résultat."].waitForExistence(timeout: 5))
        app.buttons["Effacer"].tap()
        field.typeText("gene")
        tapWhenReady(element(app, "chat-general"))
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20))
        back(app)
        tapWhenReady(app.buttons["searchCancelButton"])
        XCTAssertTrue(app.staticTexts["chatTitle"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 5), "the bar is back")
    }

    // MARK: The long press

    @MainActor
    func testTheLongPressMarksReadManagesAndSetsTheNotifications() throws {
        let app = launchSignedIn()
        openList(app)
        let row = element(app, "chat-general")
        XCTAssertTrue(row.label.contains("non lus"), row.label)
        row.press(forDuration: 1)
        XCTAssertTrue(app.buttons["chatMarkRead"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["chatNotifications"].exists && app.buttons["chatManage"].exists && app.buttons["chatHide"].exists)
        screenshot("menu-salon")
        app.buttons["chatMarkRead"].tap()
        let read = NSPredicate(format: "NOT (label CONTAINS 'non lus')")
        expectation(for: read, evaluatedWith: row)
        waitForExpectations(timeout: 10)

        row.press(forDuration: 1)
        XCTAssertTrue(app.buttons["chatManage"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["chatMarkRead"].exists, "nothing left to read")
        app.buttons["chatManage"].tap()
        XCTAssertTrue(app.textFields["chatGroupRename"].waitForExistence(timeout: 10), "the name and the people")
        tapWhenReady(app.buttons["chatGroupManageCancel"])

        row.press(forDuration: 1)
        tapWhenReady(app.buttons["chatNotifications"])
        XCTAssertTrue(app.buttons["chatNotify-all"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["chatNotify-all"].isSelected)
        app.buttons["chatNotify-none"].tap()
        XCTAssertTrue(app.buttons["chatNotify-none"].waitForNonExistence(timeout: 5), "a choice closes the sheet")
        XCTAssertTrue(row.waitForLabelContaining("Notifications coupées"), row.label)
        sleep(1)
        screenshot("salon-muet")

        // A person has nothing to manage.
        element(app, "chat-Camille Roy").press(forDuration: 1)
        XCTAssertTrue(app.buttons["chatNotifications"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["chatManage"].exists)
    }

    // MARK: The top line

    @MainActor
    func testTheTopLineIsTheOneOfAMail() throws {
        let app = launchSignedIn()
        tapWhenReady(app.staticTexts["Dîner samedi ?"].firstMatch)
        XCTAssertTrue(app.buttons["backButton"].waitForExistence(timeout: 20))
        sleep(1)
        let mail = app.buttons["backButton"].frame
        app.buttons["backButton"].tap()
        openList(app)
        tapWhenReady(element(app, "chat-Camille Roy"))
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20))
        sleep(1)
        XCTAssertEqual(app.buttons["chatBackButton"].frame, mail, "the same button at the same place")
        tapWhenReady(app.buttons["chatThreadAvatar"])
        XCTAssertTrue(app.staticTexts["personSheetName"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["personSheetName"].label, "Camille Roy")
        sleep(1)
        screenshot("profil-personne")
    }

    // MARK: Captures

    @MainActor
    private func look(_ app: XCUIApplication, _ suffix: String) {
        XCTAssertTrue(MockServerControl.addChatLinkPreviews())
        XCTAssertTrue(app.staticTexts["listTitle"].waitForExistence(timeout: 20))
        screenshot("courrier-boite-\(suffix)")
        app.buttons["mailboxesButton"].tap()
        tapWhenReady(app.buttons["mailbox-Personnel-Sent"])
        XCTAssertTrue(app.staticTexts["listTitle"].waitForLabel("Envoyés, Personnel"))
        sleep(1)
        screenshot("courrier-dossier-\(suffix)")
        app.buttons["mailboxesButton"].tap()
        tapWhenReady(app.buttons["allMailboxes"])
        XCTAssertTrue(app.buttons["chip-all"].waitForExistence(timeout: 10))
        sleep(1)
        screenshot("courrier-toutes-\(suffix)")
        tapWhenReady(app.buttons["tab-agenda"])
        XCTAssertTrue(app.buttons["newEventButton"].waitForExistence(timeout: 20))
        sleep(1)
        screenshot("agenda-\(suffix)")
        tapWhenReady(app.buttons["tab-chat"])
        XCTAssertTrue(app.buttons["chatSearchButton"].waitForExistence(timeout: 20))
        sleep(4)
        screenshot("liste-1-\(suffix)")
        for _ in 0..<4 { app.collectionViews.firstMatch.swipeUp() }
        sleep(1)
        screenshot("liste-2-\(suffix)")
        for _ in 0..<6 { app.collectionViews.firstMatch.swipeDown() }
        tapWhenReady(element(app, "chat-Camille Roy"))
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20))
        sleep(2)
        screenshot("fil-personne-\(suffix)")
        tapWhenReady(app.buttons["chatSettings"])
        XCTAssertTrue(app.buttons["chatNotify-all"].waitForExistence(timeout: 5))
        sleep(1)
        screenshot("notifications-\(suffix)")
        app.buttons["chatNotify-all"].tap()
        XCTAssertTrue(app.buttons["chatNotify-all"].waitForNonExistence(timeout: 5))
        back(app)
        let channel = element(app, "chat-general")
        for _ in 0..<4 where !channel.isHittable { app.collectionViews.firstMatch.swipeUp() }
        tapWhenReady(channel)
        XCTAssertTrue(element(app, "linkPreview-pv-text").waitForExistence(timeout: 20))
        sleep(2)
        screenshot("fil-liens-1-\(suffix)")
        app.swipeDown()
        sleep(1)
        screenshot("fil-liens-2-\(suffix)")
    }

    @MainActor func testCapturesLight() throws {
        XCTAssertTrue(MockServerControl.giveMeAChatPhoto())
        look(launchSignedIn("light"), "clair")
    }

    @MainActor func testCapturesDark() throws { look(launchSignedIn("dark"), "sombre") }

    @MainActor func testCapturesLargeText() throws {
        look(
            launchSignedIn("light", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]),
            "grand")
    }
}
