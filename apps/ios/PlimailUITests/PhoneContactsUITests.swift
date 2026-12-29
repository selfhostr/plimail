import XCTest

/// Réglages › Contacts › « Afficher mes contacts dans le téléphone », with a stand-in for iOS's own question
/// (`-fakePhoneContacts`), against `MockServer/server.mjs`, which has two address books.
final class PhoneContactsUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
    }

    @MainActor
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor
    private func tapWhenReady(_ element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: 20), "\(element)")
        for _ in 0..<20 where !element.isHittable { usleep(300_000) }
        element.tap()
    }

    @MainActor
    private func waitForValue(_ value: String, of element: XCUIElement) -> Bool {
        let expectation = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", value), object: element)
        return XCTWaiter().wait(for: [expectation], timeout: 20) == .completed
    }

    /// Signed in, on the settings, with the switch in sight; nil when the build has no such setting.
    @MainActor
    private func openSetting(_ app: XCUIApplication, extra: [String] = []) -> XCUIElement? {
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments = ["-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing] + extra
        app.launch()
        addUIInterruptionMonitor(withDescription: "system questions") { alert in
            for title in ["Autoriser", "Allow", "Activer", "Enable", "Plus tard", "Not Now", "Pas maintenant"]
            where alert.buttons[title].exists {
                alert.buttons[title].tap()
                return true
            }
            return false
        }
        tapWhenReady(app.buttons["scanQRButton"])
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        tapWhenReady(app.buttons["profileButton"].firstMatch)
        tapWhenReady(app.buttons["settingsButton"])
        let toggle = app.switches["phoneContactsToggle"]
        let screen = app.windows.firstMatch.frame
        XCTAssertTrue(app.staticTexts["Réglages"].firstMatch.waitForExistence(timeout: 20))
        for _ in 0..<8 where !(toggle.exists && toggle.isHittable && toggle.frame.midY < screen.height * 0.6) { app.swipeUp() }
        return toggle.exists ? toggle : nil
    }

    @MainActor
    func testTheContactsAreOffByDefaultThenEachBookCanBeLeftOut() throws {
        let app = XCUIApplication()
        let toggle = try XCTUnwrap(openSetting(app, extra: ["-fakePhoneContacts"]))
        XCTAssertTrue(waitForValue("0", of: toggle), "off by default")
        let clients = app.switches["phoneBook-ab000001-0000-4000-8000-000000000001"]
        XCTAssertFalse(clients.exists, "no book before it is on")
        screenshot("contacts-telephone-desactive")

        toggle.tap()
        XCTAssertTrue(waitForValue("1", of: toggle))
        XCTAssertTrue(clients.waitForExistence(timeout: 20), "the books are listed")
        XCTAssertTrue(waitForValue("1", of: clients), "every book by default")
        screenshot("contacts-telephone-active")
        clients.tap()
        XCTAssertTrue(waitForValue("0", of: clients))

        toggle.tap()
        XCTAssertTrue(waitForValue("0", of: toggle))
        XCTAssertTrue(clients.waitForNonExistence(timeout: 10))
    }

    /// The real thing, in the simulator's own Contacts. Skipped in a build without the App Group, which has no such setting.
    @MainActor
    func testThePhonesContactsFollowPlimailThenForgetIt() throws {
        let app = XCUIApplication()
        guard let toggle = openSetting(app) else { throw XCTSkip("built without PLIMAIL_USE_APP_GROUP = YES") }
        toggle.tap()
        // iOS's own question, whoever shows it.
        let system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        sleep(5)
        for title in ["Autoriser", "Activer", "Allow", "Enable", "OK"] {
            for place in [system, app] where place.buttons[title].exists && place.buttons[title].isHittable { place.buttons[title].tap() }
        }
        XCTAssertTrue(waitForValue("1", of: toggle))
        let contacts = XCUIApplication(bundleIdentifier: "com.apple.MobileAddressBook")
        /// Reads the list from its top to its end: only what is near the screen exists.
        func listed(_ name: String) -> Bool {
            contacts.terminate()
            contacts.launch()
            _ = contacts.staticTexts["John Appleseed"].firstMatch.waitForExistence(timeout: 15)
            for _ in 0..<4 {
                if contacts.staticTexts[name].firstMatch.exists { return true }
                contacts.swipeUp()
            }
            return false
        }
        func shows(_ name: String, _ shown: Bool) -> Bool {
            for _ in 0..<8 {
                if listed(name) == shown { return true }
                sleep(3)
            }
            screenshot("contacts-\(name)")
            return false
        }
        XCTAssertTrue(shows("Nadia Keller", true))
        XCTAssertTrue(listed("Garage du Pont"))
        XCTAssertTrue(listed("Camille Durand"))
        XCTAssertEqual(contacts.staticTexts.matching(identifier: "Camille Durand").count, 1, "in two books, shown once")
        screenshot("contacts-iphone")

        XCTAssertTrue(MockServerControl.changeAddressBooks())
        // Another choice of books reads the server at once.
        app.activate()
        let clients = app.switches["phoneBook-ab000001-0000-4000-8000-000000000001"]
        tapWhenReady(clients)
        XCTAssertTrue(waitForValue("0", of: clients))
        XCTAssertTrue(shows("Garage du Pont", false), "a book left out")
        XCTAssertTrue(shows("Zoé Blanc", true), "a new contact")
        XCTAssertTrue(shows("Paul Durand", false), "a deleted one")
        app.activate()
        tapWhenReady(clients)
        XCTAssertTrue(shows("Nadia Morand", true), "a changed one")
        XCTAssertFalse(listed("Nadia Keller"))

        app.activate()
        toggle.tap()
        XCTAssertTrue(waitForValue("0", of: toggle))
        XCTAssertTrue(shows("Zoé Blanc", false), "turned off: gone")
        XCTAssertFalse(listed("Camille Durand"))
        XCTAssertTrue(listed("John Appleseed"), "the phone's own contacts stay")
    }
}
