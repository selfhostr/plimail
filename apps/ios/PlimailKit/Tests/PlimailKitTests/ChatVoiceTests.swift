import Foundation
import Testing

@testable import PlimailKit

@Suite struct ChatVoiceTests {
    private func parse(_ json: String) -> LiveEvent? { LiveEvent.parse(Data(json.utf8)) }

    private static let note = """
        {"id":"a1","filename":"Note vocale.m4a","contentType":"audio/mp4","size":5000,"width":null,"height":null,
         "inline":false,"url":"/api/chat/conversations/c1/attachments/a1",
         "voice":{"durationMs":10400,"waveform":[4,20,100],"transcript":{"status":"done","text":"Bonjour","language":"fr","words":1,"summary":null}}}
        """

    private func attachment(_ json: String) throws -> ChatAttachment {
        try ChatCoding.decoder().decode(ChatAttachment.self, from: Data(json.utf8))
    }

    @Test func aVoiceNoteDecodesWithItsTranscription() throws {
        let file = try attachment(Self.note)
        #expect(file.voice?.durationMs == 10400)
        #expect(file.voice?.waveform == [4, 20, 100])
        #expect(file.voice?.transcript.status == .done && file.voice?.transcript.text == "Bonjour")
    }

    @Test func anOlderServerSendsNoVoiceAndAnOrdinaryFileStaysOne() throws {
        let plain = #"{"id":"a2","filename":"plan.pdf","contentType":"application/pdf","size":9,"inline":false,"url":"/x"}"#
        #expect(try attachment(plain).voice == nil)
        let explicit = #"{"id":"a2","filename":"plan.pdf","contentType":"application/pdf","size":9,"inline":false,"url":"/x","voice":null}"#
        #expect(try attachment(explicit).voice == nil)
    }

    /// Restored from a backup made without the files: the note keeps its transcription, a picture is not drawn.
    @Test func aFileMissingAfterARestoreIsSaid() throws {
        let note = try attachment(Self.note.replacingOccurrences(of: "\"inline\":false", with: "\"inline\":false,\"missing\":true"))
        #expect(note.isMissing && note.voice?.transcript.text == "Bonjour")
        let photo = #"{"id":"a2","filename":"p.png","contentType":"image/png","size":9,"inline":true,"url":"/x"INSERT}"#
        #expect(try attachment(photo.replacingOccurrences(of: "INSERT", with: #","missing":true"#)).isImage == false)
        let there = try attachment(photo.replacingOccurrences(of: "INSERT", with: ""))
        #expect(!there.isMissing && there.isImage, "an older server never says it")
        #expect(try attachment(photo.replacingOccurrences(of: "INSERT", with: #","missing":null"#)).isMissing == false)
        #expect(try ChatCoding.decoder().decode(ChatAttachment.self, from: JSONEncoder().encode(note)).isMissing)
    }

    @Test func aNoteThatCannotBeReadDoesNotBreakTheMessage() throws {
        let broken = #"{"id":"a3","filename":"n.m4a","contentType":"audio/mp4","size":9,"inline":false,"url":"/x","voice":{"durationMs":"long"}}"#
        let file = try attachment(broken)
        #expect(file.voice == nil && file.filename == "n.m4a")
    }

    @Test func anUnknownStatusIsShownAsUnavailable() throws {
        let json = #"{"status":"paused","text":null,"language":null,"words":0,"summary":null}"#
        #expect(try JSONDecoder().decode(ChatVoiceTranscript.self, from: Data(json.utf8)).status == .unavailable)
    }

    @Test func summarisingIsOfferedFromFortyWordsOnceDoneAndWithoutSummary() {
        func transcript(_ status: ChatVoiceTranscript.Status, _ words: Int, _ summary: String? = nil) -> ChatVoiceTranscript {
            ChatVoiceTranscript(status: status, text: "x", words: words, summary: summary)
        }
        #expect(!transcript(.done, 39).canSummarize)
        #expect(transcript(.done, 40).canSummarize)
        #expect(!transcript(.pending, 80).canSummarize)
        #expect(!transcript(.done, 80, "Résumé").canSummarize)
    }

    @Test func featuresTellWhetherTheServerKnowsVoiceNotes() throws {
        func features(_ json: String) throws -> ChatFeatures { try JSONDecoder().decode(ChatFeatures.self, from: Data(json.utf8)) }
        let old = try features(#"{"gifs":true,"maxAttachmentBytes":1000}"#)
        #expect(!old.voiceNotes && !old.voiceTranscription)
        let without = try features(#"{"gifs":false,"maxAttachmentBytes":1000,"voiceTranscription":false}"#)
        #expect(without.voiceNotes && !without.voiceTranscription)
        let with = try features(#"{"gifs":false,"maxAttachmentBytes":1000,"voiceTranscription":true}"#)
        #expect(with.voiceNotes && with.voiceTranscription)
        let bare = try features("{}")
        #expect(!bare.gifs && !bare.voiceNotes)
    }

    @Test func theVoiceFrameCarriesTheTranscription() {
        let event = parse(
            #"{"type":"chat","kind":"voice","conversationId":"c1","messageId":"m1","attachmentId":"a1","transcript":{"status":"done","text":"Salut","language":"fr","words":1,"summary":"Court"}}"#
        )
        #expect(
            event == .chat(
                .voice(
                    conversationId: "c1", messageId: "m1", attachmentId: "a1",
                    transcript: ChatVoiceTranscript(status: .done, text: "Salut", language: "fr", words: 1, summary: "Court"))))
        #expect(parse(#"{"type":"chat","kind":"voice","conversationId":"c1"}"#) == nil)
    }

    @Test func clockRoundsToTheSecond() {
        #expect(VoiceNote.clock(0) == "0:00")
        #expect(VoiceNote.clock(9_600) == "0:10")
        #expect(VoiceNote.clock(65_000) == "1:05")
        #expect(VoiceNote.clock(300_000) == "5:00")
        #expect(VoiceNote.spoken(65_000) == "1 minute 5 secondes")
        #expect(VoiceNote.spoken(120_000) == "2 minutes")
        #expect(VoiceNote.spoken(1_000) == "1 seconde")
    }

    @Test func speedsGoRoundAndAreWrittenInFrench() {
        #expect(VoiceNote.nextSpeed(1) == 1.5 && VoiceNote.nextSpeed(1.5) == 2 && VoiceNote.nextSpeed(2) == 1)
        #expect(VoiceNote.speedLabel(1) == "1×" && VoiceNote.speedLabel(1.5) == "1,5×" && VoiceNote.speedLabel(2) == "2×")
    }

    @Test func peaksScaleToTheLoudestAndStayLowWhenSilent() {
        let loud = VoiceNote.peaks(of: Array(repeating: 0.1, count: 64) + Array(repeating: 0.4, count: 64), bars: 4)
        #expect(loud.count == 4 && loud.max() == 100)
        #expect(loud[0] < loud[3])
        #expect(VoiceNote.peaks(of: Array(repeating: 0, count: 100), bars: 8) == Array(repeating: 4, count: 8))
        #expect(VoiceNote.peaks(of: [], bars: 3) == [4, 4, 4])
        #expect(VoiceNote.peaks(of: [0.5, 0.2], bars: 64).count == 64)
    }

    @Test func theWaveformHeaderIsClampedAndCapped() {
        #expect(VoiceNote.waveformHeader([4, 150, -3, 50]) == "4,100,0,50")
        #expect(VoiceNote.waveformHeader(Array(repeating: 10, count: 80)).split(separator: ",").count == 64)
    }

    @Test func aConversationPreviewOfANoteIsItsLength() throws {
        let message = ChatMessage(
            id: "m", seq: "1", conversationId: "c", authorId: "u", authorName: "A", text: "", createdAt: Date(),
            attachments: [try attachment(Self.note)])
        #expect(ChatLastMessage(message).excerpt == "🎤 0:10")
    }

    @Test func voiceRefusalsAreSaidInFrench() {
        #expect(ChatAPIError(status: 409, code: "chat_voice_too_short").text.contains("transcription suffit"))
        #expect(ChatAPIError(status: 429, code: "ai_quota").text.contains("Limite"))
    }
}
