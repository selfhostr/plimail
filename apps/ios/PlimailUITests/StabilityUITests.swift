import XCTest

/// What makes the app unusable without a crash: a preview, a keyboard or a screen with no way out.
final class StabilityUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
        addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    }

    @MainActor
    private func launchSignedIn(extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let pairing = "\(MockServerControl.url)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "2",
            "-uiTestLinks", "-uiTestLocksAtOnce", "-agendaMode", "day",
        ] + extra
        app.launch()
        press(app.buttons["scanQRButton"])
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45), "signed in")
        return app
    }

    private func any(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

    @MainActor
    private func press(_ element: XCUIElement, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 20), "\(element)", line: line)
        for _ in 0..<20 where !element.isHittable { usleep(250_000) }
        element.tap()
    }

    @MainActor
    private func shot(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// What a tap on a notification or on the widget does (UITestLinks).
    private func openLink(_ name: String) {
        CFNotificationCenterPostNotification(
            CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName("plimail.uitest.\(name)" as CFString), nil, nil, true)
    }

    @MainActor
    private func keyboardIsUp(_ app: XCUIApplication) -> Bool {
        let keyboard = app.keyboards.firstMatch
        return keyboard.exists && keyboard.frame.minY < app.frame.maxY - 60
    }

    @MainActor
    private func waitForKeyboard(_ app: XCUIApplication, up: Bool, _ why: String, line: UInt = #line) {
        for _ in 0..<20 where keyboardIsUp(app) != up { usleep(250_000) }
        if keyboardIsUp(app) != up { shot("clavier") }
        XCTAssertEqual(keyboardIsUp(app), up, why, line: line)
    }

    @MainActor
    private func openMail(_ app: XCUIApplication, _ subject: String) {
        press(app.staticTexts[subject].firstMatch)
        XCTAssertTrue(app.buttons["backButton"].waitForExistence(timeout: 20))
    }

    // MARK: Previews

    private static let files = [
        "plan.pdf", "protege.pdf", "abime.pdf", "panorama.png", "clip.mp4", "notes.txt", "depenses.csv", "sortie.ics", "donnees.xyz",
    ]

    /// Whatever the file is, and whatever was tapped in it, its close button stays on screen.
    @MainActor
    func testEveryPreviewKeepsItsWayOut() throws {
        XCTAssertTrue(MockServerControl.attachEveryKindOfFile())
        let app = launchSignedIn()
        openMail(app, "Photos de la randonnée")
        let done = app.buttons["previewClose"]
        var stuck: [String] = []
        for name in Self.files {
            let row = card(app, name)
            for _ in 0..<4 where !row.isHittable { app.swipeUp(velocity: .slow) }
            press(row)
            XCTAssertTrue(done.waitForExistence(timeout: 20), "\(name) is open")
            for turn in 1...2 {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                sleep(1)
                if !(done.exists && done.isHittable) { stuck.append("\(name), tap \(turn)"); shot("\(name)-sans-bouton") }
            }
            if name == "panorama.png" {
                XCUIDevice.shared.orientation = .landscapeLeft
                sleep(1)
                if !done.isHittable { stuck.append("\(name), on its side") }
                XCUIDevice.shared.orientation = .portrait
                sleep(1)
            }
            shot(name)
            press(done)
            XCTAssertTrue(done.waitForNonExistence(timeout: 10), "\(name) closed")
        }
        XCTAssertEqual(stuck, [], "previews without a close button")
    }

    /// Two files on a line, one alone on the whole width, one per line at the largest text; a tap opens the preview, whose bar
    /// has the share sheet. Pictures in light and dark.
    @MainActor
    func testTheFilesOfAMailAndTheirPreview() throws {
        for look in ["light", "dark"] {
            XCTAssertTrue(MockServerControl.reset())
            XCTAssertTrue(MockServerControl.attachEveryKindOfFile())
            let app = launchSignedIn(extra: ["-appearance", look])
            openMail(app, "Photos de la randonnée")
            let (first, second) = (card(app, "plan.pdf"), card(app, "protege.pdf"))
            XCTAssertTrue(second.waitForExistence(timeout: 20))
            XCTAssertEqual(first.frame.minY, second.frame.minY, accuracy: 1, "side by side")
            XCTAssertEqual(first.frame.width, second.frame.width, accuracy: 1)
            XCTAssertFalse(app.buttons["shareAttachment"].exists)
            shot("pieces-jointes-\(look)")
            press(first)
            press(app.buttons["previewShare"])
            XCTAssertTrue(any(app, "ActivityListView").waitForExistence(timeout: 20), "the share sheet")
            shot("partage-\(look)")
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
            sleep(1)
            shot("apercu-\(look)")
            press(app.buttons["previewClose"])
            press(app.buttons["backButton"])
            press(app.buttons["tab-chat"])
            press(any(app, "chat-general"))
            press(any(app, "chatImage-plan-salle-b.png"))
            XCTAssertTrue(app.buttons["chatImageClose"].waitForExistence(timeout: 10))
            sleep(1)
            shot("image-du-chat-\(look)")
            app.terminate()
        }
        XCTAssertTrue(MockServerControl.reset())
        let app = launchSignedIn(extra: ["-appearance", "light"])
        openMail(app, "Photos de la randonnée")
        XCTAssertTrue(card(app, "Parcours-Moléson").waitForExistence(timeout: 20))
        XCTAssertGreaterThan(card(app, "Parcours-Moléson").frame.width, app.frame.width - 40, "alone, the whole width")
        shot("piece-jointe-seule")
    }

    private func card(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
    }

    // MARK: Screens

    /// A swipe from the edge on the list itself, once a mail was opened and closed: there is nothing to go back to, and the
    /// list goes on answering.
    @MainActor
    func testASwipeBackOnTheListDoesNotFreezeIt() throws {
        let app = launchSignedIn()
        openMail(app, "Dîner samedi ?")
        press(app.buttons["backButton"])
        XCTAssertTrue(app.buttons["backButton"].waitForNonExistence(timeout: 10))
        for _ in 0..<2 {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.002, dy: 0.5)).press(
                forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)), withVelocity: .fast,
                thenHoldForDuration: 0)
            usleep(700_000)
        }
        openMail(app, "Dîner samedi ?")
        shot("apres-le-geste")
    }

    /// During a call its bar pushes the screens down, whatever tab they are in and however they were opened: under it, a mail
    /// had no way back.
    @MainActor
    func testTheCallBarHidesNoButton() throws {
        XCTAssertTrue(MockServerControl.enableRooms())
        let app = launchSignedIn(extra: ["-callFakeMedia", "-uiTestMail", "c1a20003-3b4c-4d5e-9f6a-7b8c9d0e1f2a"])
        let bar = any(app, "callBar")
        let back = app.buttons["backButton"]
        func check(_ element: XCUIElement, _ why: String, line: UInt = #line) {
            XCTAssertTrue(element.waitForExistence(timeout: 20), why, line: line)
            for _ in 0..<12 where element.frame.minY < bar.frame.maxY - 1 { usleep(250_000) }
            if element.frame.minY < bar.frame.maxY - 1 { shot("sous-la-barre") }
            XCTAssertGreaterThanOrEqual(element.frame.minY, bar.frame.maxY - 1, why, line: line)
        }
        press(app.buttons["tab-chat"])
        press(any(app, "room-Café"))
        press(app.buttons["callMinimize"])
        XCTAssertTrue(bar.waitForExistence(timeout: 10))
        check(app.staticTexts["chatTitle"], "the list of the chat")
        press(app.buttons["tab-mail"])
        check(app.staticTexts["mailTitle"], "the list of the mail")
        openMail(app, "Photos de la randonnée")
        check(back, "a mail")
        press(back)
        press(any(app, "callBarOpen"))
        XCTAssertTrue(app.buttons["callMinimize"].waitForExistence(timeout: 10))
        openLink("mail")
        sleep(2)
        press(app.buttons["callMinimize"])
        check(back, "a mail opened under the call's screen")
    }

    /// An email laid out from the height of its window: the window follows the email, which must not then follow the window.
    @MainActor
    func testAMailAsTallAsItsWindowStopsGrowing() throws {
        XCTAssertTrue(MockServerControl.makeAMailAsTallAsItsWindow())
        let app = launchSignedIn()
        openMail(app, "Dîner samedi ?")
        let body = app.webViews.firstMatch
        XCTAssertTrue(body.waitForExistence(timeout: 20))
        var heights: [Int] = []
        for _ in 0..<6 { sleep(1); heights.append(Int(body.frame.height)) }
        XCTAssertLessThan(heights.last ?? 0, 2000, "\(heights)")
        XCTAssertEqual(heights.last, heights.dropLast().last, "still growing: \(heights)")
    }

    // MARK: Keyboards

    /// Back from a result, the results: the keyboard comes when the user asks for it.
    @MainActor
    func testTheSearchKeyboardDoesNotComeBackAfterAResult() throws {
        let app = launchSignedIn()
        XCTAssertTrue(app.staticTexts["Dîner samedi ?"].firstMatch.waitForExistence(timeout: 30))
        press(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Rechercher'")).firstMatch)
        let field = app.textFields.matching(NSPredicate(format: "label == 'Rechercher'")).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        waitForKeyboard(app, up: true, "the search opens with its keyboard")
        field.typeText("samedi")
        sleep(1)
        openMail(app, "Dîner samedi ?")
        waitForKeyboard(app, up: false, "a mail has nothing to type in")
        press(app.buttons["backButton"])
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        sleep(2)
        waitForKeyboard(app, up: false, "back on the results")
    }

    /// A tab that leaves the screen (a tapped notification, the widget) takes its keyboard with it.
    @MainActor
    func testTheKeyboardLeavesWithItsTab() throws {
        let app = launchSignedIn()
        press(app.buttons["tab-chat"])
        press(any(app, "chat-general"))
        press(any(app, "chatField"))
        waitForKeyboard(app, up: true, "the field has its keyboard")
        openLink("widget")
        XCTAssertTrue(app.buttons["tab-agenda"].waitForExistence(timeout: 10))
        sleep(1)
        waitForKeyboard(app, up: false, "the agenda has nothing to type in")
    }

    /// The lock comes over a screen with a keyboard: the PIN has its own keys.
    @MainActor
    func testTheLockHasNoKeyboardOverIt() throws {
        let app = launchSignedIn()
        press(app.buttons["tab-chat"])
        press(any(app, "chat-general"))
        press(any(app, "chatField"))
        waitForKeyboard(app, up: true, "the field has its keyboard")
        XCUIDevice.shared.press(.home)
        sleep(2)
        app.activate()
        XCTAssertTrue(app.staticTexts["lockTitle"].waitForExistence(timeout: 15), "the PIN screen")
        sleep(1)
        shot("verrou")
        waitForKeyboard(app, up: false, "no keyboard over the PIN screen")
        for digit in ["1", "2", "3", "4"] { press(app.buttons["key-\(digit)"]) }
        XCTAssertTrue(app.staticTexts["lockTitle"].waitForNonExistence(timeout: 15), "unlocked")
        sleep(1)
        shot("apres-le-verrou")
        press(any(app, "chatField"))
        waitForKeyboard(app, up: true, "the field still takes the keyboard")
    }

    /// Every key of the PIN can be reached, at the largest text and with the phone on its side.
    @MainActor
    func testThePinCanAlwaysBeTyped() throws {
        let app = launchSignedIn(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        XCUIDevice.shared.press(.home)
        sleep(2)
        app.activate()
        XCTAssertTrue(app.staticTexts["lockTitle"].waitForExistence(timeout: 15), "the PIN screen")
        for side in [UIDeviceOrientation.portrait, .landscapeLeft] {
            XCUIDevice.shared.orientation = side
            sleep(1)
            shot("verrou-\(side == .portrait ? "debout" : "couche")")
            for digit in ["1", "0"] {
                let key = app.buttons["key-\(digit)"]
                func isThere() -> Bool { key.exists && key.isHittable && app.frame.contains(key.frame) }
                for _ in 0..<8 where !isThere() {
                    // Under the edge, a key may not be in the tree at all.
                    let up = !key.exists || key.frame.midY > app.frame.midY
                    app.coordinate(withNormalizedOffset: CGVector(dx: 0.96, dy: up ? 0.7 : 0.4)).press(
                        forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.96, dy: up ? 0.4 : 0.7)),
                        withVelocity: .slow, thenHoldForDuration: 0.2)
                }
                XCTAssertTrue(isThere(), "\(digit), \(side.rawValue)")
            }
        }
    }

    /// At the largest text the agenda's week fits the screen, and a mail opened in the tab under it has its back button.
    @MainActor
    func testTheLargestTextStaysOnTheScreen() throws {
        let app = launchSignedIn(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        press(app.buttons["tab-agenda"])
        for day in ["weekDay-0", "weekDay-6"] {
            XCTAssertTrue(app.buttons[day].waitForExistence(timeout: 20))
            XCTAssertTrue(app.frame.contains(app.buttons[day].frame), "\(day) at \(app.buttons[day].frame)")
        }
        shot("agenda-tres-grand-texte")
        press(app.buttons["tab-mail"])
        press(app.staticTexts["Dîner samedi ?"].firstMatch)
        let back = app.buttons["backButton"]
        XCTAssertTrue(back.waitForExistence(timeout: 20))
        sleep(1)
        XCTAssertTrue(app.frame.contains(back.frame), "the back button at \(back.frame)")
    }

    // MARK: A person in a hurry

    /// Taps, swipes, tabs, notifications, rotations, the lock, the network, in an order drawn from a seed: the app must be alive
    /// after each one, and there must be a way back to a list. A run says its seed. Longer ones:
    /// `TEST_RUNNER_STABILITY_SEEDS=1,2,3 TEST_RUNNER_STABILITY_STEPS=200 xcodebuild test-without-building ...`.
    @MainActor
    func testAPersonInAHurry() throws {
        let environment = ProcessInfo.processInfo.environment
        let seeds = (environment["STABILITY_SEEDS"] ?? "7").split(separator: ",").compactMap { UInt64($0) }
        let steps = Int(environment["STABILITY_STEPS"] ?? "") ?? 25
        for seed in seeds {
            XCTAssertTrue(MockServerControl.reset())
            XCTAssertTrue(MockServerControl.attachEveryKindOfFile())
            XCTAssertTrue(MockServerControl.enableRooms())
            // One run in three at the largest text.
            let large = seed % 3 == 0
            let app = launchSignedIn(
                extra: [
                    "-callFakeMedia", "-voiceFakeRecorder", "-uiTestChat", "b1000000-0000-4000-8000-000000000001",
                    "-uiTestMail", "c1a20003-3b4c-4d5e-9f6a-7b8c9d0e1f2a",
                ] + (large ? ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] : []))
            var hurry = Hurry(seed: seed)
            for step in 1...steps {
                act(app, &hurry)
                XCTAssertNotEqual(app.state, .notRunning, "the app is gone: \(hurry.story)")
                if step.isMultiple(of: 8) || step == steps { findTheWayOut(app, hurry) }
            }
            print("STAB seed \(seed): \(steps) steps, alive, a way out each time")
            _ = MockServerControl.setOnline(true)
            XCUIDevice.shared.orientation = .portrait
            app.terminate()
        }
    }

    /// The draw (SplitMix64) and what was done so far.
    private struct Hurry: RandomNumberGenerator {
        let seed: UInt64
        var state: UInt64
        var done: [String] = []
        var story: String { "seed \(seed), \(done.suffix(20).joined(separator: " > "))" }

        init(seed: UInt64) { (self.seed, state) = (seed, seed) }

        mutating func next() -> UInt64 {
            state &+= 0x9E37_79B9_7F4A_7C15
            var z = state
            z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
            z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
            return z ^ (z >> 31)
        }
    }

    @MainActor
    private func act(_ app: XCUIApplication, _ hurry: inout Hurry) {
        func point(_ x: Double, _ y: Double) -> XCUICoordinate { app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)) }
        let (x, y) = (Double.random(in: 0.05...0.95, using: &hurry), Double.random(in: 0.08...0.93, using: &hurry))
        switch Int.random(in: 0..<100, using: &hurry) {
        case 0..<38:
            hurry.done.append(String(format: "tap %.2f %.2f", x, y))
            point(x, y).tap()
        case 38..<43:
            hurry.done.append(String(format: "double tap %.2f %.2f", x, y))
            point(x, y).doubleTap()
        case 43..<47:
            hurry.done.append(String(format: "long press %.2f %.2f", x, y))
            point(x, y).press(forDuration: 0.7)
        case 47..<62:
            let end = (Double.random(in: 0.05...0.95, using: &hurry), Double.random(in: 0.12...0.9, using: &hurry))
            hurry.done.append(String(format: "drag %.2f %.2f to %.2f %.2f", x, y, end.0, end.1))
            point(x, y).press(forDuration: 0.03, thenDragTo: point(end.0, end.1), withVelocity: .fast, thenHoldForDuration: 0)
        case 62..<67:
            hurry.done.append("swipe back")
            point(0.002, 0.5).press(forDuration: 0.03, thenDragTo: point(0.8, 0.5), withVelocity: .fast, thenHoldForDuration: 0)
        case 67..<77:
            let tab = ["mail", "agenda", "chat"].randomElement(using: &hurry) ?? "mail"
            hurry.done.append("tab \(tab)")
            let button = app.buttons["tab-\(tab)"]
            if button.exists, button.isHittable { button.tap() }
        case 77..<84:
            let link = ["chat", "mail", "widget", "reminder"].randomElement(using: &hurry) ?? "chat"
            hurry.done.append("notification \(link)")
            openLink(link)
        case 84..<88:
            let row = app.buttons.matching(NSPredicate(format: "label ENDSWITH 'ko' OR label ENDSWITH 'octets'"))
            let index = Int.random(in: 0..<Self.files.count, using: &hurry)
            hurry.done.append("attachment \(index)")
            let card = row.element(boundBy: index)
            if card.exists, card.isHittable { card.tap() }
        case 88..<91:
            hurry.done.append("typing")
            if keyboardIsUp(app) { app.keyboards.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.3)).tap() }
        case 91..<94:
            let side: UIDeviceOrientation = [.portrait, .landscapeLeft, .landscapeRight].randomElement(using: &hurry) ?? .portrait
            hurry.done.append("turn \(side.rawValue)")
            XCUIDevice.shared.orientation = side
        case 94..<97:
            hurry.done.append("away and back")
            XCUIDevice.shared.press(.home)
            app.activate()
        default:
            let online = Bool.random(using: &hurry)
            hurry.done.append(online ? "online" : "offline")
            _ = MockServerControl.setOnline(online)
        }
        // A link followed, a call placed: back to the app.
        if app.state == .runningBackground || app.state == .runningBackgroundSuspended { app.activate() }
    }

    /// What closes the screens of the app, the most local first.
    private static let exits = [
        "discardAndClose", "deleteDraftAndClose", "actionSheetCancel", "previewClose", "chatImageClose", "callViewerClose", "callAudioClose",
        "callCameraClose", "callEndedClose", "callMinimize", "closeEditorButton", "profileCloseButton", "decorationCloseButton",
        "cancelComposeButton", "cancelEventButton", "cancelContactButton", "searchCancelButton", "selectionDoneButton", "backButton",
    ]
    private static let exitLabels = ["Annuler", "Fermer", "Terminé", "OK", "Refuser", "Retour", "Cancel", "Close", "Done", "Back"]

    /// From wherever the taps led, back to the bar of the tabs, by the buttons and gestures a person has.
    @MainActor
    private func findTheWayOut(_ app: XCUIApplication, _ hurry: Hurry) {
        _ = MockServerControl.setOnline(true)
        XCUIDevice.shared.orientation = .portrait
        let bar = app.buttons["tab-mail"]
        let system = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons
        var tried: [String] = []
        for _ in 0..<20 {
            if app.state != .runningForeground { app.activate() }
            if system.count > 0 { tried.append("alert"); system.element(boundBy: system.count - 1).tap(); continue }
            // A tap on the sign-out of the PIN screen: in again.
            if app.buttons["scanQRButton"].exists {
                tried.append("sign in")
                app.buttons["scanQRButton"].tap()
                _ = bar.waitForExistence(timeout: 30)
                continue
            }
            if app.staticTexts["lockTitle"].exists {
                tried.append("PIN")
                // What the taps already typed goes first.
                for _ in 0..<3 { app.buttons["Effacer"].tap() }
                for digit in ["1", "2", "3", "4"] { app.buttons["key-\(digit)"].tap() }
                _ = app.staticTexts["lockTitle"].waitForNonExistence(timeout: 10)
                continue
            }
            if bar.exists, bar.isHittable, !keyboardIsUp(app) {
                tried.append("tab")
                bar.tap()
                // The tab may still have a mail open: its own way out is next.
                if any(app, "composeButton").waitForExistence(timeout: 5) { return }
                continue
            }
            // The list read downward folds its bar: up again.
            if !bar.exists, any(app, "composeButton").exists, any(app, "composeButton").isHittable { tried.append("up"); app.swipeDown(); continue }
            // A menu has no button: a tap beside it.
            if any(app, "themedMenu").exists {
                tried.append("beside the menu")
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.97)).tap()
                if any(app, "themedMenu").waitForNonExistence(timeout: 2) { continue }
            }
            if let exit = Self.exits.lazy.map({ app.buttons[$0].firstMatch }).first(where: { $0.exists && $0.isHittable }) {
                tried.append(exit.identifier)
                exit.tap()
                continue
            }
            let named = app.buttons.matching(NSPredicate(format: "label IN %@", Self.exitLabels)).allElementsBoundByIndex
            if let exit = named.first(where: \.isHittable) { tried.append(exit.label); exit.tap(); continue }
            let back = app.navigationBars.buttons.element(boundBy: 0)
            if back.exists, back.isHittable { tried.append("bar: \(back.label)"); back.tap(); continue }
            // By its place: back from the agenda, XCTest finds the hidden tab over it, where a finger does not.
            let selected = app.buttons["selectionDoneButton"]
            if selected.exists, app.state == .runningForeground, !app.buttons["backButton"].exists {
                tried.append("selection")
                selected.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                if selected.waitForNonExistence(timeout: 2) { continue }
            }
            // A shared screen in full screen: a tap brings its bar back.
            if tried.last == "swipe down" { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
            tried.append("swipe down")
            app.swipeDown(velocity: .fast)
        }
        shot("sans-issue-\(hurry.seed)")
        print(app.debugDescription)
        XCTFail("no way out: \(hurry.story), tried \(tried)")
    }
}
