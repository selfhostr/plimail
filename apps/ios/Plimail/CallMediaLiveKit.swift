import AVFoundation
import Foundation
import LiveKit
import Observation
import PlimailKit
import SwiftUI

// The one file that knows LiveKit (livekit/client-sdk-swift, Apache-2.0, pinned in project.yml). Everything else talks to
// `CallMedia` (PlimailKit) and `CallScreenProviding`. Every call below was checked against the source of the pinned
// version (2.13.0), not against memory.

/// What a screen needs to show someone's shared screen, without importing the media library.
@MainActor
protocol CallScreenProviding: AnyObject {
    /// The shared screen of `identity`, filling its frame (the whole picture visible). Redraws when the picture arrives.
    func screenView(identity: String) -> AnyView
}

/// A change counter the screen view reads, so that it is drawn again when a track arrives or goes.
@MainActor @Observable
final class CallScreenTracks {
    private(set) var revision = 0
    nonisolated init() {}
    func changed() { revision += 1 }
}

final class LiveKitCallMedia: NSObject, CallMedia, RoomDelegate, @unchecked Sendable {
    private let livekit: Room
    private let lock = NSLock()
    private var continuation: AsyncStream<CallMediaEvent>.Continuation?
    private var volumes: [String: Double] = [:]
    private var deafened = false
    private var watching: Set<String> = []
    private var disconnectRequested = false
    /// What the call wants of the microphone, set first thing by `setMicrophone`: LiveKit publishes it again by itself after a
    /// full reconnection, and the heartbeat closes it when the call does not want it open.
    private var micWanted = false
    private var keepingAudioAlive = false
    private var heartbeat: Task<Void, Never>?
    private var lastPeers: [CallPeer] = []
    private var lastShares: Set<String> = []
    private var lastScreens: Set<String> = []
    let tracks = CallScreenTracks()

    /// Makes WebRTC's own audio session code register its observers (the audio device module is created on first use) and
    /// keep out of the session, before the app activates it: WebRTC then sees the activation and the interruptions after the
    /// app's own observers, not before, and no longer ends an interruption with `setActive(false)` on top of ours.
    /// Returns whether the engine is running (it is not yet, before a call).
    @MainActor @discardableResult
    static func prepareAudioSession() -> Bool {
        AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = false
        return AudioManager.shared.isEngineRunning
    }

    override init() {
        // The app owns the audio session (CallAudioSession): category, mode, routes, interruptions. LiveKit must not
        // change it behind our back, nor deactivate it under the voice notes.
        AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = false
        livekit = Room()
        super.init()
        livekit.delegates.add(delegate: self)
    }

    // MARK: CallMedia

    func events() -> AsyncStream<CallMediaEvent> {
        AsyncStream { continuation in
            lock.withLock { self.continuation = continuation }
        }
    }

    func connect(url: String, token: String) async throws {
        try await livekit.connect(url: url, token: token)
        publishPeers()
        startHeartbeat()
        await keepAudioAlive()
    }

    func setMicrophone(enabled: Bool) async throws {
        lock.withLock { micWanted = enabled }
        try await livekit.localParticipant.setMicrophone(enabled: enabled)
        publishPeers(force: true)
        if enabled { await keepAudioAlive() }
    }

    /// With the screen locked and nobody talking iOS may suspend an app that plays nothing. LiveKit's "recording always
    /// prepared" mode keeps the audio engine and the microphone pipeline running (muted) for the whole call, which the
    /// `audio` background mode allows. It needs the microphone permission (none asked here), and the iPhone shows its
    /// microphone indicator for as long as the call lasts. It persists across rooms in the SDK: `disconnect` turns it off.
    private func keepAudioAlive() async {
        guard AVAudioApplication.shared.recordPermission == .granted else { return }
        let already = lock.withLock { () -> Bool in
            defer { keepingAudioAlive = true }
            return keepingAudioAlive
        }
        if already { return }
        do {
            try await AudioManager.shared.setRecordingAlwaysPreparedMode(true)
        } catch {
            lock.withLock { keepingAudioAlive = false }
        }
    }

    func setVolume(_ volume: Double, identity: String) {
        lock.withLock { volumes[identity] = volume }
        applyAudio()
    }

    func setDeafened(_ deafened: Bool) {
        lock.withLock { self.deafened = deafened }
        applyAudio()
    }

    func setWatching(identity: String, _ watching: Bool) {
        lock.withLock {
            if watching { _ = self.watching.insert(identity) } else { _ = self.watching.remove(identity) }
        }
        applyScreens()
    }

    func disconnect() async {
        lock.withLock { disconnectRequested = true }
        stopHeartbeat()
        await livekit.disconnect()
        let kept = lock.withLock { () -> Bool in
            defer { keepingAudioAlive = false }
            return keepingAudioAlive
        }
        if kept { try? await AudioManager.shared.setRecordingAlwaysPreparedMode(false) }
        lock.withLock { continuation }?.yield(.disconnected(.requested))
        lock.withLock { continuation }?.finish()
        await MainActor.run { tracks.changed() }
    }

    // MARK: What the room looks like

    private func emit(_ event: CallMediaEvent) { _ = lock.withLock { continuation }?.yield(event) }

    private func peer(_ participant: Participant, isLocal: Bool) -> CallPeer {
        let identity = participant.identity?.stringValue ?? ""
        let name = participant.name.flatMap { $0.isEmpty ? nil : $0 } ?? identity
        let microphones = participant.audioTracks.filter { $0.source == .microphone }
        let muted = microphones.isEmpty || microphones.allSatisfy { $0.isMuted }
        let sharing = participant.videoTracks.contains { $0.source == .screenShareVideo && !$0.isMuted }
        return CallPeer(
            identity: identity, name: name, isLocal: isLocal, isSpeaking: participant.isSpeaking, isMuted: muted,
            isSharingScreen: sharing)
    }

    /// Tells the call who is in the room now (only when something changed).
    private func publishPeers(force: Bool = false) {
        var list = [peer(livekit.localParticipant, isLocal: true)]
        for remote in livekit.remoteParticipants.values { list.append(peer(remote, isLocal: false)) }
        let shares = Set(list.filter(\.isSharingScreen).map(\.identity))
        let (changed, sharesChanged): (Bool, Bool) = lock.withLock {
            let changed = list != lastPeers
            let sharesChanged = shares != lastShares
            lastPeers = list
            lastShares = shares
            return (changed, sharesChanged)
        }
        // The heartbeat says it again even when nothing changed: the call may be holding an older picture (a manager's mute
        // near the user's own change is lost otherwise).
        if changed || force { emit(.peers(list)) }
        if sharesChanged { Task { @MainActor in self.tracks.changed() } }
    }

    /// Applies each person's volume (and the silence of deafening) to what they publish, and the screens asked for.
    private func applyAudio() {
        let (volumes, deafened) = lock.withLock { (self.volumes, self.deafened) }
        for remote in livekit.remoteParticipants.values {
            let level = deafened ? 0 : (volumes[remote.identity?.stringValue ?? ""] ?? 1)
            for publication in remote.audioTracks {
                // LiveKit's volume runs 0 to 1 over a range of 0 to 10 of the audio source, whose own default is 1: 0.1 here
                // is the unchanged sound, so the person's volume only ever lowers it.
                (publication.track as? RemoteAudioTrack)?.volume = level * 0.1
            }
        }
    }

    /// A shared screen is only sent down to the phone while someone watches it.
    private func applyScreens() {
        let wanted = lock.withLock { watching }
        for remote in livekit.remoteParticipants.values {
            let on = wanted.contains(remote.identity?.stringValue ?? "")
            for publication in remote.videoTracks where publication.source == .screenShareVideo {
                guard let remotePublication = publication as? RemoteTrackPublication else { continue }
                Task { try? await remotePublication.set(enabled: on) }
            }
        }
        // The picture of a screen arrives (or goes) some time after it was asked for: the views are told.
        var present = Set<String>()
        for remote in livekit.remoteParticipants.values {
            for publication in remote.videoTracks where publication.source == .screenShareVideo && publication.track != nil {
                present.insert(remote.identity?.stringValue ?? "")
            }
        }
        let changed = lock.withLock { () -> Bool in
            defer { lastScreens = present }
            return lastScreens != present
        }
        if changed { Task { @MainActor in self.tracks.changed() } }
    }

    /// Tracks come and go without a callback this file depends on: the room is read again every second, which
    /// also keeps volumes and watched screens right for a track that arrived late.
    private func startHeartbeat() {
        stopHeartbeat()
        let task = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard let self, !Task.isCancelled else { return }
                self.closeUnwantedMicrophone()
                self.publishPeers(force: true)
                self.applyAudio()
                self.applyScreens()
            }
        }
        lock.withLock { heartbeat = task }
    }

    /// A full reconnection publishes the microphone again: when the call has it closed, it is closed again.
    private func closeUnwantedMicrophone() {
        guard !lock.withLock({ micWanted }), livekit.localParticipant.isMicrophoneEnabled() else { return }
        Task { try? await self.livekit.localParticipant.setMicrophone(enabled: false) }
    }

    private func stopHeartbeat() {
        let task = lock.withLock { () -> Task<Void, Never>? in
            let task = heartbeat
            heartbeat = nil
            return task
        }
        task?.cancel()
    }

    // MARK: RoomDelegate

    func room(_ room: Room, didUpdateConnectionState connectionState: ConnectionState, from oldConnectionState: ConnectionState) {
        if connectionState == .reconnecting {
            emit(.reconnecting)
        } else if oldConnectionState == .reconnecting && connectionState == .connected {
            emit(.reconnected)
            publishPeers()
        }
    }

    func room(_ room: Room, didDisconnectWithError error: LiveKitError?) {
        let requested = lock.withLock { disconnectRequested }
        if requested { return }
        let cause: CallDisconnectCause
        switch error?.type {
        case .participantRemoved: cause = .removed
        case .roomDeleted: cause = .roomDeleted
        case .duplicateIdentity: cause = .otherDevice
        default: cause = .lost
        }
        stopHeartbeat()
        emit(.disconnected(cause))
    }

    func room(_ room: Room, participantDidConnect participant: RemoteParticipant) { publishPeers() }
    func room(_ room: Room, participantDidDisconnect participant: RemoteParticipant) { publishPeers() }
    func room(_ room: Room, didUpdateSpeakingParticipants participants: [Participant]) { publishPeers() }
    func room(_ room: Room, participant: Participant, didUpdateName name: String) { publishPeers() }
    /// A track that starts playing gets the person's volume, the silence of deafening and the watched screens at once, not
    /// at the next beat (up to a second of full volume otherwise).
    func room(_ room: Room, participant: RemoteParticipant, didSubscribeTrack publication: RemoteTrackPublication) {
        applyAudio()
        applyScreens()
    }
    func room(
        _ room: Room, participant: Participant, trackPublication: TrackPublication, didUpdateIsMuted isMuted: Bool
    ) {
        publishPeers()
    }

    // MARK: Screens

    /// The track of `identity`'s shared screen, once it is subscribed.
    @MainActor
    fileprivate func screenTrack(identity: String) -> VideoTrack? {
        for remote in livekit.remoteParticipants.values where remote.identity?.stringValue == identity {
            for publication in remote.videoTracks where publication.source == .screenShareVideo {
                if let track = publication.track as? VideoTrack { return track }
            }
        }
        return nil
    }
}

extension LiveKitCallMedia: CallScreenProviding {
    @MainActor
    func screenView(identity: String) -> AnyView {
        AnyView(LiveKitScreenSurface(media: self, identity: identity))
    }
}

/// A shared screen drawn by LiveKit's own view, kept whole inside its frame; black while the picture is on its way.
private struct LiveKitScreenSurface: View {
    let media: LiveKitCallMedia
    let identity: String

    var body: some View {
        // Reading the counter redraws this view when a track arrives or goes.
        let _ = media.tracks.revision
        ZStack {
            Color.black
            if let track = media.screenTrack(identity: identity) {
                SwiftUIVideoView(track, layoutMode: .fit)
            }
        }
    }
}
