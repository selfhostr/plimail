import AVFoundation
import Foundation
import Observation

/// Plays the voice notes of the chat, one at a time: starting a note stops the one that was playing. Views read
/// `position` only for the note that is loaded, so the others are not redrawn at every tick.
@MainActor @Observable
final class VoicePlayback: NSObject, AVAudioPlayerDelegate {
    static let shared = VoicePlayback()

    /// The note that is loaded (playing or paused), by attachment id or `draft` for the take of the recorder.
    private(set) var loadedId: String?
    private(set) var isPlaying = false
    private(set) var position: TimeInterval = 0
    /// A note that could not be fetched or decoded.
    private(set) var failedId: String?
    private(set) var loadingId: String?

    private var player: AVAudioPlayer?
    private var ticker: Task<Void, Never>?
    private var data: [String: Data] = [:]

    func isPlaying(_ id: String) -> Bool { loadedId == id && isPlaying }
    func position(of id: String) -> TimeInterval { loadedId == id ? position : 0 }

    /// Plays or pauses `id`; `load` brings the audio the first time (and when another note was loaded since).
    func toggle(_ id: String, rate: Double, load: () async throws -> Data) async {
        if loadedId == id, let player {
            if player.isPlaying { pause() } else { resume(rate: rate) }
            return
        }
        stop()
        failedId = nil
        loadingId = id
        defer { if loadingId == id { loadingId = nil } }
        do {
            let bytes: Data
            if let cached = data[id] { bytes = cached } else { bytes = try await load() }
            guard loadingId == id else { return }  // the user started another one meanwhile
            data[id] = bytes
            let next = try AVAudioPlayer(data: bytes)
            next.enableRate = true
            next.delegate = self
            // In a call the audio session is the call's (play and record, voice chat): the note plays through it as it is.
            if !CallCenter.shared.holdsAudio {
                try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
                try AVAudioSession.sharedInstance().setActive(true)
            }
            guard next.prepareToPlay() else { throw CocoaError(.fileReadCorruptFile) }
            player = next
            loadedId = id
            position = 0
            resume(rate: rate)
        } catch {
            failedId = id
        }
    }

    /// The audio of a note that is not on the server (the take being listened to before sending).
    func prime(_ id: String, with bytes: Data) { data[id] = bytes }

    private func resume(rate: Double) {
        guard let player else { return }
        player.rate = Float(rate)
        guard player.play() else {
            failedId = loadedId
            return
        }
        isPlaying = true
        ticker?.cancel()
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(50))
                guard let self, let player = self.player else { return }
                self.position = player.currentTime
            }
        }
    }

    func pause() {
        player?.pause()
        isPlaying = false
        ticker?.cancel()
        if let player { position = player.currentTime }
    }

    func stop() {
        ticker?.cancel()
        player?.stop()
        player = nil
        isPlaying = false
        loadedId = nil
        loadingId = nil
        position = 0
    }

    /// Nobody is signed in any more: no note is kept, nor played.
    func forgetAll() {
        stop()
        failedId = nil
        data = [:]
    }

    func setRate(_ rate: Double, for id: String) {
        guard loadedId == id, let player, player.isPlaying else { return }
        player.rate = Float(rate)
    }

    func seek(_ id: String, to seconds: TimeInterval, rate: Double, load: () async throws -> Data) async {
        if loadedId != id {
            // Seeking a note that is not loaded loads it, paused at that point.
            await toggle(id, rate: rate, load: load)
            pause()
        }
        guard loadedId == id, let player else { return }
        player.currentTime = min(max(0, seconds), max(0, player.duration - 0.05))
        position = player.currentTime
    }

    func drop(_ id: String) {
        data[id] = nil
        if loadedId == id { stop() }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in
            self.ticker?.cancel()
            self.isPlaying = false
            self.position = 0
            // Loaded still, at the start, so a tap on play plays it again.
            self.player?.currentTime = 0
        }
    }
}
