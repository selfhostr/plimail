import XCTest

/// The voice notes of the chat against `MockServer/server.mjs` (specs/api/chat-voice.md): record with the fake recorder
/// (`-voiceFakeRecorder`, no microphone in the simulator), listen, send; the player, the transcription pushed by the
/// `voice` frame, the summary; a refused microphone; an interruption; a server before v2.2.
final class ChatVoiceUITests: XCTestCase {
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
            "-voiceFakeRecorder",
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
    private func openGeneral(_ app: XCUIApplication) {
        tapWhenReady(app.buttons["tab-chat"])
        tapWhenReady(app.descendants(matching: .any)["chat-general"])
        XCTAssertTrue(app.staticTexts["chatThreadTitle"].waitForExistence(timeout: 20))
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id] }

    /// The transcription texts of the thread (their label is « Transcription : … »).
    @MainActor
    private func transcripts(_ app: XCUIApplication) -> [String] {
        app.staticTexts.matching(identifier: "voiceTranscript").allElementsBoundByIndex.map { $0.label }
    }

    @MainActor
    private func waitForTranscript(_ app: XCUIApplication, containing text: String, timeout: TimeInterval = 20) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if transcripts(app).contains(where: { $0.contains(text) }) { return true }
            usleep(300_000)
        }
        return false
    }

    /// Records two seconds with the fake recorder and lands on the take.
    @MainActor
    private func record(_ app: XCUIApplication, seconds: UInt32 = 2) {
        tapWhenReady(app.buttons["chatMicButton"])
        XCTAssertTrue(app.staticTexts["voiceTimer"].waitForExistence(timeout: 10), "the recorder is open and counts")
        sleep(seconds)
        tapWhenReady(app.buttons["voiceStop"])
        XCTAssertTrue(app.buttons["voiceReviewPlay"].waitForExistence(timeout: 10), "the take can be listened to")
    }

    @MainActor
    func testRecordListenAndSend() throws {
        XCTAssertTrue(MockServerControl.setVoice("hold"))
        let app = launchSignedIn(extra: ["-appearance", "light"])
        openGeneral(app)
        XCTAssertTrue(app.buttons["chatMicButton"].exists, "the microphone takes the send button's place")
        XCTAssertFalse(app.buttons["chatSendButton"].exists)
        tapWhenReady(app.buttons["chatMicButton"])
        XCTAssertTrue(app.staticTexts["voiceTimer"].waitForExistence(timeout: 10))
        sleep(2)
        screenshot("voice-recording-light")
        tapWhenReady(app.buttons["voiceStop"])
        let play = app.buttons["voiceReviewPlay"]
        XCTAssertTrue(play.waitForExistence(timeout: 10))
        screenshot("voice-review-light")
        play.tap()
        XCTAssertTrue(play.waitForLabel("Pause"), "plays")
        play.tap()
        tapWhenReady(app.buttons["voiceSend"])
        XCTAssertTrue(app.staticTexts["voiceTranscribing"].waitForExistence(timeout: 15), "« Transcription… » under the sent note")
        screenshot("voice-pending-light")
        XCTAssertTrue(MockServerControl.resolveVoice())
        XCTAssertTrue(waitForTranscript(app, containing: "Je confirme pour jeudi"), "the voice frame brings the text")
        XCTAssertFalse(app.staticTexts["voiceTranscribing"].exists)
        XCTAssertFalse(app.buttons["voiceSummarize"].exists, "a short note is not summarised")
        let uploads = MockServerControl.voiceUploads()
        XCTAssertEqual(uploads.count, 1)
        XCTAssertEqual(uploads.first?["type"] as? String, "audio/mp4")
        XCTAssertEqual(uploads.first?["bars"] as? Int, 64)
        XCTAssertGreaterThanOrEqual(uploads.first?["durationMs"] as? Int ?? 0, 1500)
        XCTAssertFalse(element(app, "voiceBar").exists)
        XCTAssertTrue(app.buttons["chatMicButton"].waitForExistence(timeout: 5), "the composer is back")
    }

    @MainActor
    func testCancelThrowsTheTakeAway() throws {
        let app = launchSignedIn()
        openGeneral(app)
        record(app, seconds: 1)
        tapWhenReady(app.buttons["voiceCancel"])
        XCTAssertTrue(app.buttons["chatMicButton"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["voiceReviewPlay"].exists)
        XCTAssertEqual(MockServerControl.voiceUploads().count, 0, "nothing was sent")
    }

    @MainActor
    func testPlayerSpeedsOneNoteAtATimeAndTheTranscriptions() throws {
        XCTAssertTrue(MockServerControl.seedVoiceNotes())
        let app = launchSignedIn(extra: ["-appearance", "light"])
        openGeneral(app)
        let plays = app.buttons.matching(identifier: "voicePlay")
        XCTAssertTrue(plays.element(boundBy: 0).waitForExistence(timeout: 20))
        XCTAssertEqual(plays.count >= 4, true, "the four seeded notes are in the thread")
        // The thread opens on the newest: the pending note is the last one.
        XCTAssertTrue(app.staticTexts["voiceTranscribing"].waitForExistence(timeout: 10), "« Transcription… »")
        XCTAssertTrue(app.staticTexts["voiceFailed"].exists, "a failed transcription is said discreetly")
        screenshot("voice-player-light")

        // Speed: 1×, 1,5×, 2×, 1×.
        let speed = app.buttons.matching(identifier: "voiceSpeed").element(boundBy: 0)
        let first = speed.label
        speed.tap()
        XCTAssertNotEqual(speed.label, first)
        XCTAssertTrue(speed.label.contains("1,5×"), speed.label)
        speed.tap()
        XCTAssertTrue(speed.label.contains("2×"), speed.label)
        speed.tap()
        XCTAssertTrue(speed.label.contains("1×"), speed.label)

        // One at a time.
        let a = plays.element(boundBy: 0), b = plays.element(boundBy: 1)
        tapWhenReady(a)
        XCTAssertTrue(a.waitForLabel("Pause"), "the first plays")
        tapWhenReady(b)
        XCTAssertTrue(b.waitForLabel("Pause"), "the second plays")
        XCTAssertTrue(a.waitForLabel("Lire"), "and the first stopped")
        b.tap()
        XCTAssertTrue(b.waitForLabel("Lire"), "pause")

        // The pending note is transcribed by the `voice` frame.
        XCTAssertTrue(MockServerControl.resolveVoice())
        let gone = NSPredicate(format: "exists == false")
        expectation(for: gone, evaluatedWith: app.staticTexts["voiceTranscribing"])
        waitForExpectations(timeout: 15)
    }

    @MainActor
    func testLongTranscriptionFoldsAndCanBeSummarised() throws {
        XCTAssertTrue(MockServerControl.seedVoiceNotes())
        let app = launchSignedIn(extra: ["-appearance", "light"])
        openGeneral(app)
        let showAll = app.buttons["voiceShowAll"]
        XCTAssertTrue(showAll.waitForExistence(timeout: 20), "the long text is folded after three lines")
        XCTAssertEqual(showAll.label, "Afficher tout")
        XCTAssertEqual(app.buttons.matching(identifier: "voiceSummarize").count, 1, "only the long note offers « Résumer »")
        screenshot("voice-transcript-light")
        showAll.tap()
        XCTAssertTrue(app.buttons["voiceShowAll"].label == "Réduire")
        tapWhenReady(app.buttons["voiceSummarize"])
        XCTAssertTrue(element(app, "voiceSummary").waitForExistence(timeout: 15), "the summary shows under the text")
        XCTAssertFalse(app.buttons["voiceSummarize"].exists)
        screenshot("voice-summary-light")
    }

    @MainActor
    func testSummaryRefusedByTheQuotaSaysSo() throws {
        XCTAssertTrue(MockServerControl.seedVoiceNotes())
        XCTAssertTrue(MockServerControl.setVoice("aiquota"))
        let app = launchSignedIn()
        openGeneral(app)
        tapWhenReady(app.buttons["voiceSummarize"])
        XCTAssertTrue(app.staticTexts["voiceSummaryError"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["voiceSummarize"].exists, "it can be tried again")
    }

    @MainActor
    func testDeniedMicrophoneSaysSoAndOffersSettings() throws {
        let app = launchSignedIn(extra: ["-voiceFakeDenied"])
        openGeneral(app)
        tapWhenReady(app.buttons["chatMicButton"])
        XCTAssertTrue(app.staticTexts["voiceBlocked"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["voiceSettings"].exists, "a way to the Réglages")
        screenshot("voice-denied-light")
        tapWhenReady(app.buttons["voiceClose"])
        XCTAssertTrue(app.buttons["chatMicButton"].waitForExistence(timeout: 5))
    }

    @MainActor
    func testACallKeepsWhatWasRecorded() throws {
        let app = launchSignedIn(extra: ["-voiceFakeInterrupt", "2"])
        openGeneral(app)
        tapWhenReady(app.buttons["chatMicButton"])
        XCTAssertTrue(app.buttons["voiceReviewPlay"].waitForExistence(timeout: 15), "the take is there after the interruption")
        XCTAssertTrue(app.staticTexts["voiceNotice"].exists, "and the user is told")
        tapWhenReady(app.buttons["voiceSend"])
        XCTAssertTrue(waitForTranscript(app, containing: "Je confirme pour jeudi"))
        XCTAssertEqual(MockServerControl.voiceUploads().count, 1)
    }

    @MainActor
    func testNoTranscriptionWhenTheServerHasNoService() throws {
        XCTAssertTrue(MockServerControl.setVoice("off"))
        let app = launchSignedIn()
        openGeneral(app)
        record(app)
        tapWhenReady(app.buttons["voiceSend"])
        XCTAssertTrue(app.buttons["voicePlay"].waitForExistence(timeout: 20), "the note is sent and playable")
        sleep(2)
        XCTAssertFalse(app.staticTexts["voiceTranscribing"].exists)
        XCTAssertFalse(app.staticTexts["voiceUnavailable"].exists, "no transcription at all when ChatFeatures says no")
        XCTAssertFalse(app.staticTexts["voiceTranscript"].exists)
    }

    @MainActor
    func testAServerBeforeVoiceNotesBreaksNothing() throws {
        XCTAssertTrue(MockServerControl.setVoice("old"))
        let app = launchSignedIn()
        openGeneral(app)
        XCTAssertTrue(app.staticTexts["La réunion est à 14 h."].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["chatMicButton"].exists, "no microphone")
        XCTAssertTrue(app.buttons["chatSendButton"].exists, "the send button is as before")
    }

    /// The captures of the review, light and dark: the player, the folded text and its summary, the recorder, the take,
    /// the pending transcription and the refused microphone.
    @MainActor
    func testCapturesInBothThemes() throws {
        for theme in ["light", "dark"] {
            XCTAssertTrue(MockServerControl.reset())
            XCTAssertTrue(MockServerControl.seedVoiceNotes())
            XCTAssertTrue(MockServerControl.setVoice("hold"))
            var app = launchSignedIn(extra: ["-appearance", theme])
            openGeneral(app)
            XCTAssertTrue(app.buttons["voiceSummarize"].waitForExistence(timeout: 20))
            screenshot("voice-transcript-\(theme)")
            tapWhenReady(app.buttons["voiceSummarize"])
            XCTAssertTrue(element(app, "voiceSummary").waitForExistence(timeout: 15))
            screenshot("voice-summary-\(theme)")
            tapWhenReady(app.buttons.matching(identifier: "voicePlay").element(boundBy: 0))
            screenshot("voice-player-\(theme)")
            app.terminate()

            XCTAssertTrue(MockServerControl.reset())
            XCTAssertTrue(MockServerControl.setVoice("hold"))
            app = launchSignedIn(extra: ["-appearance", theme])
            openGeneral(app)
            tapWhenReady(app.buttons["chatMicButton"])
            XCTAssertTrue(app.staticTexts["voiceTimer"].waitForExistence(timeout: 10))
            sleep(3)
            screenshot("voice-recording-\(theme)")
            tapWhenReady(app.buttons["voiceStop"])
            XCTAssertTrue(app.buttons["voiceReviewPlay"].waitForExistence(timeout: 10))
            screenshot("voice-review-\(theme)")
            tapWhenReady(app.buttons["voiceSend"])
            XCTAssertTrue(app.staticTexts["voiceTranscribing"].waitForExistence(timeout: 15))
            screenshot("voice-pending-\(theme)")
            app.terminate()

            XCTAssertTrue(MockServerControl.reset())
            app = launchSignedIn(extra: ["-appearance", theme, "-voiceFakeDenied"])
            openGeneral(app)
            tapWhenReady(app.buttons["chatMicButton"])
            XCTAssertTrue(app.staticTexts["voiceBlocked"].waitForExistence(timeout: 10))
            screenshot("voice-denied-\(theme)")
            app.terminate()
        }
    }
}
