import XCTest

/// The folder menu: one mailbox open at a time, its folders as a tree, down to the folder of the list at the arrival.
/// Runs against `MockServer/server.mjs`, signed in by a pairing QR.
final class FolderTreeUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
        XCTAssertTrue(MockServerControl.addFolderTree())
    }

    @MainActor
    private func launchSignedIn() -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_CH", "-qrPayload", pairing, "-toastSeconds", "10",
        ]
        app.launch()
        XCTAssertTrue(app.buttons["scanQRButton"].waitForExistence(timeout: 20))
        app.buttons["scanQRButton"].tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        app.buttons["tab-mail"].tap()
        return app
    }

    @MainActor
    private func openMenu(_ app: XCUIApplication) {
        let menu = app.buttons["mailboxesButton"]
        XCTAssertTrue(menu.waitForExistence(timeout: 20))
        menu.tap()
        XCTAssertTrue(app.buttons["account-Personnel"].waitForExistence(timeout: 20))
    }

    @MainActor
    private func tap(_ app: XCUIApplication, _ id: String) {
        let button = app.buttons[id]
        XCTAssertTrue(button.waitForExistence(timeout: 10), id)
        for _ in 0..<6 where !button.isHittable { app.swipeUp() }
        button.tap()
    }

    @MainActor
    private func folder(_ app: XCUIApplication, _ path: String) -> XCUIElement { app.buttons["mailbox-Personnel-\(path)"] }

    @MainActor
    func testTheTreeOpensOneBranchAndComesBackToTheFolder() throws {
        let app = launchSignedIn()
        openMenu(app)
        tap(app, "allMailboxes")
        openMenu(app)

        // One mailbox at a time.
        let personal = app.buttons["account-Personnel"]
        if folder(app, "INBOX").exists { personal.tap() }
        XCTAssertTrue(folder(app, "INBOX").waitForNonExistence(timeout: 5))
        shot("1-boites-fermees")
        tap(app, "account-Travail")
        XCTAssertTrue(app.buttons["mailbox-Travail-INBOX"].waitForExistence(timeout: 10))
        tap(app, "account-Personnel")
        XCTAssertTrue(app.buttons["mailbox-Travail-INBOX"].waitForNonExistence(timeout: 5))

        // Folders closed, the sum of what waits below; opening one closes the one beside it.
        let clients = folder(app, "Clients")
        XCTAssertTrue(clients.waitForExistence(timeout: 10))
        XCTAssertTrue(clients.label.contains("6"), clients.label)
        let durand = folder(app, "Clients/Atelier Durand")
        XCTAssertFalse(durand.exists)
        tap(app, "expand-Personnel-Clients")
        XCTAssertTrue(durand.waitForExistence(timeout: 5))
        XCTAssertFalse(clients.label.contains("6"), "its own count once open: \(clients.label)")
        tap(app, "expand-Personnel-Projets")
        XCTAssertTrue(folder(app, "Projets/Site web").waitForExistence(timeout: 5))
        XCTAssertTrue(durand.waitForNonExistence(timeout: 5))

        // A level that is no folder opens on its name.
        tap(app, "mailbox-Personnel-Vieux")
        XCTAssertTrue(folder(app, "Vieux/Photos").waitForExistence(timeout: 5))

        // Down five levels, then the name opens the folder's mail.
        tap(app, "expand-Personnel-Clients")
        tap(app, "expand-Personnel-Clients/Atelier Durand")
        tap(app, "expand-Personnel-Clients/Atelier Durand/Factures")
        tap(app, "expand-Personnel-Clients/Atelier Durand/Factures/2026")
        XCTAssertTrue(folder(app, "Clients/Atelier Durand/Factures/2026/Fournisseurs de la région lémanique").waitForExistence(timeout: 5))
        shot("2-arbre-ouvert")
        tap(app, "mailbox-Personnel-Clients/Atelier Durand/Factures/2026")
        XCTAssertTrue(app.buttons["account-Personnel"].waitForNonExistence(timeout: 10))

        // Back in the menu: open down to that folder, which is the chosen one.
        openMenu(app)
        let current = folder(app, "Clients/Atelier Durand/Factures/2026")
        XCTAssertTrue(current.waitForExistence(timeout: 10))
        XCTAssertTrue(current.isSelected)
        shot("3-retour-au-dossier")
    }

    @MainActor
    func testMovingAMailPicksInTheSameTree() throws {
        let app = launchSignedIn()
        openMenu(app)
        tap(app, "allMailboxes")
        let mail = app.staticTexts["Dîner samedi ?"].firstMatch
        XCTAssertTrue(mail.waitForExistence(timeout: 30))
        mail.tap()
        tap(app, "moveButton")
        XCTAssertTrue(app.buttons["moveTo-Clients"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["moveTo-Clients/Boulangerie Rey"].exists)
        tap(app, "moveExpand-Clients")
        XCTAssertTrue(app.buttons["moveTo-Clients/Boulangerie Rey"].waitForExistence(timeout: 5))
        shot("4-deplacer-vers")
    }

    @MainActor
    private func shot(_ name: String) {
        sleep(1)
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
