import XCTest

/// The agenda's views are reached by pinching, as on Calendar: closing the fingers goes Jour, 3 jours, Mois, Année,
/// opening them comes back, one step a gesture. Runs against `MockServer/server.mjs`, signed in by a pairing QR.
final class AgendaPinchUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    private static let chain = ["agendaDay", "agendaThreeDays", "agendaMonth", "agendaYear"]

    override func setUp() {
        continueAfterFailure = false
        // The mock's state as at launch: what an earlier test answered or imported is not this one's.
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
    }

    /// Signed in by the pairing QR, on the agenda's day view.
    @MainActor
    private func launchOnTheDay() -> XCUIApplication {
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
        // The agenda opens on the view it was left on (the day, the first time): opening the fingers reaches the day.
        if view("agendaList", in: app).waitForExistence(timeout: 2) { app.buttons["agendaListButton"].tap() }
        let shown = Self.chain.map { view($0, in: app) }
        XCTAssertTrue(shown.contains { $0.waitForExistence(timeout: 3) }, "an agenda view is on screen")
        for _ in 0..<3 where !view("agendaDay", in: app).exists {
            shown.first(where: \.exists)?.pinch(withScale: 2, velocity: 1)
            sleep(1)
        }
        XCTAssertTrue(view("agendaDay", in: app).waitForExistence(timeout: 5), "on the day")
        return app
    }

    @MainActor
    func testPinchMovesAlongTheChainBothWays() throws {
        let app = launchOnTheDay()
        XCTAssertFalse(app.descendants(matching: .any)["agendaModePicker"].exists, "no picker any more")

        // Out, one step a pinch, up to the year; one more does nothing.
        for (from, to) in zip(Self.chain, Self.chain.dropFirst()) {
            view(from, in: app).pinch(withScale: 0.5, velocity: -1)
            XCTAssertTrue(view(to, in: app).waitForExistence(timeout: 5), "\(from) to \(to)")
            XCTAssertTrue(view(from, in: app).waitForDisappearance(timeout: 5), "\(from) has gone")
        }
        let thisYear = String(Calendar.current.component(.year, from: .now))
        let janvier = app.buttons["Janvier \(thisYear)"]
        XCTAssertTrue(janvier.waitForExistence(timeout: 5) && janvier.isHittable, "the year opens on its own months")
        screenshot("agenda-annee")
        let top = janvier.frame.minY
        view("agendaYear", in: app).pinch(withScale: 0.5, velocity: -1)
        sleep(1)
        XCTAssertTrue(view("agendaYear", in: app).exists, "the year is the end of the chain")
        XCTAssertEqual(janvier.frame.minY, top, accuracy: 2, "a pinch does not scroll")

        // In, back down to the day.
        for (from, to) in zip(Self.chain.reversed(), Self.chain.reversed().dropFirst()) {
            view(from, in: app).pinch(withScale: 2, velocity: 1)
            XCTAssertTrue(view(to, in: app).waitForExistence(timeout: 5), "\(from) to \(to)")
            XCTAssertTrue(view(from, in: app).waitForDisappearance(timeout: 5), "\(from) has gone")
        }

        // A tap on a small month of the year opens that month.
        for from in Self.chain.dropLast() {
            view(from, in: app).pinch(withScale: 0.5, velocity: -1)
        }
        XCTAssertTrue(view("agendaYear", in: app).waitForExistence(timeout: 5))
        let march = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Mars")).firstMatch
        XCTAssertTrue(march.waitForExistence(timeout: 5))
        march.tap()
        XCTAssertTrue(view("agendaMonth", in: app).waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["agendaTitle"].label.hasPrefix("Mars"), app.staticTexts["agendaTitle"].label)
    }

    /// The year view opens on the year of the month on screen, whichever it is, and the today button comes back to
    /// this year from far away: the months on screen are those of the year in the title.
    @MainActor
    func testYearViewShowsTheYearOfItsTitle() throws {
        let app = launchOnTheDay()
        for from in Self.chain.dropLast() {
            view(from, in: app).pinch(withScale: 0.5, velocity: -1)
            XCTAssertTrue(view(from, in: app).waitForDisappearance(timeout: 5), "\(from) has gone")
        }
        let year = view("agendaYear", in: app)
        XCTAssertTrue(year.waitForExistence(timeout: 5))
        let title = app.staticTexts["agendaTitle"]
        let thisYear = String(Calendar.current.component(.year, from: .now))

        for _ in 0..<4 { year.swipeUp() }
        sleep(1)
        let later = title.label
        XCTAssertGreaterThan(Int(later) ?? 0, Int(thisYear) ?? 0, "scrolled to a later year")
        screenshot("agenda-annee-plus-loin")
        // A month of that year, then out again.
        let month = app.buttons.matching(NSPredicate(format: "label ENDSWITH %@", " " + later))
            .allElementsBoundByIndex.first(where: \.isHittable)
        try XCTUnwrap(month, "a month of \(later) is on screen").tap()
        XCTAssertTrue(view("agendaMonth", in: app).waitForExistence(timeout: 5))
        XCTAssertTrue(year.waitForDisappearance(timeout: 5))
        XCTAssertTrue(title.label.hasSuffix(later), title.label)
        view("agendaMonth", in: app).pinch(withScale: 0.5, velocity: -1)
        XCTAssertTrue(year.waitForExistence(timeout: 5))
        let january = app.buttons["Janvier \(later)"]
        XCTAssertTrue(january.waitForExistence(timeout: 5) && january.isHittable, "back on \(later)")
        XCTAssertEqual(title.label, later)
        screenshot("agenda-annee-retour")

        app.buttons["todayButton"].tap()
        sleep(1)
        let now = app.buttons["Janvier \(thisYear)"]
        XCTAssertTrue(now.waitForExistence(timeout: 5) && now.isHittable, "today is back on \(thisYear)")
        XCTAssertEqual(title.label, thisYear)
        screenshot("agenda-annee-aujourdhui")
    }

    /// The list ("Planning") comes and goes with its button, and a pinch on it goes back to the grid it came from.
    @MainActor
    func testListOpensFromTheHeaderAndPinchesBack() throws {
        let app = launchOnTheDay()
        // The chosen day's disc, on a day of two digits, then back to today.
        app.buttons["weekDay-4"].tap()
        sleep(1)
        screenshot("agenda-jour-vendredi")
        // "Aujourd'hui" shows only while today is off screen: not when the fourth day is today.
        let today = app.buttons["todayButton"]
        if today.waitForExistence(timeout: 2) {
            today.tap()
            XCTAssertTrue(today.waitForDisappearance(timeout: 5), "back on today, the button goes")
        }
        sleep(1)
        screenshot("agenda-jour")
        // The day ends at 24:00: scrolled to the end, the last hour sits just above the bar.
        let day = view("agendaDay", in: app)
        for _ in 0..<4 { day.swipeUp(velocity: .fast) }
        sleep(1)
        screenshot("agenda-jour-fin")
        day.pinch(withScale: 0.5, velocity: -1)
        let three = view("agendaThreeDays", in: app)
        XCTAssertTrue(three.waitForExistence(timeout: 5))
        sleep(1)
        screenshot("agenda-3jours")
        for _ in 0..<4 { three.swipeUp(velocity: .fast) }
        sleep(1)
        screenshot("agenda-3jours-fin")
        // Days before, with a weekend's wash.
        three.swipeRight()
        sleep(1)
        screenshot("agenda-3jours-weekend")
        three.pinch(withScale: 0.5, velocity: -1)
        XCTAssertTrue(view("agendaMonth", in: app).waitForExistence(timeout: 5))
        sleep(1)
        screenshot("agenda-mois")

        let listButton = app.buttons["agendaListButton"]
        listButton.tap()
        let list = view("agendaList", in: app)
        XCTAssertTrue(list.waitForExistence(timeout: 5), "the list is on screen")
        XCTAssertTrue(view("agendaMonth", in: app).waitForDisappearance(timeout: 5))
        XCTAssertTrue(listButton.isSelected, "the button shows the list is on")
        XCTAssertTrue(app.staticTexts["Aujourd'hui"].waitForExistence(timeout: 5), "today's heading")
        XCTAssertTrue(app.staticTexts["demain"].exists, "tomorrow's tag")
        XCTAssertGreaterThanOrEqual(
            app.buttons.matching(identifier: "planningBar").count, 7, "the week's seven bars")
        let row = app.buttons.matching(NSPredicate(format: "label == %@", "Revue du trimestre")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5), "one row per event, read as one element")
        XCTAssertTrue(row.value as? String ?? "" != "", "the row reads its time")
        screenshot("agenda-liste")

        // A row opens the event, and its editor has the composer's buttons.
        row.tap()
        let edit = app.buttons["editEventButton"]
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        edit.tap()
        let save = app.buttons["saveEventButton"]
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        XCTAssertEqual(save.label, "Enregistrer")
        XCTAssertTrue(save.isEnabled)
        XCTAssertTrue(app.textFields["eventTitleField"].exists)
        app.buttons["eventStartDate"].tap()
        sleep(1)
        screenshot("agenda-editeur")
        app.buttons["cancelEventButton"].tap()
        XCTAssertTrue(save.waitForDisappearance(timeout: 5))

        // A pinch on the list goes back to the month it was opened from.
        list.pinch(withScale: 2, velocity: 1)
        XCTAssertTrue(view("agendaMonth", in: app).waitForExistence(timeout: 5), "back to the month")
        XCTAssertFalse(listButton.isSelected)
        // And the button both ways.
        listButton.tap()
        XCTAssertTrue(list.waitForExistence(timeout: 5))
        listButton.tap()
        XCTAssertTrue(view("agendaMonth", in: app).waitForExistence(timeout: 5))

        // A new event: the check stays off until it has a title.
        app.buttons["newEventButton"].tap()
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        XCTAssertEqual(save.label, "Ajouter")
        XCTAssertFalse(save.isEnabled, "no title yet")
        let title = app.textFields["eventTitleField"]
        title.tap()
        title.typeText("Café avec Léa")
        XCTAssertTrue(save.isEnabled)
        screenshot("agenda-nouvel-evenement")
        save.tap()
        XCTAssertTrue(app.staticTexts["toastText"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["toastText"].label, "Événement ajouté")

        // The contact editor: the same bar. The toast sits over the "+" until it goes.
        XCTAssertTrue(app.staticTexts["toastText"].waitForDisappearance(timeout: 20))
        app.buttons["tab-mail"].tap()
        let contactsButton = app.buttons["contactsButton"]
        XCTAssertTrue(contactsButton.waitForExistence(timeout: 15))
        contactsButton.tap()
        let newContact = app.buttons["newContactButton"]
        XCTAssertTrue(newContact.waitForExistence(timeout: 15))
        newContact.tap()
        let saveContact = app.buttons["saveContactButton"]
        XCTAssertTrue(saveContact.waitForExistence(timeout: 5))
        XCTAssertFalse(saveContact.isEnabled, "nothing to save yet")
        let name = app.textFields["contactNameField"]
        name.tap()
        name.typeText("Léa Martin")
        XCTAssertTrue(saveContact.isEnabled)
        screenshot("contact-editeur")
        app.buttons["cancelContactButton"].tap()
        XCTAssertTrue(saveContact.waitForDisappearance(timeout: 5))
    }

    private func view(_ identifier: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    @MainActor
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
