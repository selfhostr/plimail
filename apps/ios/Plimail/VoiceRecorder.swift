import AVFoundation
import Foundation
import Observation
import PlimailKit
import UIKit

/// What the recorder hands over: a finished AAC/MP4 file with its length and the bars of its player.
struct VoiceTake: Equatable {
    var url: URL
    var durationMs: Int
    var waveform: [Int]
    var bytes: Int
    var contentType: String { "audio/mp4" }
    var filename: String { "Note vocale.m4a" }
}

enum VoicePermission { case granted, denied }

/// Why the recording stopped before the user said so.
enum VoiceStopReason: Equatable {
    case limit  // 5 minutes
    case interruption  // an incoming call, Siri, another app taking the microphone
    case background  // the app left the screen
}

/// The part of the recorder that touches the hardware, so that a UI test can bring a fake one (`-voiceFakeRecorder`).
@MainActor
protocol VoiceEngine: AnyObject {
    func permission() async -> VoicePermission
    /// Starts a new file. Throws when the microphone cannot be opened.
    func start() throws
    /// Length so far, in milliseconds.
    var elapsedMs: Int { get }
    /// Loudness of now, 0...1 (linear).
    var level: Double { get }
    /// Finishes the file and returns it; nil when nothing was recorded.
    func stop() -> URL?
    /// Throws the file away.
    func discard()
    /// Called when the system takes the microphone away (a call): the engine has already stopped on its own.
    var onInterruption: (() -> Void)? { get set }
}

/// The recorder of a voice note, as the composer shows it: permission, recording with a level meter and a countdown,
/// then a take to listen to before sending. A call, the limit or the app leaving the screen finish the file at once
/// (an unfinished MP4 cannot be played), so nothing recorded is lost: the user lands on the take.
@MainActor @Observable
final class VoiceRecorderModel {
    enum Phase: Equatable {
        case asking
        /// The microphone is blocked in Réglages (or missing): says so and offers Réglages.
        case blocked(String)
        case recording
        case review
        case sending
    }

    private(set) var phase = Phase.asking
    private(set) var elapsedMs = 0
    private(set) var level = 0.0
    /// The last levels, for the live meter (about three seconds).
    private(set) var meter: [Double] = []
    private(set) var take: VoiceTake?
    /// Said once, over the take, after an interruption or a limit.
    private(set) var notice: String?
    /// A send that failed: the take stays, the user may try again.
    var sendError: String?

    private let engine: VoiceEngine
    private var levels: [Double] = []
    private var ticker: Task<Void, Never>?
    private static let tick = Duration.milliseconds(100)
    static let meterBars = 36

    init(engine: VoiceEngine) {
        self.engine = engine
        engine.onInterruption = { [weak self] in self?.finish(reason: .interruption) }
    }

    /// Asks for the microphone and starts. Called when the recorder opens.
    func begin() async {
        phase = .asking
        guard await engine.permission() == .granted else {
            phase = .blocked(String(localized: "Le micro est bloqué. Autorisez-le pour Plimail dans les Réglages, puis réessayez."))
            return
        }
        do {
            try engine.start()
        } catch {
            phase = .blocked(String(localized: "L'enregistrement n'a pas pu démarrer. Le micro est peut-être utilisé par une autre application."))
            return
        }
        elapsedMs = 0
        level = 0
        levels = []
        meter = []
        notice = nil
        sendError = nil
        phase = .recording
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: Self.tick)
                self?.sample()
            }
        }
    }

    private func sample() {
        guard phase == .recording else { return }
        elapsedMs = min(engine.elapsedMs, VoiceNote.maxMs)
        level = engine.level
        levels.append(level)
        meter.append(level)
        if meter.count > Self.meterBars { meter.removeFirst(meter.count - Self.meterBars) }
        if engine.elapsedMs >= VoiceNote.maxMs { finish(reason: .limit) }
    }

    /// The user's stop button.
    func stop() { finish(reason: nil) }

    /// The app left the screen while recording.
    func appWentToBackground() { if phase == .recording { finish(reason: .background) } }

    private func finish(reason: VoiceStopReason?) {
        guard phase == .recording else { return }
        ticker?.cancel()
        let ms = min(max(engine.elapsedMs, elapsedMs), VoiceNote.maxMs)
        guard let url = engine.stop(), ms > 0 else {
            phase = .blocked(String(localized: "Rien n'a été enregistré."))
            return
        }
        let bytes = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        take = VoiceTake(url: url, durationMs: max(1, ms), waveform: VoiceNote.peaks(of: levels), bytes: bytes)
        elapsedMs = ms
        switch reason {
        case .limit: notice = String(localized: "Durée maximale atteinte : 5 minutes.")
        case .interruption: notice = String(localized: "Enregistrement interrompu. Ce qui a été enregistré est conservé.")
        case .background: notice = String(localized: "Enregistrement arrêté quand vous avez quitté l'application. Ce qui a été enregistré est conservé.")
        case nil: notice = nil
        }
        phase = .review
    }

    /// Back to the take after a failed send.
    func sending(_ on: Bool) { phase = on ? .sending : .review }

    var tooLarge: Bool { (take?.bytes ?? 0) > VoiceNote.maxBytes }

    /// Cancel from any phase: stops the microphone and deletes the file.
    func cancel() {
        ticker?.cancel()
        if phase == .recording { _ = engine.stop() }
        engine.discard()
        if let url = take?.url { try? FileManager.default.removeItem(at: url) }
        take = nil
    }

    /// Seconds left when the end is near (the last 30), else nil.
    var secondsLeft: Int? {
        let left = VoiceNote.maxMs - elapsedMs
        return phase == .recording && left <= VoiceNote.countdownMs ? max(0, Int((Double(left) / 1000).rounded(.up))) : nil
    }
}

// MARK: The real microphone

@MainActor
final class MicrophoneEngine: NSObject, VoiceEngine {
    var onInterruption: (() -> Void)?
    private var recorder: AVAudioRecorder?
    private var observer: (any NSObjectProtocol)?
    private(set) var url: URL?

    func permission() async -> VoicePermission {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: return .granted
        case .denied: return .denied
        default:
            let granted = await AVAudioApplication.requestRecordPermission()
            return granted ? .granted : .denied
        }
    }

    func start() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
        try session.setActive(true)
        let file = FileManager.default.temporaryDirectory.appending(path: "voice-\(UUID().uuidString).m4a")
        // AAC in MP4, mono: about 64 kbit/s, so 5 minutes are 2.4 Mio, far under the 8 Mio the server takes.
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 64_000, AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
        ]
        let next = try AVAudioRecorder(url: file, settings: settings)
        next.isMeteringEnabled = true
        next.delegate = self
        guard next.prepareToRecord(), next.record(forDuration: TimeInterval(VoiceNote.maxMs) / 1000 + 1) else {
            throw CocoaError(.fileWriteUnknown)
        }
        recorder = next
        url = file
        observer = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: session, queue: .main
        ) { [weak self] note in
            guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                AVAudioSession.InterruptionType(rawValue: raw) == .began
            else { return }
            MainActor.assumeIsolated { self?.onInterruption?() }
        }
    }

    var elapsedMs: Int { Int((recorder?.currentTime ?? 0) * 1000) }

    var level: Double {
        guard let recorder, recorder.isRecording else { return 0 }
        recorder.updateMeters()
        // -50 dB and below is silence; 0 dB is full scale.
        let decibels = max(-50, Double(recorder.averagePower(forChannel: 0)))
        return pow(10, decibels / 20)
    }

    func stop() -> URL? {
        let length = recorder?.currentTime ?? 0
        recorder?.stop()
        release()
        return length > 0 ? url : nil
    }

    func discard() {
        recorder?.stop()
        release()
        if let url { try? FileManager.default.removeItem(at: url) }
        url = nil
    }

    private func release() {
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
        recorder = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

extension MicrophoneEngine: AVAudioRecorderDelegate {
    nonisolated func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: (any Error)?) {
        Task { @MainActor in self.onInterruption?() }
    }
}

// MARK: A fake for the UI tests

/// `-voiceFakeRecorder`: a recorder without a microphone, which writes a real AAC file of what was "recorded" (a soft
/// tone) so that the preview and the player have something to play. `-voiceFakeDenied` refuses the permission,
/// `-voiceFakeInterrupt <seconds>` simulates a call after that many seconds.
@MainActor
final class FakeVoiceEngine: VoiceEngine {
    var onInterruption: (() -> Void)?
    private var began: Date?
    private var frozen: Int?
    private let denied: Bool
    private let interruptAfter: Double?
    private var url: URL?
    private var phase = 0.0

    init(arguments: [String] = ProcessInfo.processInfo.arguments) {
        denied = arguments.contains("-voiceFakeDenied")
        if let index = arguments.firstIndex(of: "-voiceFakeInterrupt"), index + 1 < arguments.count {
            interruptAfter = Double(arguments[index + 1])
        } else {
            interruptAfter = nil
        }
    }

    func permission() async -> VoicePermission { denied ? .denied : .granted }

    func start() throws {
        began = Date()
        frozen = nil
        if let interruptAfter {
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(interruptAfter))
                self?.onInterruption?()
            }
        }
    }

    var elapsedMs: Int { frozen ?? began.map { Int(Date().timeIntervalSince($0) * 1000) } ?? 0 }

    var level: Double {
        phase += 0.7
        return 0.15 + 0.12 * abs(sin(phase)) + 0.1 * abs(sin(phase * 2.7))
    }

    func stop() -> URL? {
        let ms = elapsedMs
        frozen = ms
        guard ms > 0 else { return nil }
        let file = FileManager.default.temporaryDirectory.appending(path: "voice-fake-\(UUID().uuidString).m4a")
        let rate = 22_050.0
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: rate, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 32_000,
        ]
        // The file is closed when `output` goes out of scope, before it is handed over.
        do {
            guard let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false)
            else { return nil }
            let output = try AVAudioFile(forWriting: file, settings: settings)
            let frames = AVAudioFrameCount(rate * Double(ms) / 1000)
            guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: max(frames, 1)) else { return nil }
            buffer.frameLength = max(frames, 1)
            if let samples = buffer.floatChannelData?[0] {
                for i in 0..<Int(buffer.frameLength) { samples[i] = Float(0.2 * sin(2 * .pi * 330 * Double(i) / rate)) }
            }
            try output.write(from: buffer)
        } catch { return nil }
        url = file
        began = nil
        return file
    }

    func discard() {
        began = nil
        if let url { try? FileManager.default.removeItem(at: url) }
    }
}

enum VoiceEngines {
    @MainActor
    static func make() -> VoiceEngine {
        ProcessInfo.processInfo.arguments.contains("-voiceFakeRecorder") ? FakeVoiceEngine() : MicrophoneEngine()
    }
}
