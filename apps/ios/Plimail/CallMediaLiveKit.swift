import AVFoundation
import Combine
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

/// What a tile needs to show someone's camera instead of the avatar; nil while there is no picture.
@MainActor
protocol CallCameraProviding: AnyObject {
    /// `fit`: the whole picture inside the frame (full screen); otherwise it covers its tile.
    func cameraView(identity: String, isLocal: Bool, mirrored: Bool, fit: Bool) -> AnyView?
    /// The people whose picture is on screen: the media sends down those and no other.
    func setVisibleCameras(_ identities: Set<String>)
}

/// A change counter the screen view reads, so that it is drawn again when a track arrives or goes.
@MainActor @Observable
final class CallScreenTracks {
    private(set) var revision = 0
    nonisolated init() {}
    func changed() { revision += 1 }
}

/// Counts the frames that reach a remote picture's renderers (what the screen's own video view receives), for the watchdog
/// of frozen pictures. It draws nothing and never asks for anything: `isAdaptiveStreamEnabled` is false.
final class FrameCounter: NSObject, VideoRenderer, @unchecked Sendable {
    private let lock = NSLock()
    private var frames: UInt64 = 0

    var count: UInt64 { lock.withLock { frames } }
    var isAdaptiveStreamEnabled: Bool { false }
    var adaptiveStreamSize: CGSize { .zero }

    func render(frame: VideoFrame) { lock.withLock { frames += 1 } }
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
    /// What the call wants of the camera: the heartbeat closes a camera the call does not want (one the media published
    /// again by itself, for example).
    private var cameraWanted = false
    /// The software noise filter on the microphone. On unless the user turned it off; read when a microphone track is made.
    private var noiseReduction = true
    private var heartbeat: Task<Void, Never>?
    private var broadcastWatch: AnyCancellable?
    private var lastPeers: [CallPeer] = []
    private var lastShares: Set<String> = []
    private var lastScreens: Set<String> = []
    private var lastCameraTracks: Set<String> = []
    /// The flip in progress: an off or a leave waits for it, because the SDK's capture counter goes up before the capture
    /// really starts, and a stop that comes in between would stop nothing and the flip would then start the camera.
    private var flip: Task<Void, any Error>?
    private var visibleRunning = false
    private var visiblePending = false
    /// The people whose camera is on screen now (CallCameraTile): the others' pictures are not sent down.
    private var visibleCameras: Set<String> = []
    let tracks = CallScreenTracks()
    /// The frame counters on the remote pictures, by track; and the tracks whose statistics are switched on (once each).
    private var frameCounters: [ObjectIdentifier: (counter: FrameCounter, track: VideoTrack)] = [:]
    private var statsOn: [ObjectIdentifier: WeakTrack] = [:]

    /// Held weakly: a track that is gone gives its address, and so its identifier, to a later one.
    private struct WeakTrack { weak var track: Track? }

    /// Makes WebRTC's own audio session code register its observers (the audio device module is created on first use) and
    /// keep out of the session, before the app activates it: WebRTC's observers are then registered before the app's own, so after
    /// an interruption WebRTC has finished its part when the app puts the session back, and not on top of it.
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
        // No adaptive stream: it governs the shared screens too, sizing them by their view in points (blurry) and refusing the
        // calls that start and stop them. The cameras off screen are stopped by `setVisibleCameras` instead. Dynacast: the
        // layers nobody asked for are not encoded. The SDK's own suspension of the camera in the background is off: the call stops and restarts the camera
        // itself (RoomCallController.appWentToBackground), so that only a camera that was on comes back.
        // The phone's screen goes through the broadcast extension (`PlimailBroadcast`): no sound of the apps, 15 images a second.
        livekit = Room(
            roomOptions: RoomOptions(
                defaultScreenShareCaptureOptions: ScreenShareCaptureOptions(
                    dimensions: .h720_169, fps: 15, appAudio: false, useBroadcastExtension: true),
                dynacast: true, suspendLocalVideoTracksInBackground: false))
        super.init()
        livekit.delegates.add(delegate: self)
        // The broadcast ends without the app (iOS's red pill, the extension stopping, memory): the picture is taken off, so that
        // the others do not look at a frozen screen.
        broadcastWatch = BroadcastManager.shared.isBroadcastingPublisher.removeDuplicates().dropFirst().sink { [weak self] on in
            guard !on, let self else { return }
            Task { try? await self.livekit.localParticipant.setScreenShare(enabled: false) }
        }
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
    }

    func setMicrophone(enabled: Bool) async throws {
        lock.withLock { micWanted = enabled }
        // The options only count when the track is made (a first opening, or after a change of the filter); an existing
        // track is just unmuted or muted.
        try await livekit.localParticipant.setMicrophone(enabled: enabled, captureOptions: captureOptions())
        publishPeers(force: true)
    }

    // MARK: The screen

    /// The extension and the App Group are in this build (signed with them): without the group's container there is no
    /// socket between the extension and the app, and the sharing could not work.
    var canShareScreen: Bool {
        guard let id = Bundle.main.bundleIdentifier else { return false }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.\(id)") != nil
    }

    /// On: the SDK shows iOS's broadcast sheet (`BroadcastManager.requestActivation`) and publishes the screen when the
    /// user starts it there. Off: the broadcast is asked to stop (the red pill goes) and the track is unpublished.
    func setScreenShare(enabled: Bool) async throws {
        if enabled {
            guard canShareScreen else { throw LiveKitError(.invalidState, message: "no broadcast extension") }
            _ = try await livekit.localParticipant.setScreenShare(enabled: true)
        } else {
            if BroadcastManager.shared.isBroadcasting { BroadcastManager.shared.requestStop() }
            _ = try? await livekit.localParticipant.setScreenShare(enabled: false)
        }
        publishPeers(force: true)
    }

    // MARK: The camera

    /// Starts or ends the camera. Ending unpublishes the track, which stops the capture (the light goes out) and takes the
    /// picture off at once: the others see the avatar. Nothing here touches the microphone or the audio session: the camera
    /// capturer has no audio input.
    func setCamera(enabled: Bool, facing: CameraFacing) async throws {
        lock.withLock { cameraWanted = enabled }
        let local = livekit.localParticipant
        if enabled {
            if cameraPublication() == nil {
                do {
                    try await local.setCamera(
                        enabled: true, captureOptions: CameraCaptureOptions(position: facing == .front ? .front : .back))
                } catch {
                    throw Self.cameraError(error)
                }
            }
            // Turned off while it was starting: closed again, never left filming.
            if !lock.withLock({ cameraWanted }) { try await endCamera() }
        } else {
            // First behind a start that may be in flight: the SDK runs publications one at a time, so this returns once that
            // start is over and the track exists (muted by this). Then it is unpublished, which stops the capture.
            _ = try? await flipInProgress()?.value
            _ = try? await local.setCamera(enabled: false)
            try await endCamera()
        }
        publishPeers(force: true)
        applyCameras()
    }

    /// The flip restarts the capture (stop, then start) outside the track's own start and stop. A camera turned off, or a
    /// track replaced, while that ran would be left filming: the capture is stopped again then. When the flip fails the old
    /// side is taken back, and when even that fails the camera is ended (the caller shows it off).
    func switchCamera(to facing: CameraFacing) async throws {
        let task = Task { try await self.runFlip(to: facing) }
        lock.withLock { flip = task }
        defer { lock.withLock { if flip == task { flip = nil } } }
        try await task.value
    }

    private func flipInProgress() -> Task<Void, any Error>? { lock.withLock { flip } }

    private func runFlip(to facing: CameraFacing) async throws {
        guard lock.withLock({ cameraWanted }), let track = cameraPublication()?.track as? LocalVideoTrack,
            let capturer = track.capturer as? CameraCapturer
        else {
            throw LiveKitError(.invalidState, message: "no camera to switch")
        }
        let old: AVCaptureDevice.Position = capturer.position == .back ? .back : .front
        var failure: (any Error)?
        do {
            try await capturer.set(cameraPosition: facing == .front ? .front : .back)
        } catch {
            failure = error
            do {
                try await capturer.set(cameraPosition: old)
            } catch {
                try? await endCamera()
                lock.withLock { cameraWanted = false }
                throw CallMediaCameraError.closed
            }
        }
        // Off while the capture was restarting, or the track replaced by another one: this capture is stopped. A republish in
        // progress (no publication yet) is not a reason to stop a healthy capture.
        let current = cameraPublication()?.track
        if !lock.withLock({ cameraWanted }) || (current != nil && current !== track) {
            _ = try? await capturer.stopCapture()
        }
        if let failure { throw failure }
    }

    private func cameraPublication() -> LocalTrackPublication? {
        livekit.localParticipant.localVideoTracks.first { $0.source == .camera }
    }

    private func endCamera() async throws {
        let local = livekit.localParticipant
        for publication in local.localVideoTracks where publication.source == .camera {
            // The track first: an unpublish that fails midway has already dropped the publication and not yet stopped the
            // capture, which would then run with nothing to show for it.
            try? await publication.track?.stop()
            try await local.unpublish(publication: publication)
        }
    }

    /// What the call's words say of a failed start.
    private static func cameraError(_ error: any Error) -> any Error {
        guard let failure = error as? LiveKitError else { return error }
        switch failure.type {
        case .deviceNotFound: return CallMediaCameraError.notFound
        case .insufficientPermissions: return CallMediaCameraError.notAllowed
        default: return error
        }
    }

    /// The picture of someone's camera, once it is subscribed and not muted; nil: the tile shows the avatar. The own
    /// camera is the local track.
    @MainActor
    fileprivate func cameraTrack(identity: String, isLocal: Bool) -> VideoTrack? {
        for participant in everyone()
        where isLocal ? participant is LocalParticipant : participant.identity?.stringValue == identity {
            for publication in participant.videoTracks where publication.source == .camera && !publication.isMuted {
                if let track = publication.track as? VideoTrack { return track }
            }
        }
        return nil
    }

    private func everyone() -> [Participant] {
        var all: [Participant] = [livekit.localParticipant]
        for remote in livekit.remoteParticipants.values { all.append(remote) }
        return all
    }

    /// The tiles are drawn again when a camera picture arrives or goes (same counter as the shared screens).
    private func applyCameras() {
        var present = Set<String>()
        for participant in everyone() {
            for publication in participant.videoTracks
            where publication.source == .camera && !publication.isMuted && publication.track != nil {
                // The track as well as the person: a camera published again (a reconnection) is a new picture to draw.
                let track = publication.track.map { String(ObjectIdentifier($0).hashValue) } ?? ""
                present.insert("\(participant.identity?.stringValue ?? "")|\(publication.sid.stringValue)|\(track)")
            }
        }
        let changed = lock.withLock { () -> Bool in
            defer { lastCameraTracks = present }
            return lastCameraTracks != present
        }
        if changed { Task { @MainActor in self.tracks.changed() } }
    }

    /// Only the cameras that are on screen are sent down.
    func setVisibleCameras(_ identities: Set<String>) {
        lock.withLock { visibleCameras = identities }
        applyVisibleCameras()
    }

    /// The pictures are asked for one request at a time (a second pass waits for the first), so that two answers never cross.
    private func applyVisibleCameras() {
        let start = lock.withLock { () -> Bool in
            if visibleRunning {
                visiblePending = true
                return false
            }
            visibleRunning = true
            return true
        }
        guard start else { return }
        Task { [weak self] in
            while let self {
                await self.applyVisibleOnce()
                let again = self.lock.withLock { () -> Bool in
                    if self.visiblePending {
                        self.visiblePending = false
                        return true
                    }
                    self.visibleRunning = false
                    return false
                }
                if !again { return }
            }
        }
    }

    private func applyVisibleOnce() async {
        let wanted = lock.withLock { visibleCameras }
        for remote in livekit.remoteParticipants.values {
            let on = wanted.contains(remote.identity?.stringValue ?? "")
            for publication in remote.videoTracks where publication.source == .camera {
                guard let remotePublication = publication as? RemoteTrackPublication else { continue }
                try? await remotePublication.set(enabled: on)
            }
        }
    }

    /// A full reconnection can publish the camera again by itself: when the call has it off, it is closed again.
    private func closeUnwantedCamera() {
        guard !lock.withLock({ cameraWanted }), cameraPublication() != nil else { return }
        Task { try? await self.endCamera() }
    }

    /// What the microphone track is made with. Echo cancellation, gain control and the rest stay the SDK's own defaults for
    /// the device (on an iPhone, Apple's voice processing does them: the call's audio session is in voice chat mode and
    /// the switch never bypasses it, so echo cancellation is never lost). The switch adds WebRTC's own noise suppression and
    /// high-pass filter on top.
    private func captureOptions() -> AudioCaptureOptions {
        let on = lock.withLock { noiseReduction }
        return AudioCaptureOptions(noiseSuppression: on, highpassFilter: on)
    }

    /// The filter is chosen when the track is made, and cannot be changed on a track that exists: the microphone track is
    /// unpublished and made again. A muted microphone is only unpublished (no track, so nothing captures; it is made, with the
    /// new setting, when the user opens it). An open one is made again at once; if that fails the old setting is tried, and if
    /// nothing opens, this throws and the caller shows the microphone closed.
    func setNoiseReduction(enabled: Bool) async throws {
        let before = lock.withLock { () -> Bool in
            defer { noiseReduction = enabled }
            return noiseReduction
        }
        guard before != enabled else { return }
        let local = livekit.localParticipant
        guard let publication = local.audioTracks.first(where: { $0.source == .microphone }) as? LocalTrackPublication
        else { return }
        // Open, and meant to be: a microphone the call has muted or deafened is never opened by this.
        let wasOpen = !publication.isMuted && lock.withLock({ micWanted })
        do {
            // Silenced first: if the unpublish fails midway the microphone would otherwise go on (stopping an audio track does
            // not silence it, muting does).
            try? await publication.mute()
            try await local.unpublish(publication: publication)
        } catch {
            lock.withLock { noiseReduction = before }
            throw error
        }
        // A mute, a deafening or a phone call during the unpublish found no microphone to close: it is asked again here.
        guard wasOpen, lock.withLock({ micWanted }) else {
            publishPeers(force: true)
            return
        }
        do {
            try await local.setMicrophone(enabled: true, captureOptions: captureOptions())
        } catch {
            // The new setting did not open: the old one, so that the voice is not lost (if the call still wants it open).
            lock.withLock { noiseReduction = before }
            if lock.withLock({ micWanted }) {
                try await local.setMicrophone(enabled: true, captureOptions: captureOptions())
            }
            publishPeers(force: true)
            throw error
        }
        // The user may have closed the microphone while it was being made again: it is closed again, never left open.
        if !lock.withLock({ micWanted }) { _ = try? await local.setMicrophone(enabled: false) }
        publishPeers(force: true)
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

    // MARK: Statistics for the repairs

    /// How many remote microphones are read for the stuck-call sign: enough to prove the call carries sound, few enough to keep
    /// the once-a-second statistics cheap in a large room.
    private static let remoteMicsRead = 5

    /// Switches the track's statistics on (once); they are read from `Track.statistics` the next second.
    private func readStatistics(of track: Track) {
        let id = ObjectIdentifier(track)
        let first = lock.withLock { () -> Bool in
            if statsOn[id]?.track === track { return false }
            statsOn = statsOn.filter { $0.value.track != nil }
            statsOn[id] = WeakTrack(track: track)
            return true
        }
        guard first else { return }
        // Not once the room is closing: the SDK has stopped these timers before it closes the connection they read.
        Task {
            if self.livekit.connectionState == .connected {
                await track.set(reportStatistics: true)
            } else {
                // Asked again at the next reading, if there is one.
                self.lock.withLock { _ = self.statsOn.removeValue(forKey: id) }
            }
        }
    }

    private func counter(for track: VideoTrack) -> FrameCounter {
        let id = ObjectIdentifier(track)
        if let known = lock.withLock({ frameCounters[id]?.counter }) { return known }
        let made = FrameCounter()
        track.add(videoRenderer: made)
        lock.withLock { frameCounters[id] = (made, track) }
        return made
    }

    func health() async -> CallMediaHealth? {
        guard livekit.connectionState == .connected else { return nil }
        let (cameras, screens) = lock.withLock { (visibleCameras, watching) }
        var videos: [CallVideoSample] = []
        var remoteMics = 0
        var remoteCameras = 0
        var remoteReceived: UInt64 = 0
        let remotes = livekit.remoteParticipants.values.sorted { ($0.identity?.stringValue ?? "") < ($1.identity?.stringValue ?? "") }
        for remote in remotes {
            let identity = remote.identity?.stringValue ?? ""
            for publication in remote.videoTracks {
                let isScreen = publication.source == .screenShareVideo
                guard isScreen || publication.source == .camera else { continue }
                let key = "\(identity)|\(isScreen ? "screen" : "camera")"
                // No track or no statistics yet (just subscribed, or subscribed again): not judged, but still there, so that the
                // tries already made for this picture are not forgotten.
                let unread = CallVideoSample(key: key, watched: false, rendered: 0, packets: 0)
                guard let subscribed = publication as? RemoteTrackPublication, let track = subscribed.track as? VideoTrack else {
                    videos.append(unread)
                    continue
                }
                let frames = counter(for: track)
                readStatistics(of: track)
                guard let packets = track.statistics?.inboundRtpStream.first?.packetsReceived else {
                    videos.append(unread)
                    continue
                }
                remoteReceived += packets
                // Someone's camera counts as open only when it is asked down (a paused one sends nothing, and is no fault).
                if !isScreen, subscribed.isSubscribed, !subscribed.isMuted, subscribed.isEnabled { remoteCameras += 1 }
                let asked = isScreen ? screens.contains(identity) : cameras.contains(identity)
                let watched = asked && subscribed.isSubscribed && !subscribed.isMuted && subscribed.isEnabled
                videos.append(
                    CallVideoSample(key: key, watched: watched, rendered: frames.count, packets: packets))
            }
            for publication in remote.audioTracks where publication.source == .microphone {
                guard let subscribed = publication as? RemoteTrackPublication, subscribed.isSubscribed, let track = subscribed.track
                else { continue }
                let open = !subscribed.isMuted && remoteMics < Self.remoteMicsRead
                if open { readStatistics(of: track) }
                // What someone sent before they closed their microphone was received all the same.
                guard let packets = track.statistics?.inboundRtpStream.first?.packetsReceived else { continue }
                remoteReceived += packets
                if open { remoteMics += 1 }
            }
        }
        // For our own tracks, statistics that were read and list no outbound stream mean nothing sent, not « unknown »: behind an
        // offer that was never answered the SDK sends no other, and the track never gets a stream.
        var micPublished = false
        var micSent: UInt64 = 0
        if let publication = livekit.localParticipant.audioTracks.first(where: { $0.source == .microphone }),
            !publication.isMuted, let track = publication.track
        {
            readStatistics(of: track)
            if let statistics = track.statistics {
                micPublished = true
                micSent = statistics.outboundRtpStream.reduce(0) { $0 + ($1.packetsSent ?? 0) }
            }
        }
        // The own camera, with the packets of all its layers. With dynacast the server may stop a video nobody watches: its
        // silence alone proves nothing (the call decides with the server's list).
        var cameraPublished = false
        var cameraSent: UInt64 = 0
        if let publication = livekit.localParticipant.videoTracks.first(where: { $0.source == .camera }),
            !publication.isMuted, let track = publication.track
        {
            readStatistics(of: track)
            if let statistics = track.statistics {
                var layers = statistics.outboundRtpStream
                for extra in track.simulcastStatistics.values { layers += extra.outboundRtpStream }
                cameraPublished = true
                cameraSent = layers.reduce(0) { $0 + ($1.packetsSent ?? 0) }
            }
        }
        return CallMediaHealth(
            micPublished: micPublished, micSent: micSent, remoteMics: remoteMics + remoteCameras, remoteReceived: remoteReceived,
            videos: videos, cameraPublished: cameraPublished, cameraSent: cameraSent)
    }

    /// The time the server gets between the two requests: closer together it may take them for no change at all, and the picture
    /// that was let go here would never come back (same wait as on Android).
    private static let resubscribeGap = Duration.milliseconds(700)

    /// Takes the frame counters off the pictures that are gone (their track replaced, unsubscribed, or its owner left), so that
    /// the old track is freed at once; all of them at the end of the call.
    private func dropCounters(all: Bool = false) {
        var live = Set<ObjectIdentifier>()
        if !all {
            for remote in livekit.remoteParticipants.values {
                for publication in remote.videoTracks {
                    if let track = publication.track { live.insert(ObjectIdentifier(track)) }
                }
            }
        }
        let gone = lock.withLock { () -> [(counter: FrameCounter, track: VideoTrack)] in
            let gone = frameCounters.filter { !live.contains($0.key) }
            for id in gone.keys { frameCounters[id] = nil }
            return Array(gone.values)
        }
        for entry in gone { entry.track.remove(videoRenderer: entry.counter) }
    }

    func resubscribeVideo(key: String) async {
        let parts = key.split(separator: "|", maxSplits: 1).map(String.init)
        guard parts.count == 2 else { return }
        let source: Track.Source = parts[1] == "screen" ? .screenShareVideo : .camera
        for remote in livekit.remoteParticipants.values where remote.identity?.stringValue == parts[0] {
            for publication in remote.videoTracks where publication.source == source {
                guard let subscribed = publication as? RemoteTrackPublication else { continue }
                try? await subscribed.set(subscribed: false)
                try? await Task.sleep(for: Self.resubscribeGap)
                try? await subscribed.set(subscribed: true)
            }
        }
        await MainActor.run { tracks.changed() }
    }

    func disconnect() async {
        lock.withLock {
            disconnectRequested = true
            cameraWanted = false
            micWanted = false
        }
        stopHeartbeat()
        _ = try? await flipInProgress()?.value
        // Leaving, or being removed, ends the sharing too: the red pill must not stay behind a call that is over.
        if BroadcastManager.shared.isBroadcasting { BroadcastManager.shared.requestStop() }
        dropCounters(all: true)
        await livekit.disconnect()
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
        let camera = participant.videoTracks.first { $0.source == .camera && !$0.isMuted }
        // The picture's shape, once the media knows its size (the tile is 16:9 until then).
        // In plain steps: as one expression, Xcode 26.3 gives up on its types.
        var shape: Double = 16.0 / 9.0
        if let size: Dimensions = camera?.track?.dimensions ?? camera?.dimensions, size.height > 0 {
            shape = Double(size.width) / Double(size.height)
        }
        return CallPeer(
            identity: identity, name: name, isLocal: isLocal, isSpeaking: participant.isSpeaking, isMuted: muted,
            isSharingScreen: sharing, hasCamera: camera != nil,
            cameraAspect: shape)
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
            var tick = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard let self, !Task.isCancelled else { return }
                self.closeUnwantedMicrophone()
                self.closeUnwantedCamera()
                self.applyCameras()
                self.applyVisibleCameras()
                // The picture is said again every fifth second only: a change is announced at once by `publishPeers` anyway,
                // and a second-by-second repeat would redraw the call screen for nothing.
                tick += 1
                self.publishPeers(force: tick % 5 == 0)
                self.applyAudio()
                self.applyScreens()
                self.dropCounters()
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
    func room(_ room: Room, participantDidDisconnect participant: RemoteParticipant) {
        publishPeers()
        dropCounters()
    }
    func room(_ room: Room, didUpdateSpeakingParticipants participants: [Participant]) { publishPeers() }
    func room(_ room: Room, participant: Participant, didUpdateName name: String) { publishPeers() }
    /// A track that starts playing gets the person's volume, the silence of deafening and the watched screens at once, not
    /// at the next beat (up to a second of full volume otherwise).
    func room(_ room: Room, participant: RemoteParticipant, didSubscribeTrack publication: RemoteTrackPublication) {
        applyAudio()
        applyScreens()
        applyCameras()
        applyVisibleCameras()
        dropCounters()
    }
    /// A camera published by the SDK itself (the republish after a full reconnection) while the call wants it off is closed at
    /// once, not at the next beat.
    func room(_ room: Room, participant: LocalParticipant, didPublishTrack publication: LocalTrackPublication) {
        if publication.source == .camera { closeUnwantedCamera() }
    }
    func room(_ room: Room, participant: RemoteParticipant, didUnsubscribeTrack publication: RemoteTrackPublication) {
        applyCameras()
        dropCounters()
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

extension LiveKitCallMedia: CallCameraProviding {
    @MainActor
    func cameraView(identity: String, isLocal: Bool, mirrored: Bool, fit: Bool) -> AnyView? {
        guard let track = cameraTrack(identity: identity, isLocal: isLocal) else { return nil }
        // Cover: the picture fills its tile. Mirrored for its owner only, and only the front camera (a mirror shows the
        // person themselves the way they see themselves; the others always get the true picture).
        return AnyView(
            SwiftUIVideoView(track, layoutMode: fit ? .fit : .fill, mirrorMode: isLocal && mirrored ? .mirror : .off))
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
