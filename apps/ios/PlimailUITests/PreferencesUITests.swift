import XCTest

/// The two preferences of the account the app follows: one mail per row (Regrouper les mails par conversation, off by
/// default) and the working hours of the agenda. Runs against `MockServer/server.mjs`, whose first inbox holds a
/// conversation of three mails ("Budget du projet Lac"), and compares what the app did with what the server holds.
final class PreferencesUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }
    private let oldest = "c1a20011-3b4c-4d5e-9f6a-7b8c9d0e1f2a"
    private let middle = "c1a20012-3b4c-4d5e-9f6a-7b8c9d0e1f2a"
    private let newest = "c1a20013-3b4c-4d5e-9f6a-7b8c9d0e1f2a"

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
            "-exposeWorkingHours",
        ]
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        scan.tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        XCTAssertTrue(app.staticTexts["Dîner samedi ?"].waitForExistence(timeout: 30))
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

    /// Scrolls until `element` can be touched (a list or a settings page longer than the screen).
    @MainActor
    private func reveal(_ element: XCUIElement, in app: XCUIApplication, checkingHittable: Bool = true) {
        // Hittable is not enough: at the bottom edge the tap lands on the tab bar or the compose button.
        let screen = app.windows.firstMatch.frame
        for _ in 0..<8 where !(element.exists && (screen.height * 0.2)...(screen.height * 0.7) ~= element.frame.midY && (!checkingHittable || element.isHittable)) {
            app.swipeUp()
        }
        XCTAssertTrue(element.waitForExistence(timeout: 15), "\(element) is on screen")
    }

    @MainActor
    private func openSettings(_ app: XCUIApplication) {
        let profile = app.buttons["profileButton"]
        XCTAssertTrue(profile.waitForExistence(timeout: 15))
        profile.tap()
        let settings = app.buttons["settingsButton"]
        XCTAssertTrue(settings.waitForExistence(timeout: 15))
        settings.tap()
    }

    /// The agenda tab, tapped until one of its views shows (a tap can be lost while the list still settles).
    @MainActor
    private func openAgenda(_ app: XCUIApplication) {
        let views = ["agendaDay", "agendaThreeDays", "agendaMonth", "agendaYear", "agendaList"]
            .map { app.descendants(matching: .any).matching(identifier: $0).firstMatch }
        let tab = app.buttons["tab-agenda"]
        // The agenda is kept alive under the other tabs, so its views (and its buttons) exist while Courrier is on
        // screen: the tab bar says which is shown.
        for _ in 0..<4 where !(tab.isSelected && views.contains(where: \.exists)) {
            XCTAssertTrue(tab.waitForExistence(timeout: 15))
            tab.tap()
            _ = views[0].waitForExistence(timeout: 6)
        }
        XCTAssertTrue(views.contains(where: \.exists), "an agenda view is on screen")
    }

    /// The rows that stand for a whole conversation (their count is part of the row's label).
    @MainActor
    private func conversationRows(_ app: XCUIApplication) -> XCUIElementQuery {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'mails dans la conversation'"))
    }

    @MainActor
    private func labelled(_ app: XCUIApplication, _ text: String) -> XCUIElementQuery {
        app.staticTexts.matching(NSPredicate(format: "label == %@", text))
    }

    private func waitForServer(_ what: String, timeout: TimeInterval = 40, _ done: ([String], [String: Any]) -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let state = MockServerControl.state(), done(state.inbox, state.prefs) { return true }
            sleep(1)
        }
        return false
    }

    /// The default: three mails of one conversation are three rows; archiving one leaves the other two, on the
    /// server as well as in the list.
    @MainActor
    func testOneMailPerRowArchivesOnlyThatMail() throws {
        let state = try XCTUnwrap(MockServerControl.state())
        XCTAssertEqual(state.prefs["groupByConversation"] as? Bool, false, "the server's default")
        let app = launchSignedIn()
        let first = app.staticTexts["Budget du projet Lac"]
        reveal(first, in: app)
        XCTAssertEqual(labelled(app, "Re: Budget du projet Lac").count, 2, "one row per mail")
        XCTAssertEqual(conversationRows(app).count, 0, "no conversation count")
        screenshot("liste-un-mail-par-ligne")

        first.tap()
        // The other two mails of the conversation, folded under the open one.
        let folded = app.buttons["foldedThread"]
        XCTAssertTrue(folded.waitForExistence(timeout: 20), "the conversation is folded under the mail")
        XCTAssertEqual(app.staticTexts.matching(identifier: "threadMessage").count, 0, "no thread strip on top")
        reveal(folded, in: app)
        folded.tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "foldedThreadMessage").firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "foldedThreadMessage").count, 2)
        screenshot("lecteur-conversation-repliee")
        app.buttons["archiveButton"].tap()

        XCTAssertTrue(app.staticTexts["listTitle"].waitForExistence(timeout: 15))
        XCTAssertTrue(first.waitForDisappearance(timeout: 10))
        // Once the toast is gone the server is told, and the list is read again.
        XCTAssertTrue(
            waitForServer("the archive") { inbox, _ in !inbox.contains(self.oldest) },
            "the archived mail left the inbox")
        sleep(3)
        let after = try XCTUnwrap(MockServerControl.state())
        XCTAssertTrue(after.inbox.contains(middle) && after.inbox.contains(newest), "the other two are still there")
        reveal(labelled(app, "Re: Budget du projet Lac").firstMatch, in: app)
        XCTAssertEqual(labelled(app, "Re: Budget du projet Lac").count, 2, "and still listed")
    }

    /// The same by a swipe's menu path of the selection: archiving a selected mail takes that mail only.
    @MainActor
    func testSelectingOneMailArchivesOnlyThatMail() throws {
        let app = launchSignedIn()
        let row = labelled(app, "Re: Budget du projet Lac").element(boundBy: 0)
        reveal(app.staticTexts["Budget du projet Lac"], in: app)
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        let target = app.staticTexts["Budget du projet Lac"]
        target.press(forDuration: 1.2)
        let archive = app.buttons["selectionArchive"]
        XCTAssertTrue(archive.waitForExistence(timeout: 5))
        archive.tap()
        XCTAssertTrue(
            waitForServer("the archive") { inbox, _ in !inbox.contains(self.oldest) }, "the selected mail left the inbox")
        sleep(3)
        let after = try XCTUnwrap(MockServerControl.state())
        XCTAssertTrue(after.inbox.contains(middle) && after.inbox.contains(newest), "the rest of the conversation stays")
    }

    /// The swipe's Archiver on one row takes that mail alone: the other two of the conversation stay on the server.
    @MainActor
    func testSwipingOneMailArchivesOnlyThatMail() throws {
        let app = launchSignedIn()
        let title = app.staticTexts["Budget du projet Lac"]
        sleep(2)  // the list is still settling after the sign-in
        // Hittability is not asked here: it throws while the list is still animating, and the frame band is enough.
        reveal(title, in: app, checkingHittable: false)
        // The whole row, not its title: the cell that holds it.
        let row = app.cells.containing(.staticText, identifier: "Budget du projet Lac").firstMatch
        XCTAssertTrue(row.exists, "the row is a cell")
        // A swipe can be lost while the list settles: the gesture is tried again (the button is what is asserted, not the try).
        let archive = app.buttons["Archiver"]
        // The last rows of the list sit under the floating Nouveau message button, which takes a swipe that starts on it:
        // the gesture starts at the right edge, past the button.
        for _ in 0..<4 where !archive.exists {
            row.coordinate(withNormalizedOffset: CGVector(dx: 0.985, dy: 0.5)).press(
                forDuration: 0.1, thenDragTo: row.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)),
                withVelocity: .slow, thenHoldForDuration: 0.5)
            _ = archive.waitForExistence(timeout: 3)
        }
        XCTAssertTrue(archive.exists, "the swipe shows Archiver")
        screenshot("balayage-un-mail")
        archive.tap()
        XCTAssertTrue(
            waitForServer("the archive") { inbox, _ in !inbox.contains(self.oldest) }, "the swiped mail left the inbox")
        sleep(3)
        let after = try XCTUnwrap(MockServerControl.state())
        XCTAssertTrue(after.inbox.contains(middle) && after.inbox.contains(newest), "the rest of the conversation stays")
    }

    /// Réglages writes the preference; grouped, a row is the conversation with its count, and archiving it takes
    /// every mail.
    @MainActor
    func testGroupingSettingWritesThePreferenceAndGroupsTheList() throws {
        let app = launchSignedIn()
        openSettings(app)
        let toggle = app.switches["groupByConversationToggle"]
        reveal(toggle, in: app)
        XCTAssertEqual(toggle.value as? String, "0", "off by default")
        screenshot("reglages-regrouper")
        toggle.tap()
        XCTAssertTrue(
            waitForServer("the preference", timeout: 15) { _, prefs in prefs["groupByConversation"] as? Bool == true },
            "written to the account")
        app.buttons["backButton"].tap()
        // Réglages was pushed in the profile sheet: closed too, back on the list.
        let done = app.buttons["profileCloseButton"]
        if done.waitForExistence(timeout: 5) { done.tap() }
        let conversation = conversationRows(app).element(boundBy: 0)
        XCTAssertTrue(conversation.waitForExistence(timeout: 30), "the list is read again, grouped")
        reveal(conversation, in: app)
        XCTAssertEqual(conversationRows(app).count, 1, "one row for the conversation")
        XCTAssertTrue(conversation.label.contains("3 mails dans la conversation"), conversation.label)
        screenshot("liste-groupee")
        let title = app.staticTexts["Budget du projet Lac"]
        reveal(title, in: app)
        title.tap()
        XCTAssertTrue(app.buttons["archiveButton"].waitForExistence(timeout: 15), "the conversation opens")
        app.buttons["archiveButton"].tap()
        XCTAssertTrue(
            waitForServer("the archive") { inbox, _ in !inbox.contains(self.oldest) && !inbox.contains(self.newest) },
            "grouped, the whole conversation goes")
    }

    /// Réglages › Agenda › Heures de travail writes the block, the grid tints what is outside it.
    @MainActor
    func testWorkingHoursAreWrittenAndShadeTheGrid() throws {
        let app = launchSignedIn()
        openAgenda(app)
        // The agenda opens on the view it was left on: the day, whatever an earlier test left.
        let day = app.descendants(matching: .any).matching(identifier: "agendaDay").firstMatch
        if app.descendants(matching: .any).matching(identifier: "agendaList").firstMatch.waitForExistence(timeout: 3) {
            app.buttons["agendaListButton"].tap()
        }
        // Zoomed in one step at a time, from wherever an earlier test left it (the year takes three pinches).
        for _ in 0..<5 where !day.exists {
            let other = ["agendaThreeDays", "agendaMonth", "agendaYear"]
                .map { app.descendants(matching: .any).matching(identifier: $0).firstMatch }
                .first { $0.exists }
            guard let other else { break }
            other.pinch(withScale: 2, velocity: 1)
            _ = day.waitForExistence(timeout: 2)
        }
        XCTAssertTrue(day.waitForExistence(timeout: 10), "on the day")
        let weekday = Calendar.current.component(.weekday, from: .now)
        let kind = (weekday == 1 || weekday == 7) ? "weekend" : "weekday"
        let shade = app.descendants(matching: .any).matching(identifier: "workingHoursShade-\(kind)").firstMatch
        XCTAssertTrue(shade.waitForExistence(timeout: 30), "the day is tinted")
        if kind == "weekday" { XCTAssertEqual(shade.value as? String, "8-18") }
        screenshot("agenda-heures-de-travail")
        // Three days: from Thursday or Friday the window takes in Saturday, tinted all day.
        let three = app.descendants(matching: .any).matching(identifier: "agendaThreeDays").firstMatch
        day.pinch(withScale: 0.5, velocity: -1)
        if three.waitForExistence(timeout: 8) {
            if [5, 6, 7, 1].contains(weekday) {
                let weekend = app.descendants(matching: .any).matching(identifier: "workingHoursShade-weekend").firstMatch
                XCTAssertTrue(weekend.waitForExistence(timeout: 10), "Saturday or Sunday is tinted all day")
            }
            screenshot("agenda-trois-jours-week-end")
            three.pinch(withScale: 2, velocity: 1)
            _ = day.waitForExistence(timeout: 8)
        }

        app.buttons["tab-mail"].tap()
        openSettings(app)
        let row = app.buttons["workingHoursRow"]
        reveal(row, in: app)
        row.tap()
        let start = app.buttons["workingHoursStart"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        let nine = app.buttons["09:00"]
        for _ in 0..<3 where !nine.exists {
            start.tap()
            _ = nine.waitForExistence(timeout: 4)
        }
        XCTAssertTrue(nine.exists)
        nine.tap()
        XCTAssertTrue(
            waitForServer("the hours", timeout: 15) { _, prefs in
                (prefs["workingHours"] as? [String: Int]) == ["start": 9, "end": 18]
            }, "Début written as one block")
        // The end cannot go under the start: the choices begin one hour after it.
        let end = app.buttons["workingHoursEnd"]
        for _ in 0..<3 where !app.buttons["10:00"].exists {
            end.tap()
            _ = app.buttons["10:00"].waitForExistence(timeout: 4)
        }
        XCTAssertTrue(app.buttons["10:00"].exists, "the end's choices begin one hour after the start")
        XCTAssertFalse(app.buttons["09:00"].exists, "nothing at or before the start")
        app.buttons["17:00"].tap()
        XCTAssertTrue(
            waitForServer("the hours", timeout: 15) { _, prefs in
                (prefs["workingHours"] as? [String: Int]) == ["start": 9, "end": 17]
            })
        screenshot("reglages-heures-de-travail")

        app.navigationBars.buttons.element(boundBy: 0).tap()
        // Réglages was opened from the profile sheet, which is what its back button returns to: closed, the tab bar is
        // back under the finger.
        let agendaTab = app.buttons["tab-agenda"]
        let back = app.buttons["backButton"]
        XCTAssertTrue(back.waitForExistence(timeout: 10))
        back.tap()
        let close = app.buttons["Fermer"]
        XCTAssertTrue(close.waitForExistence(timeout: 10), "the profile sheet shows again")
        close.tap()
        let shown = NSPredicate { _, _ in agendaTab.exists && agendaTab.isHittable }
        XCTAssertEqual(
            XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: shown, object: nil)], timeout: 10), .completed,
            "back on the mail list, the tab bar shows")
        openAgenda(app)
        // The pinch back in from the three days landed on the middle column: from Thursday or Friday that is Saturday,
        // whose tint is the weekend's whatever the hours. Back on today, the weekday's tint is the one on screen.
        let backToToday = app.buttons["todayButton"]
        if backToToday.isHittable { backToToday.tap() }
        if kind == "weekday" {
            let changed = app.descendants(matching: .any).matching(
                NSPredicate(format: "identifier == 'workingHoursShade-weekday' AND value == '9-17'")
            ).firstMatch
            XCTAssertTrue(changed.waitForExistence(timeout: 15), "the grid follows the new hours")
        }
    }

    /// Réglages › Agenda › Rappel par défaut: an hour when the user never chose, written as a number of minutes.
    @MainActor
    func testDefaultReminderIsAnHourAndIsWritten() throws {
        let app = launchSignedIn()
        openSettings(app)
        let row = app.buttons["defaultReminderRow"]
        reveal(row, in: app)
        XCTAssertTrue(row.label.contains("1 h avant"), "the default shown is an hour: \(row.label)")
        row.tap()
        let picker = app.buttons["defaultReminderPicker"]
        XCTAssertTrue(picker.waitForExistence(timeout: 10))
        XCTAssertEqual(picker.value as? String, "1 h avant")
        let choice = app.buttons["15 min avant"]
        for _ in 0..<3 where !choice.exists {
            picker.tap()
            _ = choice.waitForExistence(timeout: 4)
        }
        XCTAssertTrue(choice.exists)
        XCTAssertTrue(app.buttons["Aucun"].exists, "0 turns it off")
        XCTAssertTrue(app.buttons["1 jour avant"].exists)
        choice.tap()
        XCTAssertTrue(
            waitForServer("the reminder", timeout: 15) { _, prefs in prefs["eventReminderMinutes"] as? Int == 15 },
            "written as minutes")
        XCTAssertEqual(picker.value as? String, "15 min avant")
        screenshot("reglages-rappel-par-defaut")
    }
}
