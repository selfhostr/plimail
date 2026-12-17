import XCTest

/// The bell of the agenda ("À traiter": the invitations and the reminders of the next 24 hours) and the reminders of
/// the event editor. Runs against `MockServer/server.mjs`, signed in by a pairing QR.
final class AgendaRemindersUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        // The mock's state as at launch: what an earlier test answered or imported is not this one's.
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
    }

    @MainActor
    private func launchOnTheAgenda() -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10",
        ]
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        scan.tap()
        let agendaTab = app.buttons["tab-agenda"]
        XCTAssertTrue(agendaTab.waitForExistence(timeout: 45), "signed in")
        agendaTab.tap()
        // The reminders may ask for the permission to notify on the first launch.
        addUIInterruptionMonitor(withDescription: "notifications") { alert in
            for title in ["Autoriser", "Allow"] where alert.buttons[title].exists {
                alert.buttons[title].tap()
                return true
            }
            return false
        }
        return app
    }

    @MainActor
    private func wait(for element: XCUIElement, value: String, timeout: TimeInterval = 10) -> Bool {
        let predicate = NSPredicate(format: "value == %@", value)
        return XCTWaiter().wait(for: [expectation(for: predicate, evaluatedWith: element)], timeout: timeout) == .completed
    }

    /// The tab's badge counts what the bell counts, the invitations, and nothing else: the fixtures' events of today
    /// are not on it.
    @MainActor
    func testTheBellCountsTheInvitationsAndAnswersThem() throws {
        XCTAssertTrue(MockServerControl.setAgenda(reminders: 0), "no reminder in the next 24 hours")
        let app = launchOnTheAgenda()
        let bell = app.buttons["agendaInboxButton"]
        let tab = app.buttons["tab-agenda"]
        XCTAssertTrue(bell.waitForExistence(timeout: 15))
        XCTAssertTrue(wait(for: bell, value: "2 invitations en attente"), String(describing: bell.value))
        XCTAssertTrue(wait(for: tab, value: "2"), "the tab counts the invitations only: \(String(describing: tab.value))")
        screenshot("agenda-cloche")
        bell.tap()

        // Each invitation on its card, its three answers on it.
        let cards = app.descendants(matching: .any).matching(identifier: "invitationCard")
        XCTAssertTrue(cards.firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(cards.count, 2)
        XCTAssertEqual(app.buttons.matching(identifier: "acceptInvitationButton").count, 2)
        XCTAssertEqual(app.buttons.matching(identifier: "declineInvitationButton").count, 2)
        XCTAssertTrue(app.staticTexts["Sophie Bernard"].exists, "the organizer")
        XCTAssertTrue(app.staticTexts["Déjeuner d'équipe"].exists)
        sleep(1)
        screenshot("a-traiter")

        // Plus tard closes the sheet and leaves the invitation open, without asking the server.
        app.buttons.matching(identifier: "laterInvitationButton").element(boundBy: 1).tap()
        XCTAssertTrue(cards.firstMatch.waitForDisappearance(timeout: 5))
        XCTAssertTrue(wait(for: bell, value: "2 invitations en attente"))
        bell.tap()
        XCTAssertTrue(cards.firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(cards.count, 2)

        // Accepter answers and takes it off the list; the bell and the tab follow.
        app.buttons.matching(identifier: "acceptInvitationButton").element(boundBy: 0).tap()
        let one = app.buttons.matching(identifier: "acceptInvitationButton")
        XCTAssertEqual(XCTWaiter().wait(for: [expectation(for: NSPredicate(format: "count == 1"), evaluatedWith: one)], timeout: 10), .completed)
        XCTAssertEqual(cards.count, 1)
        app.buttons["agendaInboxDoneButton"].tap()
        XCTAssertTrue(wait(for: bell, value: "1 invitation en attente"))
        XCTAssertTrue(wait(for: tab, value: "1"))

        // The last one answered: no badge, and a quiet sheet.
        bell.tap()
        app.buttons.matching(identifier: "declineInvitationButton").element(boundBy: 0).tap()
        XCTAssertTrue(cards.firstMatch.waitForDisappearance(timeout: 10))
        // Nothing left to process: the sheet closes by itself.
        XCTAssertTrue(app.buttons["agendaInboxDoneButton"].waitForDisappearance(timeout: 10))
        let none = NSPredicate(format: "value == nil OR value == ''")
        XCTAssertEqual(
            XCTWaiter().wait(for: [expectation(for: none, evaluatedWith: tab)], timeout: 10), .completed,
            "no badge once nothing waits")
        XCTAssertTrue(bell.waitForDisappearance(timeout: 10), "no bell once neither an invitation nor a reminder waits")
    }

    /// The bell also opens the reminders of the next 24 hours: with no invitation it stays while one is due.
    @MainActor
    func testTheBellStaysForTheRemindersAlone() throws {
        XCTAssertTrue(MockServerControl.setAgenda(invitations: 0, reminders: 2))
        let app = launchOnTheAgenda()
        let bell = app.buttons["agendaInboxButton"]
        XCTAssertTrue(bell.waitForExistence(timeout: 15), "no invitation, two reminders: the bell shows")
        XCTAssertTrue(wait(for: bell, value: ""), "nothing to count on it: \(String(describing: bell.value))")
        bell.tap()
        XCTAssertTrue(app.buttons["upcomingReminderRow"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(app.buttons.matching(identifier: "upcomingReminderRow").count, 2)
        XCTAssertFalse(app.descendants(matching: .any)["invitationCard"].exists)
        screenshot("a-traiter-rappels")
        app.buttons["agendaInboxDoneButton"].tap()
    }

    /// Neither an invitation nor a reminder: no bell.
    @MainActor
    func testNoBellWithNothingToProcess() throws {
        XCTAssertTrue(MockServerControl.setAgenda(invitations: 0, reminders: 0))
        let app = launchOnTheAgenda()
        XCTAssertTrue(app.buttons["agendaCalendarsButton"].waitForExistence(timeout: 15))
        sleep(3)
        XCTAssertFalse(app.buttons["agendaInboxButton"].exists)
    }

    /// From the Planning, "À traiter" stays open while invitations remain after an answer, and closes of itself
    /// only once nothing is left to process.
    @MainActor
    func testInboxStaysOpenInThePlanningWhileItemsRemain() throws {
        XCTAssertTrue(MockServerControl.setAgenda(reminders: 0))
        let app = launchOnTheAgenda()
        let list = app.buttons["agendaListButton"]
        XCTAssertTrue(list.waitForExistence(timeout: 15))
        let planning = app.descendants(matching: .any)["agendaList"]
        // A tap that lands while the agenda loads, or under the notification permission's alert, is lost: once more,
        // never when the Planning already opened (the button toggles).
        for _ in 0..<3 where !planning.exists {
            list.tap()
            _ = planning.waitForExistence(timeout: 6)
        }
        XCTAssertTrue(planning.exists, "the Planning")
        let bell = app.buttons["agendaInboxButton"]
        XCTAssertTrue(bell.waitForExistence(timeout: 15))
        bell.tap()
        let cards = app.descendants(matching: .any).matching(identifier: "invitationCard")
        XCTAssertTrue(cards.firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(cards.count, 2)

        app.buttons.matching(identifier: "acceptInvitationButton").element(boundBy: 0).tap()
        XCTAssertEqual(
            XCTWaiter().wait(for: [expectation(for: NSPredicate(format: "count == 1"), evaluatedWith: cards)], timeout: 10),
            .completed)
        // The Planning reloads behind the sheet: it must not take the sheet away.
        sleep(4)
        XCTAssertTrue(app.buttons["agendaInboxDoneButton"].exists, "the sheet is still open")
        XCTAssertEqual(cards.count, 1, "the second invitation is still there to answer")

        app.buttons.matching(identifier: "declineInvitationButton").element(boundBy: 0).tap()
        XCTAssertTrue(app.buttons["agendaInboxDoneButton"].waitForDisappearance(timeout: 10), "nothing left: it closes")
    }

    @MainActor
    func testTheEditorHoldsSeveralReminders() throws {
        let app = launchOnTheAgenda()
        let newEvent = app.buttons["newEventButton"]
        XCTAssertTrue(newEvent.waitForExistence(timeout: 15))
        sleep(2)
        newEvent.tap()

        // The first calendar's default reminder (15 min), then two more from the menu.
        let reminderRows = app.descendants(matching: .any).matching(identifier: "reminderRow")
        XCTAssertTrue(reminderRows.firstMatch.waitForExistence(timeout: 10), "the calendar's default")
        XCTAssertTrue(app.staticTexts["15 min avant"].exists)
        let add = app.buttons["addReminderMenu"]
        for choice in ["2 h avant", "2 jours avant"] {
            add.tap()
            let item = app.buttons[choice]
            XCTAssertTrue(item.waitForExistence(timeout: 5), choice)
            item.tap()
            XCTAssertTrue(app.staticTexts[choice].waitForExistence(timeout: 5))
        }
        XCTAssertEqual(reminderRows.count, 3)
        app.textFields["eventTitleField"].tap()
        app.textFields["eventTitleField"].typeText("Rappels")
        app.swipeUp()
        sleep(1)
        screenshot("editeur-rappels")

        // A cross takes one off.
        app.buttons.matching(identifier: "removeReminderButton").element(boundBy: 0).tap()
        XCTAssertFalse(app.staticTexts["2 jours avant"].waitForExistence(timeout: 2))
        XCTAssertEqual(reminderRows.count, 2)

        // All day: the day itself and the days before, at a time.
        app.switches["eventAllDayToggle"].tap()
        add.tap()
        XCTAssertTrue(app.buttons["La veille à 09:00"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Le jour même à 09:00"].exists)
        screenshot("editeur-rappels-journee")
        app.buttons["La veille à 09:00"].tap()
        let save = app.buttons["saveEventButton"]
        save.tap()
        XCTAssertTrue(save.waitForDisappearance(timeout: 10))
    }

    @MainActor
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
