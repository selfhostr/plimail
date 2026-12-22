import XCTest

/// The voice rooms of the Messagerie tab against `MockServer/server.mjs` (specs/api/chat-rooms.md): the section of the list,
/// making, changing and deleting a room, the call screen and its bar, the managers' actions, the refusals and the shared
/// screen. The simulator has no microphone and the mock no media server: `-callFakeMedia` brings a stand-in (Camille speaks
/// by turns, marc shares his screen). No test here pretends to hear sound.
final class ChatRoomsUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }
    private let camille = "a1000000-0000-4000-8000-000000000002"

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset(), "the mock API answers \(MockServerControl.url)/__mock/reset")
    }

    @MainActor
    private func launchSignedIn(extra: [String] = [], rooms: Bool = true) -> XCUIApplication {
        if rooms { XCTAssertTrue(MockServerControl.enableRooms()) }
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10",
            "-callFakeMedia",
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
    private func openChat(_ app: XCUIApplication) {
        tapWhenReady(app.buttons["tab-chat"])
        XCTAssertTrue(app.staticTexts["chatTitle"].waitForExistence(timeout: 20))
    }

    @MainActor
    private func join(_ app: XCUIApplication, _ room: String) {
        tapWhenReady(element(app, "room-\(room)"))
        XCTAssertTrue(element(app, "callScreen").waitForExistence(timeout: 20), "the call screen opens")
    }

    // MARK: The list

    @MainActor
    func testWithoutRoomsOnTheServerNothingChanges() throws {
        let app = launchSignedIn(rooms: false)
        openChat(app)
        XCTAssertTrue(element(app, "chat-general").waitForExistence(timeout: 20))
        XCTAssertFalse(element(app, "newRoomButton").exists)
        XCTAssertFalse(app.staticTexts["Salons vocaux"].exists)
    }

    @MainActor
    func testTheListShowsWhoIsInEachRoom() throws {
        let app = launchSignedIn(extra: ["-appearance", "light"])
        openChat(app)
        let cafe = element(app, "room-Café")
        XCTAssertTrue(cafe.waitForExistence(timeout: 20))
        XCTAssertTrue(cafe.label.contains("Camille Roy") && cafe.label.contains("marc"), cafe.label)
        XCTAssertTrue(cafe.label.contains("Micro coupé") && cafe.label.contains("Partage son écran"), cafe.label)
        // A room that is limited says how full it is; a room the user may not enter has a lock and no people.
        XCTAssertTrue(element(app, "room-Réunion").label.contains("1 sur 3"), element(app, "room-Réunion").label)
        let locked = element(app, "room-Privé")
        XCTAssertTrue(locked.label.contains("Réservé aux membres"), locked.label)
        XCTAssertFalse(locked.label.contains("Sophie"))
        screenshot("rooms-list-light")
    }

    @MainActor
    func testTheListFollowsTheRoomsFrame() throws {
        let app = launchSignedIn()
        openChat(app)
        XCTAssertTrue(element(app, "room-Café").waitForExistence(timeout: 20))
        XCTAssertFalse(element(app, "room-Café").label.contains("Sophie"))
        XCTAssertTrue(MockServerControl.sophieJoinsCafe())
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline, !element(app, "room-Café").label.contains("Sophie Blanc") { usleep(300_000) }
        XCTAssertTrue(element(app, "room-Café").label.contains("Sophie Blanc"), "the frame brings her in")
    }

    // MARK: Making, changing, deleting

    @MainActor
    func testMakeChangeAndDeleteARoom() throws {
        let app = launchSignedIn()
        openChat(app)
        tapWhenReady(element(app, "newRoomButton"))
        let name = app.textFields["roomEditName"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "roomEditSave").isEnabled, "a name is needed")
        name.tap()
        name.typeText("Jeux")
        tapWhenReady(element(app, "roomAccess"))
        tapWhenReady(app.buttons["Membres seulement"])
        tapWhenReady(element(app, "roomMember-camille"))
        let limit = app.textFields["roomLimit"]
        limit.tap()
        limit.typeText("1")
        XCTAssertFalse(element(app, "roomEditSave").isEnabled, "1 is not a limit")
        limit.typeText(String(XCUIKeyboardKey.delete.rawValue) + "4")
        screenshot("room-editor")
        tapWhenReady(element(app, "roomEditSave"))
        XCTAssertTrue(element(app, "room-Jeux").waitForExistence(timeout: 20), "the room is in the list")
        let made = MockServerControl.rooms().first { $0["name"] as? String == "Jeux" }
        XCTAssertEqual(made?["access"] as? String, "members")
        XCTAssertEqual(made?["limit"] as? Int, 4)
        XCTAssertTrue((made?["memberIds"] as? [String])?.contains(camille) == true)

        // Changed: renamed, open to everyone.
        tapWhenReady(element(app, "roomMenu-Jeux"))
        tapWhenReady(app.buttons["roomEditAction"])
        let rename = app.textFields["roomEditName"]
        XCTAssertTrue(rename.waitForExistence(timeout: 10))
        XCTAssertEqual(rename.value as? String, "Jeux")
        rename.tap()
        rename.typeText("2")
        tapWhenReady(element(app, "roomAccess"))
        tapWhenReady(app.buttons["Tout le monde"])
        tapWhenReady(element(app, "roomEditSave"))
        XCTAssertTrue(element(app, "room-Jeux2").waitForExistence(timeout: 20))
        XCTAssertEqual(MockServerControl.rooms().first { $0["name"] as? String == "Jeux2" }?["access"] as? String, "org")

        // Deleted, after the confirmation.
        tapWhenReady(element(app, "roomMenu-Jeux2"))
        tapWhenReady(app.buttons["roomDeleteAction"])
        tapWhenReady(app.buttons["roomDeleteConfirm"])
        XCTAssertTrue(element(app, "room-Jeux2").waitForDisappearance(timeout: 20))
        XCTAssertNil(MockServerControl.rooms().first { $0["name"] as? String == "Jeux2" })
    }

    @MainActor
    func testANameAlreadyTakenIsSaid() throws {
        let app = launchSignedIn()
        openChat(app)
        tapWhenReady(element(app, "newRoomButton"))
        let name = app.textFields["roomEditName"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        name.tap()
        name.typeText("café")
        tapWhenReady(element(app, "roomEditSave"))
        let error = element(app, "roomEditError")
        XCTAssertTrue(error.waitForExistence(timeout: 15))
        XCTAssertEqual(error.label, "Un salon porte déjà ce nom.")
    }

    // MARK: The call

    @MainActor
    func testJoinTalkAndLeave() throws {
        let app = launchSignedIn(extra: ["-appearance", "dark"])
        openChat(app)
        join(app, "Café")
        XCTAssertEqual(element(app, "callTitle").label, "Café")
        XCTAssertTrue(app.staticTexts["callStatus"].waitForLabelContaining("Connecté"), "connected")
        XCTAssertEqual(MockServerControl.roomActions(), ["join:Café"])
        // The people, the user first; Camille speaks by turns, marc is muted.
        XCTAssertTrue(app.staticTexts["Alex Martin (vous)"].waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "callPerson-marc").label.contains("Micro coupé"))
        XCTAssertTrue(element(app, "callPerson-marc").label.contains("Partage son écran"))
        var spoke = false
        let deadline = Date().addingTimeInterval(12)
        while Date() < deadline, !spoke {
            spoke = element(app, "callPerson-Camille Roy").label.contains("Parle")
            usleep(200_000)
        }
        XCTAssertTrue(spoke, "the speaking ring shows on Camille")
        // The microphone opens at once (the fake grants it), and the button toggles it.
        let mic = app.buttons["callMic"]
        XCTAssertTrue(mic.waitForLabel("Couper le micro"))
        mic.tap()
        XCTAssertTrue(mic.waitForLabel("Réactiver le micro"))
        mic.tap()
        XCTAssertTrue(mic.waitForLabel("Couper le micro"))
        let deafen = app.buttons["callDeafen"]
        deafen.tap()
        XCTAssertTrue(deafen.waitForLabel("Réactiver le son"))
        XCTAssertTrue(mic.waitForLabel("Réactiver le micro"), "deafening closes the microphone too")
        deafen.tap()
        XCTAssertTrue(deafen.waitForLabel("Couper le son"))
        XCTAssertTrue(app.buttons["callRoute"].exists, "the audio route")
        screenshot("call-dark")
        // Minimised: the bar follows on the other tabs.
        app.buttons["callMinimize"].tap()
        XCTAssertTrue(element(app, "callBar").waitForExistence(timeout: 10))
        app.buttons["tab-mail"].tap()
        XCTAssertTrue(element(app, "callBar").exists, "the bar is on the mail too")
        screenshot("call-bar-mail-dark")
        let barMic = app.buttons["callBarMic"]
        barMic.tap()
        app.buttons["callBarOpen"].tap()
        XCTAssertTrue(element(app, "callScreen").waitForExistence(timeout: 10))
        app.buttons["callLeave"].tap()
        XCTAssertTrue(element(app, "callScreen").waitForDisappearance(timeout: 10))
        XCTAssertFalse(element(app, "callBar").exists, "no call, no bar")
    }

    @MainActor
    func testARefusedMicrophoneMeansListeningOnly() throws {
        let app = launchSignedIn(extra: ["-callFakeMicDenied"])
        openChat(app)
        join(app, "Café")
        let notice = element(app, "callNotice")
        XCTAssertTrue(notice.waitForExistence(timeout: 15))
        XCTAssertTrue(notice.label.contains("vous écoutez seulement"), notice.label)
        XCTAssertTrue(app.buttons["callMic"].waitForLabel("Réactiver le micro"))
        app.buttons["callNoticeClose"].tap()
        XCTAssertTrue(notice.waitForDisappearance(timeout: 5))
    }

    @MainActor
    func testRefusalsAreSaid() throws {
        let app = launchSignedIn()
        openChat(app)
        // Full: the server answers 409.
        tapWhenReady(element(app, "room-Plein"))
        let text = element(app, "callEndedText")
        XCTAssertTrue(text.waitForExistence(timeout: 20))
        XCTAssertEqual(text.label, "Le salon est plein.")
        app.buttons["callEndedClose"].tap()
        XCTAssertTrue(element(app, "callScreen").waitForDisappearance(timeout: 10))
        // A room with a lock: said at once, no call.
        tapWhenReady(element(app, "room-Privé"))
        XCTAssertTrue(app.staticTexts["Ce salon est réservé à ses membres."].waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "callScreen").exists)
        // Too many joins, then the media server down.
        XCTAssertTrue(MockServerControl.failRoomJoins(429))
        tapWhenReady(element(app, "room-Café"))
        XCTAssertTrue(element(app, "callEndedText").waitForExistence(timeout: 20))
        XCTAssertEqual(element(app, "callEndedText").label, "Trop de tentatives. Réessayez dans un instant.")
        app.buttons["callEndedClose"].tap()
        XCTAssertTrue(MockServerControl.failRoomJoins(502))
        tapWhenReady(element(app, "room-Café"))
        XCTAssertTrue(element(app, "callEndedText").waitForExistence(timeout: 20))
        XCTAssertTrue(element(app, "callEndedText").label.contains("Le serveur audio ne répond pas"))
        screenshot("call-unreachable")
    }

    @MainActor
    func testBeingRemovedEndsTheCallWithTheReason() throws {
        let app = launchSignedIn(extra: ["-callFakeEvent", "removed"])
        openChat(app)
        join(app, "Café")
        let text = element(app, "callEndedText")
        XCTAssertTrue(text.waitForExistence(timeout: 20))
        XCTAssertEqual(text.label, "Un responsable vous a retiré du salon.")
    }

    @MainActor
    func testADeletedRoomEndsTheCallAndABarSaysSo() throws {
        let app = launchSignedIn(extra: ["-callFakeEvent", "deleted"])
        openChat(app)
        join(app, "Café")
        app.buttons["callMinimize"].tap()
        let bar = element(app, "callBarEnded")
        XCTAssertTrue(bar.waitForExistence(timeout: 20), "ended while minimised: the bar says why")
        XCTAssertTrue(app.staticTexts["Le salon a été supprimé."].exists)
        app.buttons["callBarDismiss"].tap()
        XCTAssertTrue(bar.waitForDisappearance(timeout: 5))
    }

    @MainActor
    func testReconnectionIsShown() throws {
        let app = launchSignedIn(extra: ["-callFakeEvent", "reconnect"])
        openChat(app)
        join(app, "Café")
        XCTAssertTrue(element(app, "callReconnecting").waitForExistence(timeout: 20), "« Reconnexion… » shows")
        XCTAssertTrue(element(app, "callReconnecting").waitForDisappearance(timeout: 20), "and goes once back")
        XCTAssertTrue(app.staticTexts["callStatus"].waitForLabelContaining("Connecté"))
    }

    // MARK: Managers

    @MainActor
    func testAManagerMutesAndRemovesSomeone() throws {
        let app = launchSignedIn()
        openChat(app)
        join(app, "Café")
        tapWhenReady(app.buttons["callPersonMenu-Camille Roy"])
        tapWhenReady(app.buttons["callMuteAction"])
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline, !MockServerControl.roomActions().contains("mute:\(camille)") { usleep(300_000) }
        XCTAssertTrue(MockServerControl.roomActions().contains("mute:\(camille)"))
        tapWhenReady(app.buttons["callPersonMenu-Camille Roy"])
        tapWhenReady(app.buttons["callRemoveAction"])
        tapWhenReady(app.buttons["callRemoveConfirm"])
        let removed = Date().addingTimeInterval(10)
        while Date() < removed, !MockServerControl.roomActions().contains("remove:\(camille)") { usleep(300_000) }
        XCTAssertTrue(MockServerControl.roomActions().contains("remove:\(camille)"))
    }

    @MainActor
    func testAMemberHasNoManagerActions() throws {
        XCTAssertTrue(MockServerControl.setChatRole("member"))
        let app = launchSignedIn()
        openChat(app)
        XCTAssertTrue(element(app, "room-Café").waitForExistence(timeout: 20))
        XCTAssertFalse(element(app, "roomMenu-Café").exists, "only managers get the room's menu")
        join(app, "Café")
        tapWhenReady(app.buttons["callPersonMenu-Camille Roy"])
        XCTAssertTrue(app.buttons["callVolumeAction"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["callMuteAction"].exists)
        XCTAssertFalse(app.buttons["callRemoveAction"].exists)
    }

    @MainActor
    func testVolumeOfOnePerson() throws {
        let app = launchSignedIn()
        openChat(app)
        join(app, "Café")
        tapWhenReady(app.buttons["callPersonMenu-Camille Roy"])
        tapWhenReady(app.buttons["callVolumeAction"])
        let slider = app.sliders["callVolume-Camille Roy"]
        XCTAssertTrue(slider.waitForExistence(timeout: 5))
        slider.adjust(toNormalizedSliderPosition: 0.3)
        XCTAssertTrue(slider.value as? String != "100 %", "the volume moved: \(String(describing: slider.value))")
    }

    // MARK: A shared screen

    @MainActor
    func testWatchASharedScreenZoomAndFullScreen() throws {
        let app = launchSignedIn()
        openChat(app)
        join(app, "Café")
        tapWhenReady(app.buttons["callWatch-marc"])
        let surface = element(app, "callViewerSurface")
        XCTAssertTrue(surface.waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "callFakeScreen").exists)
        screenshot("viewer")
        surface.doubleTap()
        surface.pinch(withScale: 1.5, velocity: 1)
        // One tap hides the buttons (full screen), another brings them back.
        surface.tap()
        XCTAssertTrue(app.buttons["callViewerClose"].waitForDisappearance(timeout: 5))
        surface.tap()
        XCTAssertTrue(app.buttons["callViewerClose"].waitForExistence(timeout: 5))
        app.buttons["callViewerFullscreen"].tap()
        XCTAssertTrue(app.buttons["callViewerClose"].waitForDisappearance(timeout: 5))
        surface.tap()
        app.buttons["callViewerClose"].tap()
        XCTAssertTrue(surface.waitForDisappearance(timeout: 10))
        XCTAssertTrue(element(app, "callScreen").exists, "back on the call")
    }
}

extension XCUIElement {
    /// True once the label contains `text`.
    func waitForLabelContaining(_ text: String, timeout: TimeInterval = 15) -> Bool {
        let predicate = NSPredicate(format: "label CONTAINS %@", text)
        return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: self)], timeout: timeout)
            == .completed
    }
}
