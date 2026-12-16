import XCTest

/// The bell of the agenda ("À traiter": the invitations and the reminders of the next 24 hours) and the reminders of
/// the event editor. Runs against `MockServer/server.mjs`, signed in by a pairing QR.
final class AgendaRemindersUITests: XCTestCase {
    private var mockURL: String {
        ProcessInfo.processInfo.environment["PLIMAIL_MOCK_URL"] ?? "http://localhost:8787"
    }

    override func setUp() {
        continueAfterFailure = false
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
    func testTheBellCountsTheInvitationsAndAnswersThem() throws {
        let app = launchOnTheAgenda()
        let bell = app.buttons["agendaInboxButton"]
        XCTAssertTrue(bell.waitForExistence(timeout: 15))
        let counted = NSPredicate(format: "value CONTAINS %@", "2 invitations")
        XCTAssertEqual(XCTWaiter().wait(for: [expectation(for: counted, evaluatedWith: bell)], timeout: 10), .completed)
        screenshot("agenda-cloche")
        bell.tap()

        XCTAssertTrue(app.staticTexts["Prochains rappels"].waitForExistence(timeout: 5))
        let rows = app.buttons.matching(identifier: "invitationRow")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(rows.count, 2)
        XCTAssertTrue(app.staticTexts["Sophie Bernard"].exists, "the organizer")
        XCTAssertTrue(app.staticTexts["Déjeuner d'équipe"].exists)
        sleep(1)
        screenshot("a-traiter")

        // Plus tard closes the choice and leaves the invitation open, without asking the server.
        rows.element(boundBy: 1).tap()
        let later = app.buttons["laterInvitationButton"]
        XCTAssertTrue(later.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["acceptInvitationButton"].exists)
        XCTAssertTrue(app.buttons["declineInvitationButton"].exists)
        screenshot("a-traiter-choix")
        later.tap()
        XCTAssertTrue(later.waitForDisappearance(timeout: 5))
        XCTAssertEqual(rows.count, 2)

        // Accepter answers and takes it off the list; the bell follows.
        rows.element(boundBy: 0).tap()
        let accept = app.buttons["acceptInvitationButton"]
        XCTAssertTrue(accept.waitForExistence(timeout: 5))
        accept.tap()
        XCTAssertTrue(accept.waitForDisappearance(timeout: 10))
        XCTAssertEqual(rows.count, 1)
        app.buttons["agendaInboxDoneButton"].tap()
        let one = NSPredicate(format: "value CONTAINS %@", "1 invitation en attente")
        XCTAssertEqual(XCTWaiter().wait(for: [expectation(for: one, evaluatedWith: bell)], timeout: 10), .completed)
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
