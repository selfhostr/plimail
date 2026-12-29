import XCTest

/// What covers the app: the lock over a question of the app, a system alert and a call; the mark in the app switcher; and what
/// is asked before a server without encryption or a link that shows another address.
final class SecrecyUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
    }

    @MainActor
    private func launchSignedIn(extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10",
        ] + extra
        app.launch()
        XCTAssertTrue(app.buttons["scanQRButton"].waitForExistence(timeout: 20))
        app.buttons["scanQRButton"].tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        return app
    }

    private func any(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

    @MainActor
    private func press(_ element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: 20), "\(element)")
        for _ in 0..<20 where !element.isHittable { usleep(300_000) }
        element.tap()
    }

    @MainActor
    private func shot(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// Away longer than the account's delay (a minute), then back: the lock covers `covered`, which cannot be touched.
    @MainActor
    private func comesBackLocked(_ app: XCUIApplication, over covered: XCUIElement, _ name: String) {
        XCTAssertTrue(covered.isHittable, "\(name): on screen before the lock")
        XCUIDevice.shared.press(.home)
        sleep(65)
        app.activate()
        XCTAssertTrue(app.staticTexts["lockTitle"].waitForExistence(timeout: 15), "\(name): the PIN screen")
        sleep(1)
        shot("verrou-sur-\(name)")
        XCTAssertTrue(app.buttons["key-1"].isHittable, "\(name): the PIN screen is above")
        XCTAssertFalse(covered.isHittable, "\(name): nothing of it can be touched")
    }

    @MainActor
    private func unlock(_ app: XCUIApplication) {
        for digit in ["1", "2", "3", "4"] { app.buttons["key-\(digit)"].tap() }
        XCTAssertTrue(app.staticTexts["lockTitle"].waitForNonExistence(timeout: 15), "unlocked")
    }

    /// A question of the app is in a window of its own, a system alert over everything of the mail's window: both under the lock.
    @MainActor
    func testTheLockCoversAQuestionAndAnAlert() throws {
        let app = launchSignedIn()
        press(app.buttons["profileButton"])
        press(app.buttons["settingsButton"])
        let out = app.buttons["signOutButton"]
        XCTAssertTrue(app.buttons["devicesRow"].waitForExistence(timeout: 20))
        for _ in 0..<5 where !out.isHittable { app.swipeUp() }
        press(out)
        let confirm = app.buttons["confirmSignOut"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 10))
        sleep(1)
        comesBackLocked(app, over: confirm, "question")
        app.terminate()

        XCTAssertTrue(MockServerControl.reset())
        let second = launchSignedIn()
        press(second.buttons["mailboxesButton"])
        let plus = second.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'newFolder-'")).firstMatch
        // The "+" of a mailbox shows once it is open.
        if !plus.waitForExistence(timeout: 3) { press(second.buttons["account-Personnel"]) }
        press(plus)
        let create = second.alerts.buttons["Créer"]
        XCTAssertTrue(create.waitForExistence(timeout: 10), "the system's alert, with its keyboard")
        sleep(1)
        comesBackLocked(second, over: create, "alerte")
    }

    /// The call goes on under the lock: its screen and its bar are covered, and its camera waits for the unlock.
    @MainActor
    func testTheLockCoversTheCall() throws {
        XCTAssertTrue(MockServerControl.enableRooms())
        let app = launchSignedIn(extra: ["-callFakeMedia"])
        press(app.buttons["tab-chat"])
        press(any(app, "room-Café"))
        XCTAssertTrue(any(app, "callScreen").waitForExistence(timeout: 20))
        let camera = app.buttons["callCamera"]
        press(camera)
        XCTAssertTrue(camera.waitForLabel("Couper la caméra"), "it films")
        let leave = app.buttons["callLeave"]
        comesBackLocked(app, over: leave, "appel")
        unlock(app)
        XCTAssertTrue(camera.waitForLabel("Couper la caméra"), "back with the user")
        press(app.buttons["callMinimize"])
        let bar = app.buttons["callBarOpen"]
        XCTAssertTrue(bar.waitForExistence(timeout: 10))
        sleep(1)
        comesBackLocked(app, over: bar, "carte-d-appel")
    }

    /// The app switcher's picture shows the mark, also over a sheet (a draft).
    @MainActor
    func testTheAppSwitcherShowsNoDraft() throws {
        let app = launchSignedIn()
        XCTAssertTrue(app.staticTexts["Dîner samedi ?"].firstMatch.waitForExistence(timeout: 30))
        press(app.staticTexts["Dîner samedi ?"].firstMatch)
        let reply = app.buttons["replyButton"]
        XCTAssertTrue(reply.waitForExistence(timeout: 15) && reply.waitForEnabled())
        reply.tap()
        press(app.buttons["replyMenuReply"])
        XCTAssertTrue(app.textFields["subjectField"].waitForExistence(timeout: 15))
        XCTAssertFalse(any(app, "secrecyCover").exists)
        // Up from the bottom edge and held: the switcher, with the app inactive.
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.998))
        edge.press(
            forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.55)), withVelocity: .slow,
            thenHoldForDuration: 1.5)
        sleep(1)
        shot("selecteur-d-apps")
        XCTAssertTrue(any(app, "secrecyCover").waitForExistence(timeout: 5), "the mark is over the draft")
        app.activate()
        XCTAssertTrue(any(app, "secrecyCover").waitForNonExistence(timeout: 10), "gone with the return")
        XCTAssertTrue(app.textFields["subjectField"].isHittable, "the draft is as it was")
    }

    /// `http://` on the local network: asked first, and nothing is sent without a yes.
    @MainActor
    func testAServerWithoutEncryptionIsAskedAbout() throws {
        let app = XCUIApplication()
        app.launchArguments += ["-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR"]
        app.launch()
        press(app.buttons["credentialsButton"])
        let server = app.textFields["serverField"]
        press(server)
        server.typeText("http://nas.local")
        press(app.textFields["usernameField"])
        app.textFields["usernameField"].typeText("alex")
        press(app.secureTextFields["passwordField"])
        app.secureTextFields["passwordField"].typeText("demo-password")
        press(app.buttons["signInButton"])
        let goOn = app.buttons["continueUnencrypted"]
        XCTAssertTrue(goOn.waitForExistence(timeout: 5), "asked before the server is even contacted")
        shot("connexion-non-chiffree")
        press(app.buttons["Annuler"].firstMatch)
        XCTAssertTrue(goOn.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["signInButton"].waitForEnabled(), "back to the form, nothing sent")
        XCTAssertFalse(app.staticTexts["errorMessage"].exists)
    }

    /// The text of a link shows another site: where it goes is said first. The name of a webhook is marked.
    @MainActor
    func testALinkThatShowsAnotherAddressAndAWebhook() throws {
        XCTAssertTrue(MockServerControl.addMisleadingLink())
        let app = launchSignedIn()
        press(app.buttons["tab-chat"])
        press(any(app, "chat-annonces"))
        press(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Déploiement v1.4")).firstMatch)
        XCTAssertTrue(app.staticTexts["CI"].waitForExistence(timeout: 20) || any(app, "chatAuthor-CI").waitForExistence(timeout: 5))
        XCTAssertTrue(any(app, "chatAuthor-CI").label.contains("Webhook"), any(app, "chatAuthor-CI").label)
        shot("webhook")
        app.buttons["backButton"].firstMatch.exists ? app.buttons["backButton"].firstMatch.tap() : app.navigationBars.buttons.firstMatch.tap()
        press(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Lien à vérifier")).firstMatch)
        let link = app.links["https://mail.example.org/login"].firstMatch
        let text = app.staticTexts["https://mail.example.org/login"].firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 20) || text.exists)
        (link.exists ? link : text).tap()
        XCTAssertTrue(app.buttons["openOtherPlace"].waitForExistence(timeout: 5), "asked first")
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "https://login.example.net/x")).firstMatch.exists,
            "with the real address")
        shot("lien-autre-adresse")
        XCTAssertEqual(app.state, .runningForeground, "no browser was opened")
    }

    /// While the screen is shared, the keys of the PIN show no press.
    @MainActor
    func testThePinIsQuietWhileTheScreenIsShared() throws {
        let app = launchSignedIn(extra: ["-sceneCaptured"])
        XCTAssertTrue(app.staticTexts["Dîner samedi ?"].firstMatch.waitForExistence(timeout: 30))
        XCUIDevice.shared.press(.home)
        sleep(65)
        app.activate()
        XCTAssertTrue(app.buttons["key-1"].waitForExistence(timeout: 15))
        XCTAssertEqual(app.buttons["key-1"].value as? String, "quiet")
        unlock(app)
    }
}
