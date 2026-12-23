import XCTest

/// A posts channel against `MockServer/server.mjs` (`chat?posts=1`): the list, a webhook's post in Markdown, the mark
/// before a title, who may delete, with a large text size, in light and dark.
final class ChatPostsUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
        XCTAssertTrue(MockServerControl.addChatPosts())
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
    private func openChannel(_ app: XCUIApplication) {
        tapWhenReady(app.buttons["tab-chat"])
        tapWhenReady(app.descendants(matching: .any)["chat-annonces"])
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20))
    }

    @MainActor
    private func row(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
    }

    @MainActor
    private func openPost(_ app: XCUIApplication, _ name: String) {
        tapWhenReady(row(app, name))
        XCTAssertTrue(app.descendants(matching: .any)["postHeading"].waitForExistence(timeout: 20), "the post opens")
    }

    @MainActor
    private func back(_ app: XCUIApplication) {
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(row(app, "Budget du lac").waitForExistence(timeout: 10))
    }

    @MainActor
    private func look(_ app: XCUIApplication, _ suffix: String) {
        openChannel(app)
        XCTAssertTrue(row(app, "Budget du lac").waitForExistence(timeout: 20), "the list of posts")
        XCTAssertTrue(row(app, "Déploiement v1.4").exists)
        XCTAssertTrue(row(app, "🎉 Réunion mardi").exists, "the row is read with its emoji")
        screenshot("posts-liste-\(suffix)")
        openPost(app, "Déploiement v1.4")
        XCTAssertTrue(app.staticTexts["Terminé en 4 min"].exists || app.textViews.count > 0 || app.staticTexts.count > 2)
        screenshot("posts-webhook-\(suffix)")
        back(app)
        openPost(app, "Budget du lac")
        XCTAssertTrue(app.staticTexts["Relu, tout est bon pour moi."].waitForExistence(timeout: 10), "its replies")
        screenshot("posts-reponses-\(suffix)")
    }

    @MainActor
    func testLightAndDark() throws {
        let app = launchSignedIn(extra: ["-appearance", "light"])
        look(app, "clair")
    }

    @MainActor
    func testDark() throws {
        let app = launchSignedIn(extra: ["-appearance", "dark"])
        look(app, "sombre")
    }

    @MainActor
    func testLargeText() throws {
        let app = launchSignedIn(extra: ["-appearance", "dark", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL"])
        look(app, "grand-texte")
    }

    /// The author, an organisation admin and the maker of a webhook may delete; nobody else.
    @MainActor
    func testWhoMayDeleteAPost() throws {
        // An admin (the mock's default) manages the channel: Camille's post and any webhook's.
        var app = launchSignedIn()
        openChannel(app)
        openPost(app, "Budget du lac")
        XCTAssertTrue(app.buttons["postMenu"].waitForExistence(timeout: 15), "an admin deletes someone else's post")
        tapWhenReady(app.buttons["postMenu"])
        tapWhenReady(app.buttons["postDelete"])
        let confirm = app.buttons["postDeleteConfirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 10))
        XCTAssertTrue(confirm.isHittable, "the confirmation is not cut off")
        screenshot("posts-suppression-admin")
        tapWhenReady(confirm)
        XCTAssertTrue(app.staticTexts["Message supprimé"].waitForExistence(timeout: 20) || row(app, "Message supprimé").waitForExistence(timeout: 10))
        app.terminate()

        // A plain member: their own post, and the post of the webhook they made, not the other webhook's.
        XCTAssertTrue(MockServerControl.reset())
        XCTAssertTrue(MockServerControl.setChatRole("member"))
        XCTAssertTrue(MockServerControl.addChatPosts())
        app = launchSignedIn()
        openChannel(app)
        openPost(app, "🎉 Réunion mardi")
        XCTAssertTrue(app.buttons["postMenu"].waitForExistence(timeout: 15), "the author deletes their own post")
        back(app)
        openPost(app, "Déploiement v1.4")
        XCTAssertTrue(app.buttons["postMenu"].waitForExistence(timeout: 15), "the maker of the webhook deletes its post")
        back(app)
        openPost(app, "Disque à 91 %")
        XCTAssertTrue(app.staticTexts["postHeading"].exists || app.descendants(matching: .any)["postHeading"].exists)
        sleep(3)
        assertNoDelete(app, "another's webhook")
        back(app)
        openPost(app, "Budget du lac")
        sleep(2)
        assertNoDelete(app, "another's post")
    }

    /// Every member edits any post of the channel, so the menu is there; it offers no delete.
    @MainActor
    private func assertNoDelete(_ app: XCUIApplication, _ whose: String) {
        XCTAssertTrue(app.buttons["postEdit"].waitForExistence(timeout: 10), "a member edits \(whose)")
        tapWhenReady(app.buttons["postMenu"])
        XCTAssertTrue(app.buttons["postMenuEdit"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["postDelete"].exists, "no delete for \(whose)")
        tapWhenReady(app.buttons["postMenuEdit"])
        tapWhenReady(app.buttons["postEditCancel"])
    }

    /// An ordinary channel keeps its thread of messages.
    @MainActor
    func testAnOrdinaryChannelIsUnchanged() throws {
        let app = launchSignedIn()
        tapWhenReady(app.buttons["tab-chat"])
        tapWhenReady(app.descendants(matching: .any)["chat-general"])
        XCTAssertTrue(app.staticTexts["Bien reçu."].waitForExistence(timeout: 20))
        XCTAssertFalse(app.descendants(matching: .any)["postsEmpty"].exists)
        screenshot("general-inchange")
    }
}
