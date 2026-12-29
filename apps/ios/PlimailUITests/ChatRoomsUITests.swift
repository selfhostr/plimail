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

    /// The long press on a room of the list.
    @MainActor
    private func openMenu(_ app: XCUIApplication, of room: String) {
        let row = element(app, "room-\(room)")
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.press(forDuration: 1)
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

    /// The phone shares its screen: the button asks (the fake media starts at once, iOS's own sheet cannot be driven here),
    /// says it is on, and stops it. Six buttons stay inside a small phone's width.
    @MainActor
    func testShareTheScreenFromTheCall() throws {
        let app = launchSignedIn(extra: ["-appearance", "dark"])
        openChat(app)
        join(app, "Café")
        XCTAssertTrue(app.staticTexts["callStatus"].waitForLabelContaining("Connecté"), "connected")
        let share = app.buttons["callScreenShare"]
        XCTAssertTrue(share.waitForLabel("Partager l'écran"))
        screenshot("call-share-off")
        share.tap()
        XCTAssertTrue(share.waitForLabel("Arrêter le partage d'écran"), "the button says the sharing is on")
        screenshot("call-share-on")
        let width = app.windows.firstMatch.frame.width
        for id in ["callMic", "callDeafen", "callCamera", "callScreenShare", "callRoute", "callLeave"] {
            let frame = app.buttons[id].frame
            XCTAssertTrue(frame.minX >= 0 && frame.maxX <= width, "\(id) is inside the screen: \(frame)")
        }
        share.tap()
        XCTAssertTrue(share.waitForLabel("Partager l'écran"), "stopped")
        app.buttons["callLeave"].tap()
        XCTAssertTrue(element(app, "callScreen").waitForDisappearance(timeout: 10))
    }

    /// The people of a room wear their chat photo, in the list (without entering) and in the call; the initial otherwise.
    @MainActor
    func testThePeopleOfARoomWearTheirPhoto() throws {
        let app = launchSignedIn(extra: ["-appearance", "light"])
        openChat(app)
        let cafe = element(app, "room-Café")
        XCTAssertTrue(cafe.waitForExistence(timeout: 20))
        XCTAssertTrue(cafe.descendants(matching: .any)["avatarPhoto"].waitForExistence(timeout: 15), "Camille's photo in the list")
        XCTAssertTrue(cafe.descendants(matching: .any)["avatarInitial"].exists, "marc has none: his initial")
        screenshot("rooms-list-photos")
        join(app, "Café")
        XCTAssertTrue(app.staticTexts["Alex Martin (vous)"].waitForExistence(timeout: 10))
        XCTAssertTrue(
            element(app, "callPerson-Camille Roy").descendants(matching: .any)["avatarPhoto"].waitForExistence(timeout: 15),
            "Camille's photo in the call")
        XCTAssertTrue(element(app, "callPerson-marc").descendants(matching: .any)["avatarInitial"].exists)
        screenshot("call-photos")
    }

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
        openMenu(app, of: "Jeux")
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
        openMenu(app, of: "Jeux2")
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
        openMenu(app, of: "Café")
        XCTAssertTrue(app.buttons["roomHide-Café"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["roomEditAction"].exists, "only managers change a room")
        app.buttons["roomHide-Café"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 4)).tap()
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

/// The bots of the chat (specs/api/chat-bots.md): the quiet channel, the badge, the completion, the notice of a command typed
/// elsewhere, and the bot's tile in a room.
final class ChatBotsUITests: XCTestCase {
    private var mockURL: String { MockServerControl.url }

    override func setUp() {
        continueAfterFailure = false
        XCTAssertTrue(MockServerControl.reset())
    }

    @MainActor
    private func launch(extra: [String] = []) -> XCUIApplication {
        XCTAssertTrue(MockServerControl.enableRooms())
        XCTAssertTrue(MockServerControl.enableBots())
        let app = XCUIApplication()
        let pairing = "\(mockURL)/qr#pair=" + "pair" + String(repeating: "A", count: 39)
        app.launchArguments += [
            "-reset", "-AppleLanguages", "(fr)", "-AppleLocale", "fr_FR", "-qrPayload", pairing, "-toastSeconds", "10",
            "-callFakeMedia", "-callFakeBot",
        ] + extra
        app.launch()
        let scan = app.buttons["scanQRButton"]
        XCTAssertTrue(scan.waitForExistence(timeout: 15))
        scan.tap()
        XCTAssertTrue(app.buttons["tab-mail"].waitForExistence(timeout: 45))
        app.buttons["tab-chat"].tap()
        XCTAssertTrue(app.staticTexts["chatTitle"].waitForExistence(timeout: 20))
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id] }

    /// The bots are the last of the list, which draws only what is near the screen.
    @MainActor
    private func botRow(_ app: XCUIApplication) -> XCUIElement {
        XCTAssertTrue(element(app, "room-Café").waitForExistence(timeout: 20))
        let row = element(app, "chat-bots")
        for _ in 0..<5 where !(row.exists && row.isHittable) { app.collectionViews.firstMatch.swipeUp() }
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        return row
    }

    @MainActor
    private func tapWhenReady(_ element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: 20), "\(element)")
        for _ in 0..<20 where !element.isHittable { usleep(300_000) }
        element.tap()
    }

    @MainActor
    func testTheBotChannelIsQuietAndItsMessagesCarryABadge() throws {
        let app = launch()
        let row = botRow(app)
        XCTAssertFalse(row.label.contains("non lus"), row.label)
        tapWhenReady(row)
        XCTAssertTrue(element(app, "chatAuthor-djsnake").waitForExistence(timeout: 20))
        XCTAssertTrue(element(app, "chatAuthor-djsnake").label.contains("Bot"))
    }

    @MainActor
    func testTypingAPrefixListsTheCommands() throws {
        let app = launch()
        tapWhenReady(botRow(app))
        let field = element(app, "chatField")
        tapWhenReady(field)
        field.typeText("!")
        XCTAssertTrue(element(app, "botCommand-!play").waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "botCommand-!skip").exists)
        field.typeText("pa")
        XCTAssertTrue(element(app, "botCommand-!pause").waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "botCommand-!play").exists)
        element(app, "botCommand-!pause").tap()
        XCTAssertFalse(element(app, "botCommands").exists, "the list goes once the command is chosen")
    }

    @MainActor
    func testACommandTypedElsewhereIsHeldBack() throws {
        let app = launch()
        // The mock's own conversations already hold a message of the user: only what is added counts.
        let before = MockServerControl.sentMessages().count
        tapWhenReady(element(app, "chat-general"))
        let field = element(app, "chatField")
        tapWhenReady(field)
        field.typeText("!play un titre")
        tapWhenReady(element(app, "chatSendButton"))
        XCTAssertTrue(element(app, "botGoToChannel").waitForExistence(timeout: 10), "the notice")
        XCTAssertEqual(MockServerControl.sentMessages().count, before, "nothing was sent")
        // Staying: the text goes where it was typed.
        element(app, "botSendHere").tap()
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline, MockServerControl.sentMessages().count == before { usleep(300_000) }
        XCTAssertEqual(MockServerControl.sentMessages().count, before + 1)
    }

    @MainActor
    func testTheNoticeCarriesTheTextToTheBotChannel() throws {
        let app = launch()
        // The mock's own conversations already hold a message of the user: only what is added counts.
        let before = MockServerControl.sentMessages().count
        tapWhenReady(element(app, "chat-general"))
        let field = element(app, "chatField")
        tapWhenReady(field)
        field.typeText("!skip")
        tapWhenReady(element(app, "chatSendButton"))
        tapWhenReady(element(app, "botGoToChannel"))
        XCTAssertTrue(element(app, "chatAuthor-djsnake").waitForExistence(timeout: 20), "the bot channel is open")
        XCTAssertEqual(element(app, "chatField").value as? String, "!skip", "the text is kept")
        XCTAssertEqual(MockServerControl.sentMessages().count, before)
    }

    @MainActor
    func testAWordThatIsNoCommandIsSentAsIs() throws {
        let app = launch()
        // The mock's own conversations already hold a message of the user: only what is added counts.
        let before = MockServerControl.sentMessages().count
        tapWhenReady(element(app, "chat-general"))
        let field = element(app, "chatField")
        tapWhenReady(field)
        field.typeText("!inconnu")
        tapWhenReady(element(app, "chatSendButton"))
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline, MockServerControl.sentMessages().count == before { usleep(300_000) }
        XCTAssertEqual(MockServerControl.sentMessages().count, before + 1)
        XCTAssertFalse(element(app, "botGoToChannel").exists)
    }

    @MainActor
    func testTheBotsTileInARoomShowsItsStatus() throws {
        let app = launch()
        tapWhenReady(element(app, "room-Café"))
        XCTAssertTrue(element(app, "callScreen").waitForExistence(timeout: 20))
        let tile = element(app, "callPerson-djsnake")
        XCTAssertTrue(tile.waitForExistence(timeout: 20))
        XCTAssertTrue(tile.label.contains("Bot") && tile.label.contains("Titre d'essai"), tile.label)
        XCTAssertTrue(element(app, "callBotLink-djsnake").exists, "an https status is a link")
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
