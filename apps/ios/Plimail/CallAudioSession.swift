import AVFoundation
import Foundation
import Observation

/// The audio session of a call: the category the call needs (play and record, the voice chat mode, Bluetooth), the choice
/// of the output (speaker, the iPhone's earpiece, a headset or a car), the interruptions (a phone call) and the changes of
/// route (a headset taken off). Only the call holds it: the voice notes' recorder and player leave it alone while it does.
/// The media library is told not to touch the session (LiveKitCallMedia), so that this is the one place that does.
@MainActor @Observable
final class CallAudioSession {
    /// Where the sound can go.
    struct Route: Identifiable, Equatable {
        enum Kind: Equatable { case speaker, receiver, bluetooth, headphones, other }
        let id: String
        let name: String
        let kind: Kind

        var symbol: String {
            switch kind {
            case .speaker: "speaker.wave.2"
            case .receiver: "iphone"
            case .bluetooth: "headphones"
            case .headphones: "headphones"
            case .other: "speaker.wave.2"
            }
        }
    }

    static let speakerId = "speaker"
    static let receiverId = "receiver"

    private(set) var routes: [Route] = []
    /// The route the sound takes now.
    private(set) var current: Route?
    private(set) var isActive = false

    /// An interruption began (true) or ended (false: the session is active again when `resume` is true).
    @ObservationIgnored var onInterruption: (@MainActor (_ began: Bool, _ resume: Bool) -> Void)?

    /// What the user chose, or nil for the system's own choice (a connected headset wins over the speaker).
    private var chosen: String?
    @ObservationIgnored private var observers: [any NSObjectProtocol] = []

    private var session: AVAudioSession { AVAudioSession.sharedInstance() }

    // MARK: Activating

    /// Takes the audio for the call: play and record, voice chat (echo cancellation), Bluetooth headsets and the speaker.
    func activate() throws {
        if !isActive {
            try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP, .allowBluetoothA2DP])
            try session.setActive(true)
            isActive = true
            observe()
        }
        // With a headset or a car already connected the system's choice is the right one; otherwise the speaker.
        chosen = hasExternalOutput ? nil : Self.speakerId
        applyChoice()
        refresh()
    }

    /// Gives the audio back (the other apps' sound resumes).
    func deactivate() {
        guard isActive else { return }
        isActive = false
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers = []
        try? session.overrideOutputAudioPort(.none)
        try? session.setPreferredInput(nil)
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        routes = []
        current = nil
        chosen = nil
    }

    /// After an interruption, or when the system reset the audio: the call's session is put back.
    func reactivate() throws {
        guard isActive else { return }
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP, .allowBluetoothA2DP])
        try session.setActive(true)
        applyChoice()
        refresh()
    }

    // MARK: Choosing

    func choose(_ route: Route) {
        chosen = route.id
        applyChoice()
        refresh()
    }

    private var hasExternalOutput: Bool {
        session.currentRoute.outputs.contains { Self.kind(of: $0.portType) == .bluetooth || Self.kind(of: $0.portType) == .headphones }
    }

    private func applyChoice() {
        switch chosen {
        case Self.speakerId:
            try? session.setPreferredInput(nil)
            try? session.overrideOutputAudioPort(.speaker)
        case Self.receiverId:
            try? session.overrideOutputAudioPort(.none)
            let builtIn = session.availableInputs?.first { $0.portType == .builtInMic }
            try? session.setPreferredInput(builtIn)
        case .some(let uid):
            try? session.overrideOutputAudioPort(.none)
            let input = session.availableInputs?.first { $0.uid == uid }
            try? session.setPreferredInput(input)
        case .none:
            try? session.overrideOutputAudioPort(.none)
            try? session.setPreferredInput(nil)
        }
    }

    // MARK: Reading the routes

    private func refresh() {
        guard isActive else { return }
        var list = [
            Route(id: Self.speakerId, name: String(localized: "Haut-parleur"), kind: .speaker),
            Route(id: Self.receiverId, name: String(localized: "iPhone"), kind: .receiver),
        ]
        for input in session.availableInputs ?? [] {
            let kind = Self.kind(of: input.portType)
            guard kind == .bluetooth || kind == .headphones || (kind == .other && input.portType != .builtInMic) else { continue }
            list.append(Route(id: input.uid, name: input.portName, kind: kind))
        }
        routes = list
        let output = session.currentRoute.outputs.first
        let outputKind: Route.Kind? = output.map { Self.kind(of: $0.portType) }
        switch outputKind {
        case .some(.speaker): current = list.first { $0.id == Self.speakerId }
        case .some(.receiver), .none: current = list.first { $0.id == Self.receiverId }
        default:
            // A headset or a car: the entry of the same name, else a line of its own.
            let name = output?.portName ?? ""
            current =
                list.first { $0.kind != .speaker && $0.kind != .receiver && $0.name == name }
                ?? Route(id: output?.uid ?? "other", name: name, kind: output.map { Self.kind(of: $0.portType) } ?? .other)
        }
    }

    private static func kind(of port: AVAudioSession.Port) -> Route.Kind {
        switch port {
        case .builtInSpeaker: .speaker
        case .builtInReceiver, .builtInMic: .receiver
        case .bluetoothHFP, .bluetoothA2DP, .bluetoothLE: .bluetooth
        case .headphones, .headsetMic, .usbAudio: .headphones
        default: .other
        }
    }

    // MARK: Notifications

    private func observe() {
        let center = NotificationCenter.default
        observers.append(
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
                let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
                let options = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt
                MainActor.assumeIsolated {
                    guard let self, let raw, let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
                    switch type {
                    case .began:
                        self.onInterruption?(true, false)
                    case .ended:
                        let resume = options.map { AVAudioSession.InterruptionOptions(rawValue: $0).contains(.shouldResume) } ?? false
                        // Resumes when the system says so; otherwise the call stays silent until the user acts.
                        if resume { try? self.reactivate() }
                        self.onInterruption?(false, resume)
                    @unknown default: break
                    }
                }
            })
        observers.append(
            center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] note in
                let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
                MainActor.assumeIsolated {
                    guard let self, self.isActive else { return }
                    let reason = raw.flatMap { AVAudioSession.RouteChangeReason(rawValue: $0) }
                    switch reason {
                    case .some(.newDeviceAvailable):
                        // A headset came: the system's choice wins.
                        if self.chosen == Self.speakerId || self.chosen == Self.receiverId { self.chosen = nil }
                        self.applyChoice()
                    case .some(.oldDeviceUnavailable):
                        // The headset went: back to the speaker, as a group call does, not to the earpiece.
                        if !self.hasExternalOutput, self.chosen != Self.receiverId { self.chosen = Self.speakerId }
                        self.applyChoice()
                    default: break
                    }
                    self.refresh()
                }
            })
        observers.append(
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { try? self?.reactivate() }
            })
    }
}
