import XCTest

/// The months already read stay on screen, and the ones around them are read ahead: scrolling up then down again never
/// waits for the server, however slow it is. Runs against `MockServer/server.mjs`.
final class AgendaCacheUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
        XCTAssertTrue(MockServerControl.loadAgenda(2400, before: 500))
    }

    override func tearDown() { _ = MockServerControl.setSlow(ms: 0) }

    @MainActor
    func testMonthsScrolledAwayAreStillThereOnTheWayBack() throws {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-agendaMode", "month",
        ]
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        scan.tap()
        let tab = app.buttons["tab-agenda"]
        XCTAssertTrue(tab.waitForExistence(timeout: 45), "signed in")
        // Slower than all the scrolling back below: an event on screen was not asked for again.
        XCTAssertTrue(MockServerControl.setSlow(ms: 6000))
        tab.tap()
        let today = app.buttons["agendaToday"]
        XCTAssertTrue(today.waitForExistence(timeout: 30), "the month is on screen")
        let filled = expectation(for: NSPredicate(format: "value CONTAINS %@", "Rendez-vous"), evaluatedWith: today)
        wait(for: [filled], timeout: 30)
        let title = app.staticTexts["agendaTitle"]
        let first = title.label
        // The year before and the year after, one request each.
        sleep(15)

        let month = app.descendants(matching: .any).matching(identifier: "agendaMonth").firstMatch
        let upper = month.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25))
        let lower = month.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.65))
        for step in 1...5 {
            upper.press(forDuration: 0.02, thenDragTo: lower, withVelocity: 900, thenHoldForDuration: 0)
            XCTAssertGreaterThan(daysWithEvents(in: app), 10, "\(step) up, on \(title.label)")
        }
        XCTAssertNotEqual(title.label, first, "scrolled to earlier months")
        XCTAssertFalse(today.exists && today.isHittable, "today is off screen")
        for _ in 1...12 where !(today.exists && today.isHittable) {
            lower.press(forDuration: 0.02, thenDragTo: upper, withVelocity: 900, thenHoldForDuration: 0)
        }
        XCTAssertTrue(today.exists && today.isHittable, "back on today, from \(title.label)")
        XCTAssertTrue((today.value as? String ?? "").contains("Rendez-vous"), "its events never left")
        XCTAssertGreaterThan(daysWithEvents(in: app), 10)
    }

    /// Closed for good and opened again, the server slower than the test: the events are those the phone kept.
    @MainActor
    func testTheEventsAreThereAtTheNextLaunch() throws {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        let french = ["-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-agendaMode", "month"]
        app.launchArguments = ["-reset", "-qrPayload", pairing] + french
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        scan.tap()
        let tab = app.buttons["tab-agenda"]
        XCTAssertTrue(tab.waitForExistence(timeout: 45), "signed in")
        tab.tap()
        let today = app.buttons["agendaToday"]
        XCTAssertTrue(today.waitForExistence(timeout: 30), "the month is on screen")
        let filled = expectation(for: NSPredicate(format: "value CONTAINS %@", "Rendez-vous"), evaluatedWith: today)
        wait(for: [filled], timeout: 30)
        // Left as a person does, which writes the copy; back within the minute of the lock.
        XCUIDevice.shared.press(.home)
        sleep(3)
        app.terminate()

        XCTAssertTrue(MockServerControl.setSlow(ms: 60_000))
        let again = XCUIApplication()
        again.launchArguments = french
        again.launch()
        let agenda = again.buttons["tab-agenda"]
        XCTAssertTrue(agenda.waitForExistence(timeout: 30))
        agenda.tap()
        let kept = again.buttons["agendaToday"]
        XCTAssertTrue(kept.waitForExistence(timeout: 20))
        XCTAssertTrue((kept.value as? String ?? "").contains("Rendez-vous"), "there as the month appears")
        XCTAssertGreaterThan(daysWithEvents(in: again), 10)
        XCUIDevice.shared.press(.home)
        sleep(2)
        again.terminate()

        // Without a network: the same, and a line that says it may be old.
        let offline = XCUIApplication()
        offline.launchArguments = french + ["-offline", "YES"]
        offline.launch()
        XCTAssertTrue(agenda.waitForExistence(timeout: 30))
        agenda.tap()
        XCTAssertTrue(kept.waitForExistence(timeout: 20))
        XCTAssertTrue((kept.value as? String ?? "").contains("Rendez-vous"))
        XCTAssertTrue(offline.descendants(matching: .any)["agendaOffline"].waitForExistence(timeout: 5))
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = "agenda-hors-ligne"
        picture.lifetime = .keepAlways
        add(picture)
    }

    @MainActor
    private func daysWithEvents(in app: XCUIApplication) -> Int {
        app.buttons.matching(NSPredicate(format: "value CONTAINS %@", "Rendez-vous")).count
    }
}
