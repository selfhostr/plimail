import XCTest

/// The avatar at the left of every tab's title row and the profile sheet it opens (photo, name, status, then Réglages
/// and Contacts), against `MockServer/server.mjs`. Signed in by a pairing QR.
final class ProfileUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
    }

    @MainActor
    private func launchSignedIn(extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10",
        ] + extra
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
        return app
    }

    @MainActor
    private func tapWhenReady(_ element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: 20), "\(element)")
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

    @MainActor
    func testAvatarOpensTheProfileFromEveryTab() throws {
        let app = launchSignedIn()
        for tab in ["tab-mail", "tab-agenda", "tab-chat"] {
            tapWhenReady(app.buttons[tab])
            let title = ["tab-mail": "mailTitle", "tab-agenda": "agendaTitle", "tab-chat": "chatTitle"][tab]!
            XCTAssertTrue(app.staticTexts[title].waitForExistence(timeout: 20), "\(tab) is shown")
            // The tabs are kept alive under one another: the avatar of the tab on screen is the one that can be touched.
            XCTAssertTrue(app.buttons["profileButton"].firstMatch.waitForExistence(timeout: 20))
            let avatar = visibleAvatar(app)
            avatar.tap()
            XCTAssertTrue(app.buttons["profileCloseButton"].waitForExistence(timeout: 10), "the profile opens from \(tab)")
            XCTAssertTrue(app.textFields["profileNameField"].exists)
            XCTAssertTrue(app.buttons["settingsButton"].exists)
            screenshot("profile-\(tab)")
            app.buttons["profileCloseButton"].tap()
            XCTAssertTrue(app.buttons["profileButton"].firstMatch.waitForExistence(timeout: 10))
        }
    }

    /// The tabs are kept alive under one another: the avatar of the tab on screen is the one that can be touched.
    @MainActor
    private func visibleAvatar(_ app: XCUIApplication) -> XCUIElement {
        for _ in 0..<30 {
            if let found = app.buttons.matching(identifier: "profileButton").allElementsBoundByIndex.first(where: \.isHittable) {
                return found
            }
            usleep(300_000)
        }
        return app.buttons["profileButton"].firstMatch
    }

    @MainActor
    func testSettingsOpenFromTheProfileAndTheMailboxesHaveNone() throws {
        let app = launchSignedIn()
        tapWhenReady(app.buttons["mailboxesButton"])
        XCTAssertTrue(app.descendants(matching: .any)["allMailboxes"].waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["settingsButton"].exists, "Réglages left the mailboxes")
        tapWhenReady(app.buttons["doneButton"])
        tapWhenReady(app.buttons["profileButton"])
        tapWhenReady(app.buttons["settingsButton"])
        XCTAssertTrue(app.buttons["signOutButton"].waitForExistence(timeout: 20) || app.staticTexts["Réglages"].exists)
        screenshot("profile-reglages")
    }

    @MainActor
    func testContactsOpenFromTheProfile() throws {
        let app = launchSignedIn()
        tapWhenReady(app.buttons["profileButton"])
        tapWhenReady(app.buttons["profileContactsRow"])
        XCTAssertTrue(app.staticTexts["Camille Durand"].waitForExistence(timeout: 20))
    }

    @MainActor
    func testDisplayNameIsSaved() throws {
        let app = launchSignedIn()
        tapWhenReady(app.buttons["profileButton"])
        let field = app.textFields["profileNameField"]
        XCTAssertTrue(field.waitForExistence(timeout: 20))
        // The caret goes to the end by a tap at the right edge, then the name is deleted: the "Tout sélectionner" menu of a
        // long press is not always there in time.
        for _ in 0..<4 where !field.waitForKeyboardFocus(timeout: 3) {
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        }
        let current = (field.value as? String) ?? ""
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count + 2))
        field.typeText("Alex M.\n")
        let saved = NSPredicate(format: "value == %@", "Alex M.")
        expectation(for: saved, evaluatedWith: field)
        waitForExpectations(timeout: 10)
        app.buttons["profileCloseButton"].tap()
        tapWhenReady(app.buttons["profileButton"])
        XCTAssertEqual(app.textFields["profileNameField"].value as? String, "Alex M.")
    }

    /// The captures of the review: each tab's header with the avatar, the profile sheet and the mailboxes, light and dark.
    @MainActor
    func testCapturesInBothThemes() throws {
        for theme in ["light", "dark"] {
            XCTAssertTrue(MockServerControl.reset())
            let app = launchSignedIn(extra: ["-appearance", theme])
            for (tab, title) in [("tab-mail", "mailTitle"), ("tab-agenda", "agendaTitle"), ("tab-chat", "chatTitle")] {
                tapWhenReady(app.buttons[tab])
                XCTAssertTrue(app.staticTexts[title].waitForExistence(timeout: 20))
                sleep(2)
                screenshot("\(theme)-\(tab)")
            }
            tapWhenReady(app.buttons["tab-mail"])
            visibleAvatar(app).tap()
            XCTAssertTrue(app.buttons["profileCloseButton"].waitForExistence(timeout: 10))
            sleep(2)
            screenshot("\(theme)-profil")
            app.buttons["profileCloseButton"].tap()
            tapWhenReady(app.buttons["mailboxesButton"])
            XCTAssertTrue(app.descendants(matching: .any)["allMailboxes"].waitForExistence(timeout: 15))
            sleep(1)
            screenshot("\(theme)-boites")
            app.terminate()
        }
    }
}
