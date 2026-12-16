import XCTest

/// The menus and confirmations drawn in the app's theme: the search's "Dans", a folder's long press, the reader, the
/// composer, a contact, and the agenda's "Aujourd'hui". Runs against `MockServer/server.mjs`, signed in by a pairing QR.
final class ThemedMenusUITests: XCTestCase {
    private var mockURL: String {
        ProcessInfo.processInfo.environment["PLIMAIL_MOCK_URL"] ?? "http://localhost:8787"
    }

    override func setUp() {
        continueAfterFailure = false
    }

    @MainActor
    private func launchSignedIn() -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10",
        ]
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
    func testSearchPlaceOffersEveryMailbox() throws {
        let app = launchSignedIn()
        let search = app.buttons["searchButton"]
        XCTAssertTrue(search.waitForExistence(timeout: 15))
        search.tap()
        let place = app.buttons["searchPlaceMenu"]
        XCTAssertTrue(place.waitForExistence(timeout: 5))
        XCTAssertTrue(place.label.contains("Toutes les boîtes"), place.label)
        place.tap()
        // From the unified list: every mailbox, then each one by name, its colour dot beside it.
        let all = app.buttons["searchPlace-all"]
        XCTAssertTrue(all.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["searchPlace-alex@example.org"].exists, "the first mailbox")
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'searchPlace-'")).count, 3)
        XCTAssertFalse(app.buttons["searchPlace-folder"].exists, "no folder is open")
        sleep(1)
        screenshot("menu-recherche-dans")
        app.buttons["searchPlace-alex@example.org"].tap()
        XCTAssertTrue(all.waitForDisappearance(timeout: 5))
        XCTAssertTrue(place.label.contains("Personnel"), place.label)
        app.buttons["searchCancelButton"].tap()

        // A folder open: the folder too, under the mailboxes.
        let mailboxes = app.buttons["mailboxesButton"]
        mailboxes.tap()
        let drafts = app.buttons["mailbox-Personnel-Drafts"]
        XCTAssertTrue(drafts.waitForExistence(timeout: 10))
        // A long press offers the folder's actions in the theme; a tap still opens it.
        drafts.press(forDuration: 0.8)
        let markAll = app.buttons["markAllRead-Drafts"]
        XCTAssertTrue(markAll.waitForExistence(timeout: 5), "the folder's menu")
        sleep(1)
        screenshot("menu-dossier")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.05)).tap()
        XCTAssertTrue(markAll.waitForDisappearance(timeout: 5))
        drafts.tap()
        XCTAssertTrue(app.staticTexts["listTitle"].waitForExistence(timeout: 10))
        search.tap()
        place.tap()
        let folder = app.buttons["searchPlace-folder"]
        XCTAssertTrue(folder.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["searchPlace-all"].exists)
        XCTAssertTrue(app.buttons["searchPlace-alex@example.org"].exists)
        sleep(1)
        screenshot("menu-recherche-dossier")
        folder.tap()
        XCTAssertTrue(folder.waitForDisappearance(timeout: 5))
        XCTAssertTrue(place.label.contains("Brouillons"), place.label)
    }

    @MainActor
    func testReaderComposerAndContactMenus() throws {
        let app = launchSignedIn()
        let message = app.staticTexts["Dîner samedi ?"]
        XCTAssertTrue(message.waitForExistence(timeout: 20))
        message.tap()
        let more = app.buttons["moreButton"]
        XCTAssertTrue(more.waitForExistence(timeout: 15))
        XCTAssertTrue(more.waitForEnabled())
        more.tap()
        XCTAssertTrue(app.buttons["labelsButton"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["junkButton"].exists)
        sleep(1)
        screenshot("menu-lecture-plus")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
        XCTAssertTrue(app.buttons["labelsButton"].waitForDisappearance(timeout: 5))
        app.buttons["replyButton"].tap()
        XCTAssertTrue(app.buttons["replyMenuAll"].waitForExistence(timeout: 5))
        screenshot("menu-lecture-repondre")
        app.buttons["replyMenuReply"].tap()

        // The composer: the sender and the options, then closing asks in the theme.
        let subject = app.textFields["subjectField"]
        XCTAssertTrue(subject.waitForExistence(timeout: 15))
        app.buttons["Options"].tap()
        XCTAssertTrue(app.buttons["highPriorityOption"].waitForExistence(timeout: 5))
        sleep(1)
        screenshot("menu-redaction-options")
        app.buttons["highPriorityOption"].tap()
        XCTAssertTrue(app.buttons["highPriorityOption"].waitForDisappearance(timeout: 5))
        app.buttons["Options"].tap()
        XCTAssertTrue(app.buttons["highPriorityOption"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["highPriorityOption"].isSelected, "ticked once on")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
        let from = app.buttons["fromMenu"]
        if from.isEnabled {
            from.tap()
            XCTAssertTrue(app.buttons["from-alex@example.org"].waitForExistence(timeout: 5))
            screenshot("menu-redaction-de")
            app.buttons["from-alex@example.org"].tap()
        }
        app.buttons["cancelComposeButton"].tap()
        let keep = app.buttons["saveDraftAndClose"]
        XCTAssertTrue(keep.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["actionSheetCancel"].exists)
        sleep(1)
        screenshot("confirmation-redaction")
        app.buttons["discardAndClose"].tap()
        XCTAssertTrue(subject.waitForDisappearance(timeout: 10))

        // A contact's "…": Modifier and Supprimer, then the confirmation, cancelled.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.buttons["tab-contacts"].tap()
        let contact = app.staticTexts["Camille Durand"]
        XCTAssertTrue(contact.waitForExistence(timeout: 15))
        contact.tap()
        let menu = app.buttons["contactMenu"]
        XCTAssertTrue(menu.waitForExistence(timeout: 10))
        menu.tap()
        XCTAssertTrue(app.buttons["editContactButton"].waitForExistence(timeout: 5))
        sleep(1)
        screenshot("menu-contact")
        app.buttons["deleteContactButton"].tap()
        let confirm = app.buttons["confirmDeleteContact"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        sleep(1)
        screenshot("confirmation-contact")
        app.buttons["actionSheetCancel"].tap()
        XCTAssertTrue(confirm.waitForDisappearance(timeout: 5))
        XCTAssertTrue(app.staticTexts["Camille Durand"].exists, "still there")
    }

    @MainActor
    func testTodayShowsOnlyAwayFromToday() throws {
        let app = launchSignedIn()
        app.buttons["tab-agenda"].tap()
        let title = app.staticTexts["agendaTitle"]
        XCTAssertTrue(title.waitForExistence(timeout: 15))
        sleep(1)
        let today = app.buttons["todayButton"]
        // The list is the grid's way back when it was left on: the day first.
        if app.buttons["agendaListButton"].isSelected { app.buttons["agendaListButton"].tap() }
        sleep(1)
        screenshot("agenda-entete-aujourdhui")
        XCTAssertFalse(today.exists, "today on screen: no button")
        for index in 0..<7 {
            app.buttons["weekDay-\(index)"].tap()
            if today.waitForExistence(timeout: 2) { break }
        }
        XCTAssertTrue(today.exists, "another day: the button comes")
        sleep(1)
        screenshot("agenda-entete-autre-jour")
        today.tap()
        XCTAssertTrue(today.waitForDisappearance(timeout: 5), "today again: it goes")
    }

    @MainActor
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
