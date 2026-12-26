import PlimailKit
import SwiftUI
import UIKit

// The voice notes of the chat as the screens draw them (specs/api/chat-voice.md): the recorder that takes the place of
// the composer's field, and the player with its transcription in a bubble.

/// The bars of a note: those already played are drawn in `played`, the rest in `rest`. Draws what the server sent
/// (1 to 64 values from 0 to 100); a flat low line when it sent none.
struct VoiceWaveform: View {
    let bars: [Int]
    var progress: Double = 0
    let rest: Color
    let played: Color

    var body: some View {
        Canvas { context, size in
            let values = bars.isEmpty ? Array(repeating: 12, count: 32) : bars
            let step = size.width / CGFloat(values.count)
            let width = max(1.5, min(3, step * 0.6))
            for (index, value) in values.enumerated() {
                let height = max(size.height * 0.12, size.height * CGFloat(min(100, max(0, value))) / 100)
                let x = step * CGFloat(index) + (step - width) / 2
                let rect = CGRect(x: x, y: (size.height - height) / 2, width: width, height: height)
                let isPlayed = (Double(index) + 0.5) / Double(values.count) <= progress
                context.fill(Path(roundedRect: rect, cornerRadius: width / 2), with: .color(isPlayed ? played : rest))
            }
        }
        .accessibilityHidden(true)
    }
}

// MARK: Recorder

/// What replaces the composer's field while a note is recorded: the microphone, the take, then send or throw away.
struct VoiceComposerBar: View {
    @Bindable var model: VoiceRecorderModel
    let send: () -> Void
    let close: () -> Void
    @Environment(\.openURL) private var openURL
    private let playback = VoicePlayback.shared
    private static let draft = "draft"

    var body: some View {
        VStack(spacing: 6) {
            switch model.phase {
            case .asking:
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Autorisation du micro…").plimailFont(14).foregroundStyle(Color.ink2)
                    Spacer()
                    cancelButton
                }
                .frame(minHeight: 44)
            case .blocked(let message): blocked(message)
            case .recording: recording
            case .review, .sending: review
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("voiceBar")
    }

    private var cancelButton: some View {
        Button {
            playback.drop(Self.draft)
            model.cancel()
            close()
        } label: {
            Image(systemName: "trash").plimailFont(18).foregroundStyle(Color.ink2)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel(String(localized: "Annuler la note vocale"))
        .accessibilityIdentifier("voiceCancel")
    }

    private func blocked(_ message: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(message).plimailFont(14).foregroundStyle(Color.ink)
                .accessibilityIdentifier("voiceBlocked")
            HStack(spacing: 8) {
                Button {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                } label: {
                    Text("Ouvrir les Réglages").plimailFont(14, weight: .semibold).foregroundStyle(Color.onPrimary)
                        .padding(.horizontal, 14).frame(minHeight: 44)
                        .background(Color.primaryFill, in: Capsule())
                }
                .accessibilityIdentifier("voiceSettings")
                Button { close() } label: {
                    Text("Fermer").plimailFont(14, weight: .medium).foregroundStyle(Color.ink)
                        .padding(.horizontal, 14).frame(minHeight: 44)
                        .overlay(Capsule().stroke(Color.line, lineWidth: 1))
                }
                .accessibilityIdentifier("voiceClose")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 6)
    }

    private var recording: some View {
        HStack(spacing: 6) {
            cancelButton
            HStack(spacing: 10) {
                Circle().fill(Color.red).frame(width: 9, height: 9).accessibilityHidden(true)
                Text(VoiceNote.clock(model.elapsedMs)).plimailFont(15, weight: .medium).monospacedDigit()
                    .foregroundStyle(Color.ink)
                    .accessibilityLabel(String(localized: "Enregistrement en cours : \(VoiceNote.spoken(model.elapsedMs))"))
                    .accessibilityIdentifier("voiceTimer")
                LevelMeter(levels: model.meter).frame(height: 26).accessibilityHidden(true)
                if let left = model.secondsLeft {
                    Text("Il reste \(VoiceNote.clock(left * 1000))").plimailFont(12).foregroundStyle(Color.warningInk)
                        .accessibilityIdentifier("voiceCountdown")
                }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .background(Color.surface2, in: Capsule())
            Button { model.stop() } label: {
                Image(systemName: "stop.fill").font(.system(size: 16, weight: .semibold)).foregroundStyle(Color.onPrimary)
                    .frame(width: 44, height: 44).background(Color.primaryFill, in: Circle())
            }
            .accessibilityLabel(String(localized: "Arrêter l'enregistrement"))
            .accessibilityIdentifier("voiceStop")
        }
    }

    @ViewBuilder private var review: some View {
        if let notice = model.notice {
            Text(notice).plimailFont(12).foregroundStyle(Color.ink2).frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 8).accessibilityIdentifier("voiceNotice")
        }
        if let error = model.sendError {
            Text(error).plimailFont(12).foregroundStyle(Color.warningInk).frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 8).accessibilityIdentifier("voiceError")
        }
        if model.tooLarge {
            Text("La note dépasse 8 Mio : elle ne peut pas être envoyée.").plimailFont(12).foregroundStyle(Color.warningInk)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 8)
        }
        if let take = model.take {
            HStack(spacing: 6) {
                cancelButton.disabled(model.phase == .sending)
                VoicePlayerChip(
                    id: Self.draft, durationMs: take.durationMs, waveform: take.waveform, mine: false,
                    label: String(localized: "Écouter avant d'envoyer"), identifierPrefix: "voiceReview"
                ) { try Data(contentsOf: take.url) }
                Button { send() } label: {
                    Group {
                        if model.phase == .sending {
                            ProgressView().tint(Color.onPrimary)
                        } else {
                            Image(systemName: "arrow.up").font(.system(size: 18, weight: .semibold)).foregroundStyle(Color.onPrimary)
                        }
                    }
                    .frame(width: 44, height: 44)
                    .background(Color.primaryFill.opacity(model.tooLarge ? 0.35 : 1), in: Circle())
                }
                .disabled(model.phase == .sending || model.tooLarge)
                .accessibilityLabel(String(localized: "Envoyer la note vocale"))
                .accessibilityIdentifier("voiceSend")
            }
        }
    }
}

/// The last moments of the microphone, as bars that scroll to the left.
private struct LevelMeter: View {
    let levels: [Double]

    var body: some View {
        Canvas { context, size in
            let count = VoiceRecorderModel.meterBars
            let step = size.width / CGFloat(count)
            let width = max(1.5, min(3, step * 0.55))
            let padded = Array(repeating: 0.0, count: max(0, count - levels.count)) + levels
            for (index, level) in padded.enumerated() {
                // Quiet speech is around 0.05: the scale is stretched so that it moves.
                let shown = min(1, level.squareRoot() * 1.2)
                let height = max(3, size.height * CGFloat(shown))
                let rect = CGRect(x: step * CGFloat(index) + (step - width) / 2, y: (size.height - height) / 2, width: width, height: height)
                context.fill(Path(roundedRect: rect, cornerRadius: width / 2), with: .color(Color.ink2.opacity(level == 0 ? 0.25 : 0.9)))
            }
        }
    }
}

// MARK: Player

/// Play or pause, the waveform as a position slider, the time: the player of a note, in a capsule. `mine` draws it on
/// the user's own bubble colour. `load` brings the audio the first time it is played.
struct VoicePlayerChip: View {
    let id: String
    let durationMs: Int
    let waveform: [Int]
    var mine = false
    var label: String
    var identifierPrefix = "voice"
    var speed: Double = 1
    var showsSpeed = false
    var onSpeed: (() -> Void)?
    let load: () async throws -> Data
    private let playback = VoicePlayback.shared

    private var rest: Color { mine ? Color.onPrimary.opacity(0.4) : Color.ink3.opacity(0.7) }
    private var played: Color { mine ? Color.onPrimary : Color.ink }
    private var foreground: Color { mine ? Color.onPrimary : Color.ink }
    private var total: Double { Double(durationMs) / 1000 }

    var body: some View {
        let playing = playback.isPlaying(id)
        let at = min(playback.position(of: id), total)
        let loaded = playback.loadedId == id
        VStack(alignment: .leading, spacing: 2) {
            chip(playing: playing, at: at, loaded: loaded)
            if playback.failedId == id {
                Text("Lecture impossible.").plimailFont(11).foregroundStyle(Color.warningInk).padding(.horizontal, 12)
                    .accessibilityIdentifier("voicePlayFailed")
            }
        }
    }

    private func chip(playing: Bool, at: Double, loaded: Bool) -> some View {
        HStack(spacing: 10) {
            Button {
                Task { await playback.toggle(id, rate: speed, load: load) }
            } label: {
                ZStack {
                    Circle().fill(mine ? Color.onPrimary : Color.primaryFill).frame(width: 36, height: 36)
                    if playback.loadingId == id {
                        ProgressView().tint(mine ? Color.primaryFill : Color.onPrimary)
                    } else {
                        Image(systemName: playing ? "pause.fill" : "play.fill").font(.system(size: 14, weight: .bold))
                            .foregroundStyle(mine ? Color.primaryFill : Color.onPrimary)
                            .offset(x: playing ? 0 : 1)
                    }
                }
                .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel(playing ? String(localized: "Pause") : String(localized: "Lire"))
            .accessibilityIdentifier("\(identifierPrefix)Play")
            VoiceWaveform(bars: waveform, progress: total > 0 ? at / total : 0, rest: rest, played: played)
                .frame(height: 28)
                .frame(maxWidth: .infinity)
                .contentShape(Rectangle())
                .overlay(
                    GeometryReader { box in
                        Color.clear.contentShape(Rectangle())
                            .gesture(
                                SpatialTapGesture().onEnded { tap in
                                    let fraction = box.size.width > 0 ? tap.location.x / box.size.width : 0
                                    Task { await playback.seek(id, to: Double(fraction) * total, rate: speed, load: load) }
                                })
                    }
                )
                .accessibilityElement()
                .accessibilityLabel(String(localized: "Position dans la note vocale"))
                .accessibilityValue(
                    String(localized: "\(VoiceNote.spoken(Int(at * 1000))) sur \(VoiceNote.spoken(durationMs))"))
                .accessibilityAdjustableAction { direction in
                    let step = direction == .increment ? 5.0 : -5.0
                    Task { await playback.seek(id, to: at + step, rate: speed, load: load) }
                }
                .accessibilityIdentifier("\(identifierPrefix)Wave")
            Text(VoiceNote.clock(playing || (loaded && at > 0) ? Int(at * 1000) : durationMs))
                .plimailFont(13, weight: .medium).monospacedDigit().foregroundStyle(foreground)
                .accessibilityHidden(true)
                .accessibilityIdentifier("\(identifierPrefix)Time")
            if showsSpeed {
                Button {
                    onSpeed?()
                } label: {
                    Text(VoiceNote.speedLabel(speed)).plimailFont(12, weight: .semibold).foregroundStyle(foreground)
                        .padding(.horizontal, 8).frame(minHeight: 24)
                        .overlay(Capsule().stroke(foreground.opacity(0.5), lineWidth: 1))
                        .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityLabel(String(localized: "Vitesse de lecture : \(VoiceNote.speedLabel(speed))"))
                .accessibilityIdentifier("voiceSpeed")
            }
        }
        .padding(.leading, 4)
        .padding(.trailing, showsSpeed ? 0 : 14)
        .frame(minHeight: 48)
        .background(mine ? Color.primaryFill : Color.surface2, in: Capsule())
        .accessibilityElement(children: .contain)
        .accessibilityLabel(label)
    }
}

/// A voice note in the thread: the player, and under it the transcription (folded after three lines) with
/// « Résumer » for a long one. The transcription is also the text alternative of the audio for VoiceOver.
struct VoiceNoteView: View {
    let attachment: ChatAttachment
    let voice: ChatVoice
    let isMine: Bool
    let author: String
    /// `ChatFeatures.voiceTranscription`: without it nothing of the transcription shows.
    let transcriptionOn: Bool
    let load: () async throws -> Data
    let summarize: () async throws -> Void
    @State private var speed = 1.0
    @State private var open = false
    @State private var summarizing = false
    @State private var summaryError: String?
    private let playback = VoicePlayback.shared

    private var transcript: ChatVoiceTranscript { voice.transcript }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            // Its transcription is still there.
            if attachment.isMissing { MissingFileCard(attachment: attachment) } else { player }
            if transcriptionOn { transcriptView.frame(width: 280, alignment: .leading) }
        }
        .padding(.bottom, 6)
    }

    private var player: some View {
        VoicePlayerChip(
            id: attachment.id, durationMs: voice.durationMs, waveform: voice.waveform, mine: isMine,
            label: String(localized: "Note vocale de \(author), \(VoiceNote.spoken(voice.durationMs))"),
            speed: speed, showsSpeed: true,
            onSpeed: {
                speed = VoiceNote.nextSpeed(speed)
                playback.setRate(speed, for: attachment.id)
            }, load: load
        )
        .frame(width: 280)
        .accessibilityValue(alternativeText)
    }

    /// What VoiceOver reads as the text of the note: the transcription when there is one.
    private var alternativeText: String {
        guard transcriptionOn else { return "" }
        switch transcript.status {
        case .done: return transcript.text ?? ""
        case .pending: return String(localized: "Transcription en cours")
        default: return ""
        }
    }

    @ViewBuilder private var transcriptView: some View {
        switch transcript.status {
        case .pending:
            Text("Transcription…").plimailFont(13).italic().foregroundStyle(Color.ink3)
                .padding(.horizontal, 6).accessibilityIdentifier("voiceTranscribing")
        case .failed:
            Text("Transcription indisponible").plimailFont(12).foregroundStyle(Color.ink3)
                .padding(.horizontal, 6).accessibilityIdentifier("voiceFailed")
        case .unavailable:
            Text("Pas de transcription").plimailFont(12).foregroundStyle(Color.ink3)
                .padding(.horizontal, 6).accessibilityIdentifier("voiceUnavailable")
        case .done:
            let text = transcript.text ?? ""
            VStack(alignment: .leading, spacing: 6) {
                if text.isEmpty {
                    Text("Aucune parole détectée").plimailFont(12).foregroundStyle(Color.ink3)
                } else {
                    FoldedText(text: text, language: transcript.language, open: $open)
                }
                summaryView
            }
            .padding(.horizontal, 6)
        }
    }

    @ViewBuilder private var summaryView: some View {
        if let summary = transcript.summary, !summary.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Label(String(localized: "Résumé"), systemImage: "sparkles").plimailFont(12, weight: .semibold)
                    .foregroundStyle(Color.ink2)
                Text(summary).plimailFont(14).foregroundStyle(Color.ink).fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(10)
            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .accessibilityElement(children: .combine)
            .accessibilityLabel(String(localized: "Résumé : \(summary)"))
            .accessibilityIdentifier("voiceSummary")
        } else if transcript.canSummarize {
            HStack(spacing: 8) {
                Button {
                    Task {
                        summarizing = true
                        summaryError = nil
                        defer { summarizing = false }
                        do { try await summarize() } catch let error as ChatAPIError { summaryError = error.text } catch {
                            summaryError = String(localized: "Le résumé n'a pas pu être fait.")
                        }
                    }
                } label: {
                    HStack(spacing: 6) {
                        if summarizing { ProgressView().controlSize(.small) } else { Image(systemName: "sparkles") }
                        Text(summarizing ? String(localized: "Résumé en cours…") : String(localized: "Résumer"))
                    }
                    .plimailFont(13, weight: .medium).foregroundStyle(Color.ink)
                    .padding(.horizontal, 12).frame(minHeight: 36)
                    .overlay(Capsule().stroke(Color.line, lineWidth: 1))
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .disabled(summarizing)
                .accessibilityIdentifier("voiceSummarize")
                if let summaryError {
                    Text(summaryError).plimailFont(12).foregroundStyle(Color.warningInk)
                        .accessibilityIdentifier("voiceSummaryError")
                }
            }
        }
    }
}

/// A file whose bytes did not come back with a restored backup: what it was, and nothing to tap.
struct MissingFileCard: View {
    let attachment: ChatAttachment

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "exclamationmark.triangle")
                .plimailFont(20)
                .foregroundStyle(Color.ink3)
                .frame(width: 40, height: 40)
            VStack(alignment: .leading, spacing: 1) {
                Text(attachment.filename).plimailFont(15, weight: .medium).foregroundStyle(Color.ink2).lineLimit(1)
                Text(ChatAttachment.missingText.text).plimailFont(12).foregroundStyle(Color.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(10)
        .frame(width: 260)
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Color.line, lineWidth: 1))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("chatMissing-\(attachment.filename)")
    }
}

/// A text folded after three lines, with « Afficher tout » only when something is hidden.
private struct FoldedText: View {
    let text: String
    let language: String?
    @Binding var open: Bool
    @State private var full: CGFloat = 0
    @State private var shown: CGFloat = 0

    private struct Heights: PreferenceKey {
        static let defaultValue: [String: CGFloat] = [:]
        static func reduce(value: inout [String: CGFloat], nextValue: () -> [String: CGFloat]) {
            value.merge(nextValue()) { $1 }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(text).plimailFont(15).foregroundStyle(Color.ink)
                .lineLimit(open ? nil : 3)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .environment(\.locale, language.map { Locale(identifier: $0) } ?? .current)
                // The label and the identifier belong to the text alone, not to the measuring views behind it.
                .accessibilityLabel(String(localized: "Transcription : \(text)"))
                .accessibilityIdentifier("voiceTranscript")
                .background(
                    GeometryReader { Color.clear.preference(key: Heights.self, value: ["shown": $0.size.height]) }
                )
                .background(alignment: .topLeading) {
                    Text(text).plimailFont(15).fixedSize(horizontal: false, vertical: true).opacity(0)
                        .accessibilityHidden(true)
                        .background(
                            GeometryReader { Color.clear.preference(key: Heights.self, value: ["full": $0.size.height]) }
                        )
                }
                .onPreferenceChange(Heights.self) { heights in
                    full = heights["full"] ?? full
                    shown = heights["shown"] ?? shown
                }
            if open || full > shown + 1 {
                Button { withAnimation(.easeInOut(duration: 0.15)) { open.toggle() } } label: {
                    Text(open ? String(localized: "Réduire") : String(localized: "Afficher tout")).plimailFont(13, weight: .medium).foregroundStyle(Color.info)
                        .frame(minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }
                .accessibilityIdentifier("voiceShowAll")
            }
        }
    }
}
