import XCTest

/// The agenda's views are reached by pinching, as on Calendar: closing the fingers goes Jour, 3 jours, Mois, Année,
/// opening them comes back, one step a gesture. Runs against `MockServer/server.mjs`, signed in by a pairing QR.
final class AgendaPinchUITests: XCTestCase {
    private var mockURL: String {
        ProcessInfo.processInfo.environment["PLIMAIL_MOCK_URL"] ?? "http://localhost:8787"
    }

    private static let chain = ["agendaDay", "agendaThreeDays", "agendaMonth", "agendaYear"]

    override func setUp() {
        continueAfterFailure = false
    }

    @MainActor
    func testPinchMovesAlongTheChainBothWays() throws {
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
        let shown = Self.chain.map { view($0, in: app) }
        XCTAssertTrue(shown.contains { $0.waitForExistence(timeout: 3) }, "an agenda view is on screen")
        for _ in 0..<3 where !view("agendaDay", in: app).exists {
            shown.first(where: \.exists)?.pinch(withScale: 2, velocity: 1)
            sleep(1)
        }
        XCTAssertTrue(view("agendaDay", in: app).waitForExistence(timeout: 5), "on the day")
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
