import XCTest

/// The computer's and the phone's switch of each source (Réglages › Notifications), and the badges drawn for the senders of
/// the mail list, against a server that has the newer fields, lacks them, or says them true or false
/// (`sender_verified`).
final class NotificationPlacesUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }
    private let personal = "3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11"

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
    }

    @MainActor
    private func launchSignedIn(_ appearance: String = "light", extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-appearance", appearance,
        ] + extra
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        scan.tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id] }

    @MainActor
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor
    private func openNotifications(_ app: XCUIApplication) {
        let profile = app.buttons["profileButton"]
        XCTAssertTrue(profile.waitForExistence(timeout: 15))
        profile.tap()
        let settings = app.buttons["settingsButton"]
        XCTAssertTrue(settings.waitForExistence(timeout: 15))
        settings.tap()
        let row = element(app, "notificationsRow")
        for _ in 0..<8 where !row.isHittable { app.swipeUp() }
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        row.tap()
    }

    /// Waits for the mock to hold `want` for the account (the writes go one after the other).
    private func waitForAccount(_ want: String?, timeout: TimeInterval = 20) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if MockServerControl.accountChoices()[personal] == .some(want) { return true }
            usleep(500_000)
        }
        return false
    }

    /// A server that has the places: two switches per account, each writing only its own place.
    @MainActor
    func testAccountHasTwoSwitchesAndEachKeepsTheOther() throws {
        XCTAssertTrue(MockServerControl.setNotificationPlaces(true))
        let app = launchSignedIn()
        openNotifications(app)
        let phone = element(app, "accountNotifications-\(personal)-phone")
        let computer = element(app, "accountNotifications-\(personal)-computer")
        XCTAssertTrue(phone.waitForExistence(timeout: 20), "a phone switch")
        XCTAssertTrue(computer.exists, "and a computer switch")
        XCTAssertFalse(element(app, "accountNotifications-\(personal)").exists, "no single switch")
        screenshot("places-on")
        phone.tap()
        XCTAssertTrue(waitForAccount("computer"), "phone off leaves the computer on: \(MockServerControl.accountChoices())")
        computer.tap()
        XCTAssertTrue(waitForAccount("none"), "then both off")
        phone.tap()
        XCTAssertTrue(waitForAccount("phone"), "phone back on, the computer still off")
        screenshot("places-phone-only")
    }

    /// With the largest text the two switches are one under the other (AnyLayout), each whole and inside the screen.
    @MainActor
    func testTheTwoSwitchesStackWithTheLargestText() throws {
        XCTAssertTrue(MockServerControl.setNotificationPlaces(true))
        let app = launchSignedIn(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        openNotifications(app)
        let phone = element(app, "accountNotifications-\(personal)-phone")
        let computer = element(app, "accountNotifications-\(personal)-computer")
        for _ in 0..<6 where !phone.exists { app.swipeUp() }
        XCTAssertTrue(computer.waitForExistence(timeout: 20) && phone.waitForExistence(timeout: 20))
        let width = app.windows.firstMatch.frame.width
        for toggle in [computer, phone] {
            XCTAssertTrue(toggle.frame.minX >= 0 && toggle.frame.maxX <= width, "inside the screen: \(toggle.frame)")
        }
        XCTAssertLessThanOrEqual(computer.frame.maxY, phone.frame.minY + 1, "one under the other, not side by side")
        XCTAssertEqual(computer.frame.minX, phone.frame.minX, accuracy: 1, "same left edge")
        screenshot("places-xxxl")
        phone.tap()
        XCTAssertTrue(waitForAccount("computer"), "and it still writes its own place")
    }

    /// A server before the places: today's single switch, nothing else.
    @MainActor
    func testOlderServerKeepsTheSingleSwitch() throws {
        let app = launchSignedIn()
        openNotifications(app)
        XCTAssertTrue(element(app, "accountNotifications-\(personal)").waitForExistence(timeout: 20), "the single switch")
        XCTAssertFalse(element(app, "accountNotifications-\(personal)-phone").exists)
        XCTAssertFalse(element(app, "accountNotifications-\(personal)-computer").exists)
        screenshot("places-old")
    }

    /// The default of the whole Messagerie has its two switches too.
    @MainActor
    func testTheChatDefaultHasTwoSwitches() throws {
        XCTAssertTrue(MockServerControl.setNotificationPlaces(true))
        let app = launchSignedIn()
        openNotifications(app)
        let phone = element(app, "chatDefaultNotifications-phone")
        for _ in 0..<6 where !phone.isHittable { app.swipeUp() }
        XCTAssertTrue(phone.waitForExistence(timeout: 20), "the chat's default, phone")
        XCTAssertTrue(element(app, "chatDefaultNotifications-computer").exists)
        screenshot("places-chat-default")
        phone.tap()
        let end = Date().addingTimeInterval(20)
        while Date() < end, MockServerControl.chatDefault() != "computer" { usleep(500_000) }
        XCTAssertEqual(MockServerControl.chatDefault(), "computer", "phone off, computer on")
    }

    /// The decoration of a sender shows in the mail list only when the server says `sender_verified: true`.
    @MainActor
    private func senderBadge(_ mode: String, expects drawn: Bool) throws {
        XCTAssertTrue(MockServerControl.enableDecorations())
        XCTAssertTrue(MockServerControl.setSenderVerified(mode))
        let app = launchSignedIn("dark")
        XCTAssertTrue(app.staticTexts["Camille Durand"].waitForExistence(timeout: 20) || app.staticTexts.firstMatch.exists)
        // The chat store is read once the mail is on screen; give the images time to be asked for.
        sleep(8)
        screenshot("badge-\(mode)")
        // Camille Durand wears `mythique` in the mock's directory; the user's own `phenix` is in the header, not in a mail.
        let fetched = MockServerControl.decorationFetches().filter { $0.hasPrefix("mythique") }
        if drawn {
            XCTAssertFalse(fetched.isEmpty, "a verified sender wears their decoration")
        } else {
            XCTAssertTrue(fetched.isEmpty, "no decoration for a sender that is \(mode): \(fetched)")
        }
    }

    @MainActor func testBadgeVerifiedTrue() throws { try senderBadge("true", expects: true) }
    @MainActor func testBadgeVerifiedFalse() throws { try senderBadge("false", expects: false) }
    @MainActor func testBadgeVerifiedAbsent() throws { try senderBadge("absent", expects: false) }
}
