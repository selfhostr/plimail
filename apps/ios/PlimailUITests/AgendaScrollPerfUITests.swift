import XCTest

/// The measure of the month view's scroll on a loaded account: the same scripted flicks, two years ahead. Skipped unless
/// asked for (`TEST_RUNNER_PLIMAIL_PERF=1`): run it alone, in Release, before and after a change to the view.
final class AgendaScrollPerfUITests: XCTestCase {
    override func setUpWithError() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["PLIMAIL_PERF"] == "1", "a measure, run on demand")
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
        XCTAssertTrue(MockServerControl.loadAgenda(2400))
    }

    @MainActor
    func testScrollingTwentyFourMonths() throws {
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
        tab.tap()
        let title = app.staticTexts["agendaTitle"]
        XCTAssertTrue(app.buttons["agendaToday"].waitForExistence(timeout: 30), "the month is on screen")
        sleep(3)

        let options = XCTMeasureOptions()
        options.iterationCount = 1
        options.invocationOptions = [.manuallyStart, .manuallyStop]
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75))
        let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
        measure(
            metrics: [XCTOSSignpostMetric.scrollingAndDecelerationMetric, XCTCPUMetric(application: app), XCTClockMetric()],
            options: options
        ) {
            if app.buttons["todayButton"].exists { app.buttons["todayButton"].tap() }
            sleep(3)
            startMeasuring()
            for _ in 0..<24 { from.press(forDuration: 0.02, thenDragTo: to, withVelocity: 600, thenHoldForDuration: 0) }
            stopMeasuring()
            sleep(2)
            print("PERF title after 24 flicks: \(title.label)")
        }
    }
}
