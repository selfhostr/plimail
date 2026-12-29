import AVFoundation
import Observation
import PlimailKit
import SwiftUI
import UIKit

/// The call of the user, one at a time, for the whole app: it outlives the screens that started it (the call bar, the
/// call screen and the chat list all read it). It joins a room (`chat.joinRoom`), holds the audio session
/// (`CallAudioSession`), follows the media (`RoomCallController`, tested in PlimailKit) and says what went wrong.
/// Signing out, or a session the server ended, leaves the call; the app's own lock only hides it.
@MainActor @Observable
final class CallCenter {
    static let shared = CallCenter()

    private(set) var state = RoomCallState()
    /// The call screen is up (full screen over the app).
    var showsScreen = false
    /// A shared screen is being looked at full screen.
    var showsViewer = false
    /// What a manager's action (mute, remove) could not do, until the user reads it.
    private(set) var actionError: String?

    let audio = CallAudioSession()

    /// The room the user just left: asking for it again at once is a new join, not the call that is closing.
    private var leavingRoomId: String?
    private var chat: ChatStore?
    @ObservationIgnored private var client: PlimailClient?
    @ObservationIgnored private var media: (any CallMedia)?
    @ObservationIgnored private var controller: RoomCallController!
    private static let volumesKey = AccountTraces.callVolumes
    /// The noise filter switch, remembered on this phone. On unless the user turned it off.
    private static let noiseReductionKey = "callNoiseReduction"

    var isActive: Bool { state.isActive }
    /// The call has the audio session: the voice notes' player and recorder keep out of it.
    var holdsAudio: Bool { audio.isActive }

    /// The room as the list knows it now (who may manage it, who is in it).
    var room: ChatRoom? { chat?.room(state.roomId) }
    var canManage: Bool { room?.canManage == true }

    private init() {
        let stored = UserDefaults.standard.dictionary(forKey: Self.volumesKey) as? [String: Double] ?? [:]
        controller = RoomCallController(
            volumes: stored,
            noiseReduction: UserDefaults.standard.object(forKey: Self.noiseReductionKey) as? Bool ?? true,
            makeMedia: { [weak self] in
                let next = Self.makeEngine()
                self?.adopt(next)
                return next
            },
            join: { [weak self] id in
                guard let client = await self?.client else { throw PlimailError.unauthorized(nil) }
                return try await client.chatJoinRoom(id: id)
            },
            askMicrophone: { await Self.microphonePermission() },
            readRooms: { [weak self] in
                guard let client = await self?.client else { throw PlimailError.unauthorized(nil) }
                return try await client.chatRooms()
            },
            askCamera: { await Self.cameraPermission() },
            announceDeafened: { [weak self] id, deafened in
                guard let client = await self?.client else { throw PlimailError.unauthorized(nil) }
                try await client.chatRoomPresence(roomId: id, deafened: deafened)
            },
            isOnline: { Connectivity.shared.isOnline },
            serverSaysMuted: { [weak self] in
                guard let self, let me = self.state.me?.identity else { return false }
                return self.room?.participants.first { $0.identity == me }?.muted == true
            })
        controller.onChange = { [weak self] in self?.sync() }
        // iOS takes the camera away in the background: the call stops it then (the others see the avatar, the audio goes on)
        // and brings back only a camera that was on in this same call.
        NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in await self?.controller.appWentToBackground() }
        }
        audio.onInterruption = { [weak self] began, resume in
            guard let self else { return }
            Task {
                if began {
                    await self.controller.interruptionBegan()
                } else if resume {
                    await self.controller.interruptionEnded()
                }
            }
        }
    }

    /// The app is back on screen, and has decided whether it locks: the camera comes back once the user is really there, never
    /// behind the PIN screen, where nothing says that it films and nothing stops it.
    func appReturned(locked: Bool) {
        Task { await controller.appPlace(inFront: true, locked: locked) }
    }

    /// The PIN screen came over an app in use, or was unlocked.
    func lockChanged(_ locked: Bool) {
        guard UIApplication.shared.applicationState != .background else { return }
        Task { await controller.appPlace(inFront: true, locked: locked) }
    }

    /// The media of the call that starts, or of the one that is joined again: the tiles are on screen already then, and do not say
    /// it a second time, so the new media is told whose picture is looked at.
    private func adopt(_ next: any CallMedia) {
        media = next
        (next as? CallCameraProviding)?.setVisibleCameras(Set(seenBy.keys))
    }

    /// The media: LiveKit, or a stand-in for the UI tests (`-callFakeMedia`).
    private static func makeEngine() -> any CallMedia {
        if ProcessInfo.processInfo.arguments.contains("-callFakeMedia") { return UITestCallMedia() }
        return LiveKitCallMedia()
    }

    /// Whether the user lets the app use the camera (asks the first time). The camera is never opened without it, and the
    /// answer is read again by the controller: one that comes after the user left or turned the camera off opens nothing.
    private static func cameraPermission() async -> Bool {
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("-callFakeMedia") { return !arguments.contains("-callFakeCamDenied") }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return true
        case .notDetermined: return await AVCaptureDevice.requestAccess(for: .video)
        default: return false
        }
    }

    private static func microphonePermission() async -> Bool {
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("-callFakeMedia") { return !arguments.contains("-callFakeMicDenied") }
        switch AVAudioApplication.shared.recordPermission {
        case .granted: return true
        case .denied: return false
        default: return await AVAudioApplication.requestRecordPermission()
        }
    }

    // MARK: Joining and leaving

    /// Enters `room` (leaving the one the user is in) and shows the call screen.
    func join(_ room: ChatRoom, chat: ChatStore, client: PlimailClient) {
        guard room.canJoin else { return }
        if state.roomId == room.id, state.isActive, leavingRoomId != room.id {
            showsScreen = true
            return
        }
        leavingRoomId = nil
        self.chat = chat
        self.client = client
        actionError = nil
        VoicePlayback.shared.stop()
        // Nothing of the call works without the audio session; if it cannot be taken the call still tries, and says so.
        if !ProcessInfo.processInfo.arguments.contains("-callFakeMedia") {
            // WebRTC's audio code registers first and is told to leave the session alone, then the app takes it.
            LiveKitCallMedia.prepareAudioSession()
            do {
                try audio.activate()
            } catch {
                actionError = String(localized: "L'audio de l'iPhone n'est pas disponible : un appel ou une autre app l'utilise peut-être.")
            }
        }
        showsScreen = true
        Task { await controller.start(roomId: room.id, roomName: room.name) }
    }

    /// The user leaves.
    func leave() {
        leavingRoomId = state.roomId
        showsViewer = false
        showsScreen = false
        Task { await controller.leave() }
    }

    /// The session ended (sign-out, a refused session): the call goes at once.
    func endForSignOut() {
        showsViewer = false
        showsScreen = false
        chat = nil
        client = nil
        controller.forgetVolumes()
        // Nobody is there to read why: the state is cleared at once.
        Task { await controller.leave() }
    }

    /// The user read why the call ended.
    func dismissEnded() {
        showsViewer = false
        showsScreen = false
        controller.dismissEnded()
    }

    func dismissNotice() { controller.dismissNotice() }
    func dismissActionError() { actionError = nil }

    // MARK: In the call

    func toggleMicrophone() { Task { await controller.toggleMicrophone() } }
    func toggleDeafened() { Task { await controller.toggleDeafened() } }
    /// The notice's « Rejoindre »: a new connection to the same room, with what the user has kept.
    func rejoin() { Task { await controller.rejoin() } }
    func toggleCamera() { Task { await controller.toggleCamera() } }
    func switchCamera() { Task { await controller.switchCamera() } }
    func toggleScreenShare() { Task { await controller.toggleScreenShare() } }

    /// The picture of someone's camera for their tile, nil while there is none (the avatar shows then).
    func cameraView(for person: CallPeer, fit: Bool = false) -> AnyView? {
        (media as? CallCameraProviding)?.cameraView(
            identity: person.identity, isLocal: person.isLocal, mirrored: state.cameraFacing == .front, fit: fit)
    }

    /// A tile (or the full screen view) of `identity`'s camera is on screen, or no more: only those pictures are sent down.
    func cameraSeen(_ identity: String, by source: String, _ seen: Bool) {
        var sources = seenBy[identity] ?? []
        if seen { sources.insert(source) } else { sources.remove(source) }
        seenBy[identity] = sources.isEmpty ? nil : sources
        (media as? CallCameraProviding)?.setVisibleCameras(Set(seenBy.keys))
    }

    @ObservationIgnored private var seenBy: [String: Set<String>] = [:]

    /// Changes when a camera picture arrives or goes, so that the tiles are drawn again.
    var cameraRevision: Int { (media as? LiveKitCallMedia)?.tracks.revision ?? (media as? UITestCallMedia)?.tracks.revision ?? 0 }
    func setVolume(_ volume: Double, of identity: String) { controller.setVolume(volume, of: identity) }
    /// The noise filter switch (works during the call; the microphone keeps its open or closed state).
    func setNoiseReduction(_ on: Bool) { Task { await controller.setNoiseReduction(on) } }

    /// After an interruption that the system did not say to resume from: the user asks for the audio back.
    func resumeAudio() {
        Task {
            try? audio.reactivate()
            await controller.interruptionEnded()
        }
    }

    func watch(_ identity: String?) {
        controller.watch(identity)
        if identity == nil { showsViewer = false }
    }

    func screenView(identity: String) -> AnyView {
        (media as? CallScreenProviding)?.screenView(identity: identity) ?? AnyView(Color.black)
    }

    // MARK: Managers

    /// Closes someone's microphone (they can open it again).
    func mute(_ identity: String) {
        guard let client, let id = state.roomId else { return }
        Task {
            do { try await client.chatMuteRoomParticipant(roomId: id, identity: identity) } catch { report(error) }
        }
    }

    /// Takes someone out of the room.
    func remove(_ identity: String) {
        guard let client, let id = state.roomId else { return }
        Task {
            do { try await client.chatRemoveRoomParticipant(roomId: id, identity: identity) } catch { report(error) }
        }
    }

    private func report(_ error: any Error) {
        if let coded = error as? ChatAPIError {
            actionError = coded.text
        } else {
            actionError = String(localized: "Le serveur ne répond pas. Vérifiez la connexion.")
        }
    }

    // MARK: Following the controller

    private var savedVolumes: [String: Double] = [:]
    private var savedNoiseReduction = true
    /// While the call reconnects no sound runs, and iOS would suspend an app in the background in the middle of it.
    @ObservationIgnored private var reconnectTime: BackgroundTime?

    private func sync() {
        let next = controller.state
        if next.volumes != savedVolumes {
            savedVolumes = next.volumes
            UserDefaults.standard.set(next.volumes, forKey: Self.volumesKey)
        }
        if next.noiseReduction != savedNoiseReduction {
            savedNoiseReduction = next.noiseReduction
            UserDefaults.standard.set(next.noiseReduction, forKey: Self.noiseReductionKey)
        }
        state = next
        if next.phase == .reconnecting {
            if reconnectTime == nil { reconnectTime = BackgroundTime("callReconnect") }
        } else {
            reconnectTime?.end()
            reconnectTime = nil
        }
        // The screen being watched stopped, or the call is over: the viewer closes.
        if next.watching == nil { showsViewer = false }
        if !next.isActive {
            leavingRoomId = nil
            if audio.isActive {
                // A voice note still playing would be cut by the session going away: it stops first.
                VoicePlayback.shared.stop()
                audio.deactivate()
            }
        }
        switch next.phase {
        case .idle:
            showsViewer = false
            showsScreen = false
            media = nil
        case .ended:
            showsViewer = false
        case .joining, .connected, .reconnecting: break
        }
    }
}
