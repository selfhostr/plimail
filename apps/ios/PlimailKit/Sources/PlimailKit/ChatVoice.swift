public import Foundation

// Voice notes of the team chat (specs/api/chat-voice.md, v2.2): a recorded file with a length and a waveform, whose
// transcription the server makes in the background and whose summary any member may ask for.

/// The transcription of a voice note. `text` is set once `done`, in the language of the note.
public struct ChatVoiceTranscript: Codable, Equatable, Sendable {
    public enum Status: String, Codable, Sendable {
        /// Queued or running.
        case pending
        case done
        /// The provider failed or the note could not be read: not retried, the note stays playable.
        case failed
        /// No transcription service, or the sender's quota was used up: not retried either.
        case unavailable

        public init(from decoder: any Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            // A status this app does not know is shown as no transcription rather than as an endless wait.
            self = Status(rawValue: raw) ?? .unavailable
        }
    }

    public var status: Status
    public var text: String?
    public var language: String?
    public var words: Int
    public var summary: String?

    public init(status: Status, text: String? = nil, language: String? = nil, words: Int = 0, summary: String? = nil) {
        self.status = status
        self.text = text
        self.language = language
        self.words = words
        self.summary = summary
    }

    private enum CodingKeys: String, CodingKey { case status, text, language, words, summary }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        status = try c.decodeIfPresent(Status.self, forKey: .status) ?? .unavailable
        text = try c.decodeIfPresent(String.self, forKey: .text)
        language = try c.decodeIfPresent(String.self, forKey: .language)
        words = try c.decodeIfPresent(Int.self, forKey: .words) ?? 0
        summary = try c.decodeIfPresent(String.self, forKey: .summary)
    }

    /// « Résumer » is offered for a transcription of at least this many words (`CHAT_VOICE_SUMMARY_MIN_WORDS`).
    public static let summaryMinWords = 40
    public var canSummarize: Bool { status == .done && words >= Self.summaryMinWords && (summary ?? "").isEmpty }
}

/// What makes a file of a message a voice note.
public struct ChatVoice: Codable, Equatable, Sendable {
    public var durationMs: Int
    public var waveform: [Int]
    public var transcript: ChatVoiceTranscript

    public init(durationMs: Int, waveform: [Int], transcript: ChatVoiceTranscript) {
        self.durationMs = durationMs
        self.waveform = waveform
        self.transcript = transcript
    }

    private enum CodingKeys: String, CodingKey { case durationMs, waveform, transcript }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        durationMs = try c.decode(Int.self, forKey: .durationMs)
        waveform = try c.decodeIfPresent([Int].self, forKey: .waveform) ?? []
        transcript = try c.decodeIfPresent(ChatVoiceTranscript.self, forKey: .transcript)
            ?? ChatVoiceTranscript(status: .unavailable)
    }
}

/// The recorder and the player's numbers, kept apart from the views so they can be tested.
public enum VoiceNote {
    /// Longest note, in milliseconds (`CHAT_VOICE_MAX_MS`), and largest file, in bytes (`CHAT_VOICE_MAX_BYTES`).
    public static let maxMs = 300_000
    public static let maxBytes = 8 * 1024 * 1024
    /// Most points of a waveform (`CHAT_VOICE_WAVEFORM_MAX`).
    public static let bars = 64
    /// The last seconds before the limit are counted down.
    public static let countdownMs = 30_000
    public static let speeds: [Double] = [1, 1.5, 2]

    /// `m:ss`, rounded to the nearest second.
    public static func clock(_ ms: Int) -> String {
        let total = max(0, Int((Double(ms) / 1000).rounded()))
        return "\(total / 60):" + String(format: "%02d", total % 60)
    }

    /// `m:ss` spoken: « 1 minute 5 secondes », for VoiceOver.
    public static func spoken(_ ms: Int) -> String {
        let total = max(0, Int((Double(ms) / 1000).rounded()))
        let (m, s) = (total / 60, total % 60)
        let minutes = m == 0 ? "" : (m == 1 ? String(localized: "1 minute", bundle: .module) : String(localized: "\(m) minutes", bundle: .module))
        let seconds = s == 0 && m > 0 ? "" : (s <= 1 ? String(localized: "\(s) seconde", bundle: .module) : String(localized: "\(s) secondes", bundle: .module))
        return [minutes, seconds].filter { !$0.isEmpty }.joined(separator: " ")
    }

    public static func nextSpeed(_ speed: Double) -> Double {
        let index = speeds.firstIndex(of: speed) ?? -1
        return speeds[(index + 1) % speeds.count]
    }

    /// « 1× », « 1,5× », « 2× ».
    public static func speedLabel(_ speed: Double) -> String {
        (speed == speed.rounded() ? String(Int(speed)) : String(speed).replacingOccurrences(of: ".", with: ",")) + "×"
    }

    /// The bars of a note from the loudness (0...1, linear power) sampled while recording: `bars` equal slices, each
    /// the loudest of its samples, scaled so the loudest is 100; a nearly silent note stays low (4).
    public static func peaks(of levels: [Double], bars: Int = VoiceNote.bars) -> [Int] {
        guard !levels.isEmpty, bars > 0 else { return Array(repeating: 4, count: max(bars, 1)) }
        var raw: [Double] = []
        for bar in 0..<bars {
            let start = bar * levels.count / bars
            let end = max(start + 1, (bar + 1) * levels.count / bars)
            let slice = levels[min(start, levels.count - 1)..<min(end, levels.count)]
            raw.append(slice.map { $0 * $0 }.reduce(0, +) / Double(max(slice.count, 1)))
        }
        let top = raw.map { $0.squareRoot() }.max() ?? 0
        if top < 0.002 { return Array(repeating: 4, count: bars) }
        return raw.map { max(4, min(100, Int(($0.squareRoot() / top * 100).rounded()))) }
    }

    /// The `X-Voice-Waveform` header: comma-separated integers 0...100, at most 64.
    public static func waveformHeader(_ waveform: [Int]) -> String {
        waveform.prefix(bars).map { String(min(100, max(0, $0))) }.joined(separator: ",")
    }

    /// `m:ss` of a note for a conversation's preview, as the server writes it (`🎤 m:ss`).
    public static func excerpt(_ ms: Int) -> String { "🎤 " + clock(ms) }
}

extension PlimailClient {
    /// The summary of a note whose transcription is `done` and has at least 40 words; computed once and cached for
    /// every member. Refusals: `chat_voice_no_transcript`, `chat_voice_too_short`, `ai_disabled`, `ai_not_configured`,
    /// `ai_quota`, `ai_provider_error`, `ai_unreachable` (`VoiceSummaryError`).
    public func chatSummarizeVoice(conversationId: String, attachmentId: String) async throws -> (
        summary: String, transcript: ChatVoiceTranscript
    ) {
        struct Body: Decodable { var summary: String; var transcript: ChatVoiceTranscript }
        let data = try await manageCall(
            "POST", ["chat", "conversations", conversationId, "attachments", attachmentId, "summary"], coded: true)
        let body = try ChatCoding.decoder().decode(Body.self, from: data)
        return (body.summary, body.transcript)
    }
}
