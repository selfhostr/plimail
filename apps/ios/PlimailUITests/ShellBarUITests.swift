import XCTest

/// The bar of Courrier / Agenda / Messagerie: it is there on the root of every tab, whatever was open in another one,
/// it comes back after a screen, a sheet or a list that got short, and it does not move with the keyboard. Runs
/// against `MockServer/server.mjs`, signed in by a pairing QR; the taps on a notification or a widget are played by
/// `-uiTestLinks`, and `-uiTestTraceBar` keeps every place the bar was drawn at.
final class ShellBarUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
    }

    @MainActor
    private func launchSignedIn() -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "3",
            "-uiTestLinks", "-uiTestTraceBar", "-agendaMode", "day",
            "-uiTestChat", "b1000000-0000-4000-8000-000000000001",  // general
            "-uiTestChat2", "b1000000-0000-4000-8000-000000000002",  // Camille Roy
            "-uiTestMail", "c1a20001-3b4c-4d5e-9f6a-7b8c9d0e1f2a",  // Dîner samedi ?
        ]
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
        XCTAssertTrue(app.staticTexts["Dîner samedi ?"].firstMatch.waitForExistence(timeout: 30))
        return app
    }

    /// What a tap on a notification or on the widget does (UITestLinks).
    private func openLink(_ name: String) {
        CFNotificationCenterPostNotification(
            CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName("plimail.uitest.\(name)" as CFString), nil, nil, true)
    }

    @MainActor
    private func tapWhenReady(_ element: XCUIElement, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 20), "\(element)", line: line)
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

    /// The bar is on screen, at the bottom of it, can be touched, and stays.
    @MainActor
    private func assertBar(_ app: XCUIApplication, _ why: String, line: UInt = #line) {
        let tab = app.buttons["tab-chat"]
        let shown = tab.waitForExistence(timeout: 5)
        if !shown { screenshot("sans-barre") }
        XCTAssertTrue(shown, "the bar is there: \(why)", line: line)
        usleep(900_000)
        XCTAssertTrue(tab.exists && tab.isHittable, "the bar stays: \(why)", line: line)
        let gap = app.frame.maxY - tab.frame.maxY
        XCTAssertTrue((0...50).contains(gap), "at the bottom of the screen (\(gap) pt from it): \(why)", line: line)
    }

    @MainActor
    private func assertNoBar(_ app: XCUIApplication, _ why: String, line: UInt = #line) {
        let tab = app.buttons["tab-chat"]
        for _ in 0..<10 where tab.exists { usleep(200_000) }
        usleep(700_000)
        XCTAssertFalse(tab.exists, "no bar: \(why)", line: line)
    }

    @MainActor
    private func trace(_ app: XCUIApplication) -> [String] {
        app.staticTexts["shellBarTrace"].label.split(separator: " ").map(String.init)
    }

    @MainActor
    private func openMail(_ app: XCUIApplication) {
        tapWhenReady(app.staticTexts["Dîner samedi ?"].firstMatch)
        XCTAssertTrue(app.buttons["backButton"].waitForExistence(timeout: 20))
    }

    @MainActor
    private func openThread(_ app: XCUIApplication, _ name: String = "general") {
        tapWhenReady(app.buttons["tab-chat"])
        tapWhenReady(app.descendants(matching: .any)["chat-\(name)"])
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20))
    }

    @MainActor
    private func leaveThread(_ app: XCUIApplication) {
        tapWhenReady(app.navigationBars.buttons.element(boundBy: 0))
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForNonExistence(timeout: 10))
    }

    @MainActor
    private func waitForThread(_ app: XCUIApplication, _ name: String, line: UInt = #line) {
        let title = app.staticTexts["chatThreadTitle"]
        for _ in 0..<40 where !(title.exists && title.label == name) { usleep(250_000) }
        XCTAssertEqual(title.label, name, line: line)
    }

    /// From the left edge towards the right: to the end, or a third of the way and let go.
    @MainActor
    private func swipeBack(_ app: XCUIApplication, to end: CGFloat) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.002, dy: 0.4))
        start.press(
            forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: end, dy: 0.4)),
            withVelocity: .slow, thenHoldForDuration: 0.3)
    }

    // MARK: A notification or a widget over a screen of another tab

    @MainActor
    func testAChatNotificationOverAnOpenMail() throws {
        let app = launchSignedIn()
        openMail(app)
        assertNoBar(app, "a mail is open")
        openLink("chat")
        waitForThread(app, "general")
        assertNoBar(app, "a conversation is open")
        XCTAssertEqual(trace(app).filter { $0 == "gone" }.count, 1, "the bar did not flash: \(trace(app))")
        leaveThread(app)
        XCTAssertTrue(app.staticTexts["chatTitle"].waitForExistence(timeout: 10))
        assertBar(app, "Messagerie's list, a mail still open in Courrier")
        screenshot("messagerie-apres-notification")
        // The mail is still where it was left, without the bar; back from it, the bar.
        app.buttons["tab-mail"].tap()
        XCTAssertTrue(app.buttons["backButton"].waitForExistence(timeout: 10))
        assertNoBar(app, "the mail is still open")
        app.buttons["backButton"].tap()
        assertBar(app, "back on Courrier's list")

        // The same, with Messagerie already opened once.
        openMail(app)
        let before = trace(app).filter { $0 == "gone" }.count
        openLink("chat2")
        waitForThread(app, "Camille Roy")
        assertNoBar(app, "another conversation is open")
        XCTAssertEqual(trace(app).filter { $0 == "gone" }.count, before, "the bar did not flash: \(trace(app))")
        leaveThread(app)
        assertBar(app, "Messagerie's list again")
    }

    /// The thread of a tapped notification can be there before the first read of the conversations: it is read all the same.
    @MainActor
    func testAConversationOpenedByANotificationIsRead() throws {
        let app = launchSignedIn()
        openLink("chat")
        waitForThread(app, "general")
        sleep(2)
        leaveThread(app)
        let row = app.descendants(matching: .any)["chat-general"]
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        sleep(1)
        XCTAssertFalse(row.label.contains("non lu"), row.label)
    }

    @MainActor
    func testAMailNotificationOverAnOpenConversation() throws {
        let app = launchSignedIn()
        openThread(app)
        openLink("mail")
        XCTAssertTrue(app.buttons["backButton"].waitForExistence(timeout: 20))
        assertNoBar(app, "a mail is open")
        app.buttons["backButton"].tap()
        XCTAssertTrue(app.staticTexts["mailTitle"].waitForExistence(timeout: 10))
        assertBar(app, "Courrier's list, a conversation still open in Messagerie")
    }

    @MainActor
    func testAReminderOverAnOpenMail() throws {
        let app = launchSignedIn()
        openMail(app)
        openLink("reminder")
        XCTAssertTrue(app.staticTexts["agendaTitle"].waitForExistence(timeout: 20))
        assertBar(app, "the agenda, a mail still open in Courrier")
    }

    @MainActor
    func testAWidgetOverAnOpenConversation() throws {
        let app = launchSignedIn()
        openThread(app)
        openLink("widget")
        XCTAssertTrue(app.staticTexts["agendaTitle"].waitForExistence(timeout: 20))
        assertBar(app, "the agenda, a conversation still open in Messagerie")
    }

    @MainActor
    func testAChatNotificationOverTheSearchAndTheSelection() throws {
        let app = launchSignedIn()
        app.staticTexts["Dîner samedi ?"].firstMatch.press(forDuration: 1)
        XCTAssertTrue(app.buttons["selectionDoneButton"].waitForExistence(timeout: 10))
        openLink("chat")
        waitForThread(app, "general")
        leaveThread(app)
        assertBar(app, "Messagerie's list, a selection under way in Courrier")
    }

    @MainActor
    func testAMailNotificationOverTheContacts() throws {
        let app = launchSignedIn()
        tapWhenReady(app.buttons["contactsButton"])
        XCTAssertTrue(app.buttons["contactsBack"].waitForExistence(timeout: 20))
        assertNoBar(app, "the contacts are open")
        openLink("mail")
        XCTAssertTrue(app.buttons["backButton"].waitForExistence(timeout: 20))
        assertNoBar(app, "a mail is open")
        app.buttons["backButton"].tap()
        usleep(800_000)
        if app.buttons["contactsBack"].exists { app.buttons["contactsBack"].tap() }
        XCTAssertTrue(app.staticTexts["mailTitle"].waitForExistence(timeout: 10))
        assertBar(app, "back on Courrier's list")
    }

    // MARK: Leaving a screen

    @MainActor
    func testANotificationReplacesTheConversation() throws {
        let app = launchSignedIn()
        openThread(app)
        for link in ["chat2", "chat", "chat2"] {
            openLink(link)
            waitForThread(app, link == "chat" ? "general" : "Camille Roy")
            assertNoBar(app, "a conversation took the place of another")
        }
        XCTAssertEqual(trace(app).filter { $0 == "gone" }.count, 1, "the bar did not flash: \(trace(app))")
        leaveThread(app)
        assertBar(app, "back on the list")
    }

    @MainActor
    func testACancelledSwipeBack() throws {
        let app = launchSignedIn()
        openThread(app)
        for _ in 0..<3 {
            swipeBack(app, to: 0.25)
            XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 5), "the conversation is still open")
            assertNoBar(app, "the swipe back was let go")
        }
        XCTAssertEqual(trace(app).filter { $0 == "gone" }.count, 1, "the bar did not flash: \(trace(app))")
        swipeBack(app, to: 0.95)
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForNonExistence(timeout: 10))
        assertBar(app, "swiped back to Messagerie's list")

        app.buttons["tab-mail"].tap()
        openMail(app)
        swipeBack(app, to: 0.25)
        assertNoBar(app, "the swipe back from the mail was let go")
        swipeBack(app, to: 0.95)
        assertBar(app, "swiped back to Courrier's list")
    }

    /// A picture in full screen and a sheet over the conversation: its bar stays away under them, then comes back.
    @MainActor
    func testScreensOverTheConversation() throws {
        let app = launchSignedIn()
        openThread(app)
        tapWhenReady(app.buttons["chatImage-plan-salle-b.png"])
        tapWhenReady(app.buttons["chatImageClose"])
        assertNoBar(app, "the picture was closed, the conversation is open")
        tapWhenReady(app.buttons["chatGifButton"])
        tapWhenReady(app.buttons["gif-bravo"])
        assertNoBar(app, "a GIF was sent")
        XCTAssertEqual(trace(app).filter { $0 == "gone" }.count, 1, "the bar did not flash: \(trace(app))")
        leaveThread(app)
        assertBar(app, "back on the list")
    }

    // MARK: Scrolling

    @MainActor
    func testTheContactsOfCourrierReadDown() throws {
        XCTAssertTrue(MockServerControl.addManyContacts())
        let app = launchSignedIn()
        tapWhenReady(app.buttons["contactsButton"])
        XCTAssertTrue(app.staticTexts["Voisin 01"].waitForExistence(timeout: 20), "the contacts are listed")
        usleep(900_000)
        for _ in 0..<2 { app.swipeUp(velocity: .slow) }
        screenshot("contacts-lus")
        tapWhenReady(app.buttons["contactsBack"])
        XCTAssertTrue(app.buttons["contactsBack"].waitForNonExistence(timeout: 10))
        XCTAssertTrue(app.buttons["contactsButton"].waitForExistence(timeout: 5), "with the search")
        assertBar(app, "Courrier's list after the contacts")
    }

    @MainActor
    private func readTheChatDown(_ app: XCUIApplication) {
        tapWhenReady(app.buttons["tab-chat"])
        XCTAssertTrue(app.descendants(matching: .any)["chat-salon-01"].waitForExistence(timeout: 20))
        usleep(900_000)
        for _ in 0..<2 { app.swipeUp(velocity: .slow) }
        assertNoBar(app, "the list is read down")
    }

    @MainActor
    func testAFoldedBarComesBackByScrollingUpAndAfterAScreen() throws {
        XCTAssertTrue(MockServerControl.addManyChatSalons())
        let app = launchSignedIn()
        readTheChatDown(app)
        app.swipeDown(velocity: .slow)
        assertBar(app, "the list is scrolled up")
        for _ in 0..<2 { app.swipeUp(velocity: .slow) }
        assertNoBar(app, "read down again")
        tapWhenReady(app.descendants(matching: .any)["chat-salon-12"])
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20))
        leaveThread(app)
        assertBar(app, "back from the conversation")
    }

    /// Read down and nothing else, to the end and against it: what is folded stays folded, whatever the list's length.
    @MainActor
    private func assertReadingDownNeverUnfolds(_ app: XCUIApplication, line: UInt = #line) {
        usleep(900_000)
        for _ in 0..<6 { app.swipeUp() }
        sleep(1)
        screenshot("fin-de-liste")
        let after = trace(app).drop { $0 != "gone" }.dropFirst()
        XCTAssertTrue(after.isEmpty, "the bar came back on its own: \(trace(app))", line: line)
    }

    /// A few mails more than the screen holds: the room the folding gives back is most of what there is to scroll.
    @MainActor
    func testTheEndOfAShortListDoesNotMoveTheBar() throws {
        XCTAssertTrue(MockServerControl.conversations(together: false), "one mail per row: the list is shorter")
        let app = launchSignedIn()
        assertReadingDownNeverUnfolds(app)
    }

    @MainActor
    func testTheEndOfALongListDoesNotMoveTheBar() throws {
        XCTAssertTrue(MockServerControl.addManyChatSalons())
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-chat"])
        XCTAssertTrue(app.descendants(matching: .any)["chat-salon-01"].waitForExistence(timeout: 20))
        assertReadingDownNeverUnfolds(app)
        app.swipeDown(velocity: .slow)
        assertBar(app, "the list is scrolled up")
    }

    /// The list gets short while the app is away: nothing is left to scroll up.
    @MainActor
    func testAFoldedBarComesBackWhenTheListGetsShort() throws {
        XCTAssertTrue(MockServerControl.addManyChatSalons())
        let app = launchSignedIn()
        readTheChatDown(app)
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(MockServerControl.removeManyChatSalons())
        sleep(2)
        app.activate()
        XCTAssertTrue(app.descendants(matching: .any)["chat-general"].waitForExistence(timeout: 20))
        assertBar(app, "the list is short")
    }

    /// The list is no longer there at all.
    @MainActor
    func testAFoldedBarComesBackWhenTheListGoes() throws {
        XCTAssertTrue(MockServerControl.addManyChatSalons())
        let app = launchSignedIn()
        readTheChatDown(app)
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(MockServerControl.leaveChatOrganisation())
        sleep(2)
        app.activate()
        XCTAssertTrue(app.staticTexts["Vous n'êtes dans aucune organisation."].waitForExistence(timeout: 20))
        assertBar(app, "no list on screen")
    }

    // MARK: The keyboard, the tabs, the lock

    /// The places above the one at the bottom of the screen: a place below it is the bar on its way out.
    private func raised(_ events: [String], from home: Int) -> [Int] { events.compactMap(Int.init).filter { $0 < home } }

    /// The software keyboard, really on screen: with a hardware one the simulator minimises it, and nothing would move.
    /// (`xcrun simctl spawn <id> defaults write com.apple.keyboard.preferences AutomaticMinimizationEnabled -bool NO`)
    @MainActor
    private func waitForKeyboard(_ app: XCUIApplication, line: UInt = #line) {
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 10), line: line)
        for _ in 0..<15 where keyboard.frame.minY > app.frame.maxY - 200 { usleep(200_000) }
        XCTAssertLessThan(keyboard.frame.minY, app.frame.maxY - 200, "the software keyboard is on screen", line: line)
    }

    @MainActor
    func testTheKeyboardDoesNotMoveTheBar() throws {
        let app = launchSignedIn()
        let home = try XCTUnwrap(trace(app).first.flatMap(Int.init))
        openThread(app)
        let field = app.textViews["chatField"].exists ? app.textViews["chatField"] : app.textFields["chatField"]
        tapWhenReady(field)
        waitForKeyboard(app)
        field.typeText("Bonjour")
        leaveThread(app)
        assertBar(app, "the conversation was left with the keyboard up")
        XCTAssertEqual(raised(trace(app), from: home), [], "it never moved up, leaving a conversation: \(trace(app))")

        // The profile's name, in a sheet over the bar.
        tapWhenReady(app.buttons["profileButton"])
        tapWhenReady(app.textFields["profileNameField"])
        waitForKeyboard(app)
        sleep(1)
        tapWhenReady(app.buttons["profileCloseButton"])
        assertBar(app, "the profile was closed with the keyboard up")
        XCTAssertEqual(raised(trace(app), from: home), [], "it never moved up, leaving the profile: \(trace(app))")

        // Courrier's search.
        app.buttons["tab-mail"].tap()
        tapWhenReady(app.buttons["searchButton"])
        waitForKeyboard(app)
        tapWhenReady(app.buttons["searchCancelButton"])
        assertBar(app, "the search was closed")
        XCTAssertEqual(raised(trace(app), from: home), [], "it never moved up, leaving the search: \(trace(app))")
    }

    @MainActor
    func testTheTabsAndTheBackgroundDoNotFlickerTheBar() throws {
        let app = launchSignedIn()
        for tab in ["agenda", "chat", "mail", "chat", "agenda", "mail"] {
            tapWhenReady(app.buttons["tab-\(tab)"])
            usleep(500_000)
        }
        XCUIDevice.shared.press(.home)
        sleep(2)
        app.activate()
        assertBar(app, "back from the background")
        XCTAssertEqual(trace(app).count, 1, "one place, never gone: \(trace(app))")
    }

    @MainActor
    func testTheLock() throws {
        let app = launchSignedIn()
        openThread(app)
        // The mock's account locks after a minute away.
        for round in 0..<2 {
            XCUIDevice.shared.press(.home)
            sleep(65)
            app.activate()
            XCTAssertTrue(app.staticTexts["lockTitle"].waitForExistence(timeout: 15))
            for digit in ["1", "2", "3", "4"] { tapWhenReady(app.buttons["key-\(digit)"]) }
            XCTAssertTrue(app.staticTexts["lockTitle"].waitForNonExistence(timeout: 10))
            if round == 0 {
                assertNoBar(app, "unlocked on the open conversation")
                leaveThread(app)
            }
            assertBar(app, "unlocked, on the list")
        }
        XCTAssertEqual(trace(app).filter { $0 == "gone" }.count, 1, "it left once, for the conversation: \(trace(app))")
    }
}
