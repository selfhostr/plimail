public import Foundation

// The state of a call in a voice room, with no UIKit and no media library in it: a small state machine over a
// `CallMedia` that the app gives (LiveKit in the app, a fake in the tests). Behaviour: specs/api/chat-rooms.md.

/// One person in the call as the media connection sees them.
public struct CallPeer: Equatable, Sendable, Identifiable {
    /// The media identity: the user's id for a member, `bot:<id>` for a bot.
    public var identity: String
    public var name: String
    public var isLocal: Bool
    public var isSpeaking: Bool
    /// No open microphone.
    public var isMuted: Bool
    public var isSharingScreen: Bool
    /// A camera is published and not muted (the media is also what tells the picture is there).
    public var hasCamera: Bool
    /// Width over height of the camera picture, when the media knows it; 16:9 otherwise.
    public var cameraAspect: Double
    /// Their sound is off. The media does not know it: `RoomCallState.shownPeers` fills it in (the user's own from the
    /// call, the others' from the room list).
    public var isDeafened: Bool

    public var id: String { identity }
    public var isBot: Bool { identity.hasPrefix("bot:") }

    public init(
        identity: String, name: String, isLocal: Bool = false, isSpeaking: Bool = false, isMuted: Bool = false,
        isSharingScreen: Bool = false, hasCamera: Bool = false,
        cameraAspect: Double = 16.0 / 9.0, isDeafened: Bool = false
    ) {
        self.isDeafened = isDeafened
        self.identity = identity
        self.name = name
        self.isLocal = isLocal
        self.isSpeaking = isSpeaking
        self.isMuted = isMuted
        self.isSharingScreen = isSharingScreen
        self.hasCamera = hasCamera
        self.cameraAspect = cameraAspect
    }
}

/// What the screens show for someone's voice: crossed-out headphones for a deafened person (they are muted too, and the
/// headphones stand instead of the microphone), a crossed-out microphone for a muted one, nothing otherwise.
public enum VoiceMark: Equatable, Sendable {
    case none, muted, deafened

    public init(muted: Bool, deafened: Bool) {
        self = deafened ? .deafened : (muted ? .muted : .none)
    }

    /// Said to the screen reader, nil for nothing.
    public var spoken: String? {
        switch self {
        case .none: nil
        case .muted: String(localized: "Micro coupé", bundle: .module)
        case .deafened: String(localized: "Son coupé", bundle: .module)
        }
    }
}

extension CallPeer {
    public var voiceMark: VoiceMark { VoiceMark(muted: isMuted, deafened: isDeafened) }
}

extension ChatRoomParticipant {
    public var voiceMark: VoiceMark { VoiceMark(muted: muted, deafened: deafened) }
}

/// Which camera of the phone.
public enum CameraFacing: Equatable, Sendable {
    case front, back

    public var other: CameraFacing { self == .front ? .back : .front }
}

/// Why a camera could not start, as the media connection tells it. Anything else is "does not start".
public enum CallMediaCameraError: Error, Equatable, Sendable {
    /// The phone has no camera the app can use.
    case notFound
    /// The media server refuses the camera (an older server: the join token does not allow it).
    case notAllowed
    /// A switch failed and the old side could not be taken back: the media ended the camera.
    case closed
}

/// Why a call is over or could not start.
public enum CallEndReason: Equatable, Sendable {
    case signedOut
    /// A manager took the user out.
    case removed
    case roomDeleted
    /// The user entered a room from another device.
    case otherDevice
    /// The connection was lost and could not be taken back.
    case connectionLost
    case full
    case forbidden
    /// The room is gone, or the user may not know it.
    case notFound
    /// The server has no media server.
    case unavailable
    /// The media server does not answer.
    case unreachable
    /// Too many joins in a minute.
    case rateLimited
    case failed

    /// What the app tells the user.
    public var text: String {
        switch self {
        case .signedOut: String(localized: "Votre session est terminée.", bundle: .module)
        case .removed: String(localized: "Un responsable vous a retiré du salon.", bundle: .module)
        case .roomDeleted: String(localized: "Le salon a été supprimé.", bundle: .module)
        case .otherDevice: String(localized: "Vous êtes entré dans un salon depuis un autre appareil.", bundle: .module)
        case .connectionLost: String(localized: "La connexion a été perdue.", bundle: .module)
        case .full: String(localized: "Le salon est plein.", bundle: .module)
        case .forbidden: String(localized: "Ce salon est réservé à ses membres.", bundle: .module)
        case .notFound: String(localized: "Ce salon n'existe plus.", bundle: .module)
        case .unavailable: String(localized: "Les salons vocaux ne sont pas disponibles.", bundle: .module)
        case .unreachable: String(localized: "Le serveur audio ne répond pas. Réessayez dans un instant.", bundle: .module)
        case .rateLimited: String(localized: "Trop de tentatives. Réessayez dans un instant.", bundle: .module)
        case .failed: String(localized: "Impossible de rejoindre le salon.", bundle: .module)
        }
    }

    /// The reason of a refused or failed `chat.joinRoom`.
    public static func forJoin(_ error: any Error) -> CallEndReason {
        if let coded = error as? ChatAPIError {
            switch (coded.status, coded.code) {
            case (_, "chat_room_full"): return .full
            case (_, "chat_room_forbidden"): return .forbidden
            case (_, "chat_rooms_unavailable"): return .unavailable
            case (_, "chat_rooms_unreachable"): return .unreachable
            case (_, "rate_limited"), (429, _): return .rateLimited
            case (404, _): return .notFound
            case (403, _): return .forbidden
            case (409, _): return .full
            case (500..., _): return .unreachable
            default: return .failed
            }
        }
        if case PlimailError.unauthorized = error { return .signedOut }
        if error is CancellationError { return .failed }
        // Anything else is the network: no answer from the server.
        return .unreachable
    }
}

/// A thing to tell about without ending the call.
public enum CallNotice: Equatable, Sendable {
    /// The microphone is refused: the user listens only.
    case micDenied
    /// The microphone would not start.
    case micFailed
    /// A phone call or another app took the audio for a while.
    case interrupted
    /// The camera is refused in the phone's settings.
    case cameraDenied
    case cameraNotFound
    /// The media server does not take cameras (an older server).
    case cameraUnavailable
    /// The camera would not start, or would not switch.
    case cameraFailed
    /// The screen could not be shared (the broadcast would not start, or the server refuses it).
    case screenShareFailed
    /// The call says connected and carries nothing, and two repairs did not mend it: the screen offers « Rejoindre ».
    case stuck
    /// The phone's screen was being shared when the call was joined again: the sharing did not come along.
    case screenShareStopped

    public var text: String {
        switch self {
        case .micDenied:
            String(localized: "Micro refusé : vous écoutez seulement. Autorisez-le dans les Réglages de l'iPhone, puis réactivez-le.", bundle: .module)
        case .micFailed: String(localized: "Le micro ne démarre pas.", bundle: .module)
        case .interrupted: String(localized: "L'audio a été interrompu. Il reprend dès que possible.", bundle: .module)
        case .cameraDenied: String(localized: "Caméra refusée : autorisez-la dans les réglages, puis réactivez-la.", bundle: .module)
        case .cameraNotFound: String(localized: "Aucune caméra trouvée.", bundle: .module)
        case .cameraUnavailable: String(localized: "Ce serveur ne permet pas encore la caméra dans les salons.", bundle: .module)
        case .cameraFailed: String(localized: "La caméra ne démarre pas.", bundle: .module)
        case .screenShareFailed: String(localized: "Le partage d'écran ne démarre pas.", bundle: .module)
        case .screenShareStopped: String(localized: "Le partage d'écran s'est arrêté pendant la reconnexion. Relancez-le si besoin.", bundle: .module)
        case .stuck: String(localized: "L'appel semble bloqué : rien ne passe. Rejoignez le salon pour le relancer.", bundle: .module)
        }
    }
}

extension CallEndReason {
    /// What a removal really was. The media server says "removed" for a manager's action, for access lost and for the user's
    /// own entry from another device: the rooms as the server lists them now tell which.
    public static func afterRemoval(roomId: String, identity: String, rooms: [ChatRoom]) -> CallEndReason {
        guard let room = rooms.first(where: { $0.id == roomId }) else { return .roomDeleted }
        if !room.canJoin { return .forbidden }
        if rooms.contains(where: { $0.id != roomId && $0.participants.contains { $0.identity == identity } }) {
            return .otherDevice
        }
        return .removed
    }
}

public enum CallDisconnectCause: Equatable, Sendable {
    /// The user, or the app, asked for it.
    case requested
    case removed
    case roomDeleted
    case otherDevice
    /// The connection was lost and not recovered.
    case lost
}

/// What the media connection tells the call.
public enum CallMediaEvent: Equatable, Sendable {
    /// Everyone now in the call, the user included.
    case peers([CallPeer])
    case reconnecting
    case reconnected
    case disconnected(CallDisconnectCause)
}

/// The media connection of one call. The app implements it over LiveKit (one file), the tests with a fake. A value is
/// used for one call only.
public protocol CallMedia: AnyObject, Sendable {
    func events() -> AsyncStream<CallMediaEvent>
    func connect(url: String, token: String) async throws
    func setMicrophone(enabled: Bool) async throws
    /// Chooses whether the voice goes out through the software noise filter, now and for every microphone opened later.
    /// With no microphone published yet it only remembers the choice. With one, the microphone is made again with the
    /// new setting: one that is closed stays closed (nothing is opened), one that is open goes on after a short gap.
    /// Echo cancellation is never part of it. Throws when the setting could not be applied; the caller then puts the
    /// microphone back as it wants it.
    func setNoiseReduction(enabled: Bool) async throws
    /// Starts (true) or stops (false) the camera. Stopping really ends the capture (the light goes out) and takes the
    /// picture off: the others see the avatar. It never touches the microphone nor the audio session. Throws
    /// `CallMediaCameraError` for a missing camera or a refusing server, any other error for a camera that will not start.
    func setCamera(enabled: Bool, facing: CameraFacing) async throws
    /// Moves the running camera to the other side. Throws when it cannot; the camera then goes on as it was.
    func switchCamera(to facing: CameraFacing) async throws
    /// This phone can share its screen: the broadcast extension and its App Group are there. False in a build without them.
    var canShareScreen: Bool { get }
    /// Starts (true) or stops (false) the sharing of the phone's screen. Starting only asks iOS for its broadcast sheet:
    /// the sharing is on when the user starts it there, and the media then tells it through the peers (`isSharingScreen`
    /// of the user). Stopping ends the broadcast (the red pill goes) and takes the picture off. Throws when it could not
    /// be asked.
    func setScreenShare(enabled: Bool) async throws
    /// 0 to 1, for one person's voice.
    func setVolume(_ volume: Double, identity: String)
    /// Silences everyone for the user only.
    func setDeafened(_ deafened: Bool)
    /// Asks the media server to send (or stop sending) someone's shared screen: nobody pays for a screen nobody watches.
    func setWatching(identity: String, _ watching: Bool)
    func disconnect() async
    /// What the media statistics say now, for the two repairs (`CallRepair.swift`); nil: no sign, nothing is judged. A media
    /// without statistics keeps the default and the repairs never act.
    func health() async -> CallMediaHealth?
    /// Subscribes again to one remote picture (`CallVideoSample.key`): unsubscribes and subscribes, audio untouched.
    func resubscribeVideo(key: String) async
}

extension CallMedia {
    public func health() async -> CallMediaHealth? { nil }
    public func resubscribeVideo(key: String) async {}
    public var canShareScreen: Bool { false }
    public func setScreenShare(enabled: Bool) async throws {}
}

public struct RoomCallState: Equatable, Sendable {
    public enum Phase: Equatable, Sendable {
        case idle
        case joining
        case connected
        case reconnecting
        /// Over, with the reason, until the app dismisses it.
        case ended(CallEndReason)
    }

    public var phase = Phase.idle
    public var roomId: String?
    public var roomName = ""
    public var peers: [CallPeer] = []
    /// The user's microphone is open.
    public var micEnabled = false
    /// The microphone was refused: the user listens only.
    public var micDenied = false
    /// Everyone is silenced for the user, and their microphone is closed too, as in a voice channel.
    public var deafened = false
    /// A phone call or another app has the audio.
    public var interrupted = false
    public var notice: CallNotice?
    /// Each person's volume, 0 to 1, by identity; absent is 1.
    public var volumes: [String: Double] = [:]
    /// Whose shared screen the user is watching.
    public var watching: String?
    /// The voice goes out through the noise filter (on unless the user turned it off).
    public var noiseReduction = true
    /// The user's camera is filming. Off at every join, never remembered.
    public var cameraEnabled = false
    /// The camera is being started (the permission prompt, then the capture): the button waits.
    public var cameraBusy = false
    /// The camera was refused: the user is asked again at the next tap (iOS answers at once with the setting).
    public var cameraDenied = false
    /// Which camera films, for the mirror and the switch.
    public var cameraFacing = CameraFacing.front
    /// The phone can share its screen in this call (the media says so once connected): the call shows the button.
    public var screenShareAvailable = false
    /// The user's own screen is being shared (the media's own peer says so, also when iOS's red pill started or stopped it).
    public var isSharingOwnScreen: Bool { peers.contains { $0.isLocal && $0.isSharingScreen } }

    public init() {}

    /// A call is on, or being set up: the bar shows, the audio session is held.
    public var isActive: Bool {
        switch phase {
        case .joining, .connected, .reconnecting: true
        case .idle, .ended: false
        }
    }

    public var endReason: CallEndReason? {
        if case .ended(let reason) = phase { return reason }
        return nil
    }

    public var sharers: [CallPeer] { peers.filter(\.isSharingScreen) }
    public var me: CallPeer? { peers.first(where: \.isLocal) }

    public func volume(of identity: String) -> Double { volumes[identity] ?? 1 }

    /// The people as the screens draw them. Whether someone's sound is off is not in the media: the user's own comes from
    /// the call at once (before the server has heard of it), the others' from the room as the list knows it. A deafened
    /// person is muted too.
    public func shownPeers(room: ChatRoom?) -> [CallPeer] {
        let listed = room?.id == roomId ? room?.participants ?? [] : []
        return peers.map { peer in
            var shown = peer
            let deaf = peer.isLocal ? deafened : listed.contains { $0.identity == peer.identity && $0.deafened }
            if deaf {
                shown.isDeafened = true
                shown.isMuted = true
            }
            return shown
        }
    }

    /// The user first, then the others by name.
    static func ordered(_ peers: [CallPeer]) -> [CallPeer] {
        peers.sorted {
            if $0.isLocal != $1.isLocal { return $0.isLocal }
            let order = $0.name.localizedStandardCompare($1.name)
            return order == .orderedSame ? $0.identity < $1.identity : order == .orderedAscending
        }
    }
}

/// One call at a time. Joins a room, follows the media, and keeps the state the screens draw. Everything runs on the main
/// actor; `onChange` is called after each change of `state`.
@MainActor
public final class RoomCallController {
    public private(set) var state = RoomCallState() {
        didSet { if state != oldValue { onChange?() } }
    }
    public var onChange: (@MainActor () -> Void)?

    private let makeMedia: @MainActor () -> any CallMedia
    private let join: @Sendable (String) async throws -> ChatRoomJoin
    private let askMicrophone: @MainActor () async -> Bool
    private let readRooms: (@Sendable () async throws -> [ChatRoom])?
    private let askCamera: @MainActor () async -> Bool
    private let announceDeafened: (@Sendable (String, Bool) async throws -> Void)?
    private let isOnline: @MainActor () -> Bool
    private let serverSaysMuted: @MainActor () -> Bool
    private var cameraListInFlight = false
    /// A rejoin is under way, from the end of the old connection to the moment the new one is told what the user wants. Until
    /// then the buttons only change that wish: `state.micEnabled`, `state.deafened`, `rejoinCamera`.
    private var rejoining = false
    private var rejoinCamera = false
    private var inBackground = false
    private var stuck = StuckCallDetector()
    private var video = VideoWatchdog()
    private var healthTask: Task<Void, Never>?
    /// Seconds between two readings of the media statistics. The tests turn the watch off and read by hand (`healthTick`).
    var healthPeriod: Double? = 1
    private var removalTask: Task<Void, Never>?
    /// Seconds to wait before asking again why a removal happened (as the web does).
    static let explainAgain: [Double] = [0.7, 1.5, 3]
    /// Seconds after a reconnection during which a camera the media does not show yet is not taken for lost.
    static let reconnectGrace = 10.0
    /// Waits, for the tests to replace.
    var pause: @MainActor (Double) async -> Void = { try? await Task.sleep(for: .seconds($0)) }
    /// Changes of the microphone that were asked of the media and not answered yet.
    private var micOperations = 0
    private var media: (any CallMedia)?
    private var eventsTask: Task<Void, Never>?
    /// Each start takes a number: an answer that comes after the user left or joined another room is dropped.
    private var attempt = 0
    private var micBeforeDeafen = false
    private var micBeforeInterruption = false
    /// The microphone state the last request in flight asks for (nil: none in flight).
    private var micPending: Bool?
    /// When the user's own microphone last changed here: media events older than that can still be on their way.
    private var micChangedAt = Date.distantPast
    /// Each start or stop of the camera takes a number: a permission answer or a capture that starts after the user
    /// turned it off, left or was removed finds another number and closes the capture it just opened.
    private var cameraRequest = 0
    /// Changes of the camera asked of the media and not answered yet.
    private var cameraOperations = 0
    private var cameraChangedAt = Date.distantPast
    /// The camera was on when the app went to the background of this same call: it comes back with the app, only then.
    private var cameraBeforeBackground = false
    /// What the call wants of the camera (on from the tap that starts it, off from the one that stops it).
    private var cameraWanted = false
    /// After a full reconnection the media publishes the camera again on its own, a moment later: the picture is not
    /// taken for lost before this time.
    private var cameraGraceUntil = Date.distantPast
    /// Times a refused (404) announcement is tried, one second apart: the server hears of a new connection a moment after
    /// the person has it (as the web does). Any other failure is not tried again.
    static let announceTries = 4
    /// What the server must be told about the sound (nil: nothing). One worker sends it, one request at a time, so that
    /// two answers never cross: the last wish is the last one sent.
    private var deafenWish: Bool?
    private var deafenWorker: Task<Void, Never>?
    /// An announcement failed for another reason than a 404: the server may hold an older state, so the next
    /// reconnection tells it again whatever the state is.
    private var deafenUnsure = false
    /// The time, for the tests.
    public var now: @MainActor () -> Date = { Date() }

    /// - Parameters:
    ///   - join: `chat.joinRoom` for a room id.
    ///   - askMicrophone: whether the user lets the app use the microphone (asks the first time).
    ///   - readRooms: `chat.rooms`, to tell why a removal happened.
    ///   - announceDeafened: `chat.roomPresence` for a room id and whether the sound is off.
    ///   - isOnline: the phone has a network (a call is never judged stuck without one).
    ///   - serverSaysMuted: the room list says the user is muted (confirms a stuck microphone sooner).
    public init(
        volumes: [String: Double] = [:], noiseReduction: Bool = true, makeMedia: @escaping @MainActor () -> any CallMedia,
        join: @escaping @Sendable (String) async throws -> ChatRoomJoin,
        askMicrophone: @escaping @MainActor () async -> Bool,
        readRooms: (@Sendable () async throws -> [ChatRoom])? = nil,
        askCamera: @escaping @MainActor () async -> Bool = { true },
        announceDeafened: (@Sendable (String, Bool) async throws -> Void)? = nil,
        isOnline: @escaping @MainActor () -> Bool = { true },
        serverSaysMuted: @escaping @MainActor () -> Bool = { false }
    ) {
        self.isOnline = isOnline
        self.serverSaysMuted = serverSaysMuted
        self.announceDeafened = announceDeafened
        self.askCamera = askCamera
        self.readRooms = readRooms
        self.makeMedia = makeMedia
        self.join = join
        self.askMicrophone = askMicrophone
        state.volumes = volumes
        state.noiseReduction = noiseReduction
    }

    // MARK: Joining and leaving

    /// Enters a room, leaving the one the user is in first.
    public func start(roomId: String, roomName: String) async {
        attempt += 1
        let mine = attempt
        await stopMedia()
        guard mine == attempt else { return }
        var next = RoomCallState()
        next.volumes = state.volumes
        next.noiseReduction = state.noiseReduction
        next.phase = .joining
        next.roomId = roomId
        next.roomName = roomName
        micBeforeDeafen = false
        micBeforeInterruption = false
        dropDeafenAnnouncement()
        micOperations = 0
        micPending = nil
        cameraRequest += 1
        cameraOperations = 0
        cameraBeforeBackground = false
        cameraWanted = false
        cameraGraceUntil = .distantPast
        state = next
        stuck = StuckCallDetector()
        video = VideoWatchdog()
        await connectRoom(roomId, attempt: mine, isRejoin: false)
    }

    /// Enters the same room again with a new connection, when the call says connected and carries nothing (or from the
    /// notice's button). Keeps what the user has: the microphone open or closed (a closed one is never opened), the sound
    /// off, the camera, the volumes, the screen being watched; the audio session is not touched, so the route stays. Shown as
    /// « Reconnexion » until it is back; the buttons go on working meanwhile. A sharing of the phone's own screen ends with the
    /// old connection, and the user is told. `byUser`: the repairs start over.
    ///
    /// Does nothing without a live connection: a leave, a join or another rejoin under way has already taken the media, and
    /// wins (the state still says connected while the old media closes).
    public func rejoin(byUser: Bool = true) async {
        guard !rejoining, media != nil, let roomId = state.roomId else { return }
        guard state.phase == .connected || (byUser && state.phase == .reconnecting) else { return }
        if byUser { stuck.reset() } else if state.interrupted { return }
        // The last wish counts, also when the media has not answered it yet.
        var micOpen = micPending ?? state.micEnabled
        if micOpen, state.deafened || state.interrupted {
            if state.deafened { micBeforeDeafen = true }
            if state.interrupted { micBeforeInterruption = true }
            micOpen = false
        }
        let camera = cameraWanted || cameraBeforeBackground
        let shared = state.isSharingOwnScreen
        attempt += 1
        let mine = attempt
        let old = detachMedia()
        rejoining = true
        rejoinCamera = camera
        micOperations = 0
        micPending = nil
        cameraOperations = 0
        cameraGraceUntil = now().addingTimeInterval(Self.reconnectGrace)
        video = VideoWatchdog()
        var next = state
        next.phase = .reconnecting
        if next.notice == .stuck { next.notice = nil }
        if shared { next.notice = .screenShareStopped }
        next.micEnabled = micOpen
        next.cameraEnabled = false
        next.cameraBusy = camera && !inBackground
        next.screenShareAvailable = false
        for i in next.peers.indices where next.peers[i].isLocal {
            next.peers[i].isSharingScreen = false
            next.peers[i].hasCamera = false
        }
        state = next
        await old?.disconnect()
        guard mine == attempt else { return }
        await connectRoom(roomId, attempt: mine, isRejoin: true)
    }

    /// The call is over: only the reason stays on screen, in one change of the state. A notice or an interruption of the call that
    /// was there says nothing any more, and its button (« Rejoindre », « Reprendre l'audio ») would do nothing.
    private func showEnded(_ reason: CallEndReason) {
        rejoining = false
        rejoinCamera = false
        var next = state
        next.peers = []
        next.watching = nil
        next.notice = nil
        next.interrupted = false
        next.screenShareAvailable = false
        next.micEnabled = false
        next.cameraEnabled = false
        next.cameraBusy = false
        next.phase = .ended(reason)
        state = next
    }

    /// Asks for a grant, makes the media, connects, and applies what the user wants: shared by a join and a rejoin.
    private func connectRoom(_ roomId: String, attempt mine: Int, isRejoin: Bool) async {
        let granted: ChatRoomJoin
        do {
            granted = try await join(roomId)
        } catch {
            guard mine == attempt else { return }
            showEnded(CallEndReason.forJoin(error))
            return
        }
        guard mine == attempt else { return }

        let media = makeMedia()
        self.media = media
        let stream = media.events()
        // Before the connection, so that the first microphone is made with the user's choice.
        try? await media.setNoiseReduction(enabled: state.noiseReduction)
        eventsTask = Task { [weak self] in
            for await event in stream {
                self?.handle(event, attempt: mine)
            }
        }
        do {
            try await media.connect(url: granted.url, token: granted.token)
        } catch {
            guard mine == attempt else { return }
            await stopMedia()
            guard mine == attempt else { return }
            showEnded(.unreachable)
            return
        }
        guard mine == attempt else {
            await media.disconnect()
            return
        }
        if state.phase == .joining || (isRejoin && state.phase == .reconnecting) { state.phase = .connected }
        // A new connection: the readings, and what was received on the old one, start from zero.
        stuck.connected(at: Int(now().timeIntervalSince1970 * 1000))
        state.screenShareAvailable = media.canShareScreen
        for (identity, volume) in state.volumes { media.setVolume(volume, identity: identity) }
        startHealthWatch(attempt: mine)
        // From here on the buttons act on the new media.
        rejoining = false
        guard isRejoin else {
            await openMicrophone(attempt: mine)
            return
        }
        // A rejoin: the new connection knows nothing of what the user had chosen.
        if state.deafened {
            media.setDeafened(true)
            announce(true)
        }
        if let watched = state.watching { media.setWatching(identity: watched, true) }
        let camera = rejoinCamera
        rejoinCamera = false
        if camera, inBackground {
            // iOS films nothing there: the camera comes back with the app.
            cameraBeforeBackground = true
            state.cameraBusy = false
        }
        let request = cameraRequest
        micChangedAt = now()
        if state.micEnabled { await setMic(true, attempt: mine) }
        // Turned off, or the app left the screen, while the microphone was opening: another number.
        if camera, !inBackground, isCurrent(mine, request) { await openCamera(media: media) }
    }

    /// Leaves the room (the user's choice, a sign-out): the state goes back to idle.
    public func leave() async {
        attempt += 1
        let mine = attempt
        await stopMedia()
        // A room entered while the media was closing is the call now: it is not reset to idle.
        guard mine == attempt else { return }
        let volumes = state.volumes
        let noiseReduction = state.noiseReduction
        state = RoomCallState()
        state.volumes = volumes
        state.noiseReduction = noiseReduction
    }

    /// The app is told the user cannot be in a call any more (the session ended): the call goes, and says why.
    public func end(_ reason: CallEndReason) async {
        guard state.isActive else { return }
        attempt += 1
        let mine = attempt
        await stopMedia()
        guard mine == attempt else { return }
        showEnded(reason)
    }

    /// Clears an ended call once the user has read why.
    public func dismissEnded() {
        guard case .ended = state.phase else { return }
        let volumes = state.volumes
        let noiseReduction = state.noiseReduction
        state = RoomCallState()
        state.volumes = volumes
        state.noiseReduction = noiseReduction
    }

    /// Waits for the reading that tells why a removal happened (for the tests).
    func settled() async { await removalTask?.value }

    public func dismissNotice() { state.notice = nil }

    private func stopMedia() async { await detachMedia()?.disconnect() }

    /// Takes the media away from the call at once; what is returned is still to be disconnected.
    private func detachMedia() -> (any CallMedia)? {
        rejoining = false
        rejoinCamera = false
        dropDeafenAnnouncement()
        healthTask?.cancel()
        healthTask = nil
        // A camera that is being started finds another number and closes itself; the disconnection ends the capture too.
        cameraRequest += 1
        cameraBeforeBackground = false
        cameraWanted = false
        removalTask?.cancel()
        removalTask = nil
        eventsTask?.cancel()
        eventsTask = nil
        let old = media
        media = nil
        return old
    }

    // MARK: The microphone and the sound

    private func openMicrophone(attempt mine: Int) async {
        let allowed = await askMicrophone()
        guard mine == attempt, state.isActive, media != nil || rejoining else { return }
        guard allowed else {
            state.micDenied = true
            state.micEnabled = false
            state.notice = .micDenied
            return
        }
        state.micDenied = false
        await setMic(true, attempt: mine)
    }

    /// The one way to open or close the microphone. A change asked while the user deafened themselves or a phone call came
    /// is not allowed to leave the microphone open: it is closed again and remembered for when that ends.
    @discardableResult
    private func setMic(_ on: Bool, attempt mine: Int) async -> Bool {
        guard media != nil || rejoining else { return false }
        // Deafened, or the phone has the audio: the microphone is not even opened, and comes back with the sound.
        if on, state.deafened || state.interrupted {
            if state.deafened { micBeforeDeafen = true }
            if state.interrupted { micBeforeInterruption = true }
            state.micEnabled = false
            return false
        }
        if rejoining {
            // The new connection opens it, or not, once it is there.
            state.micEnabled = on
            return true
        }
        guard let media else { return false }
        micOperations += 1
        // What the call wants of the microphone from now on, before the media has answered: a failed noise change must not
        // put back a microphone this is closing.
        micPending = on
        defer {
            if mine == attempt {
                micOperations = max(0, micOperations - 1)
                if micOperations == 0 { micPending = nil }
            }
        }
        do {
            try await media.setMicrophone(enabled: on)
        } catch {
            guard mine == attempt else { return false }
            state.micEnabled = false
            state.notice = .micFailed
            return false
        }
        guard mine == attempt else { return false }
        if on, state.deafened || state.interrupted {
            if state.deafened { micBeforeDeafen = true }
            if state.interrupted { micBeforeInterruption = true }
            state.micEnabled = false
            micChangedAt = now()
            try? await media.setMicrophone(enabled: false)
            return false
        }
        state.micEnabled = on
        micChangedAt = now()
        return true
    }

    /// The microphone button. After a refusal it asks again (iOS answers at once with what the user chose in Réglages);
    /// while deafened it does nothing.
    public func toggleMicrophone() async {
        guard state.isActive, !state.deafened, !state.interrupted, media != nil || rejoining else { return }
        let mine = attempt
        if state.micDenied || (!state.micEnabled && state.notice == .micFailed) {
            await openMicrophone(attempt: mine)
            return
        }
        state.notice = nil
        // The failure leaves the button as it was and says so (`setMic` sets the notice).
        let target = !state.micEnabled
        let wasEnabled = state.micEnabled
        if !(await setMic(target, attempt: mine)), mine == attempt, target == false { state.micEnabled = wasEnabled }
    }

    /// The noise filter switch, usable during the call. The microphone keeps the state the user gave it: a muted one
    /// is never opened by this, and when the change fails the microphone goes on as it was (or, if it cannot, shows
    /// closed and says so).
    public func setNoiseReduction(_ on: Bool) async {
        guard on != state.noiseReduction else { return }
        // Not in a call: only the choice for the next one.
        guard state.isActive, let media else {
            state.noiseReduction = on
            return
        }
        let mine = attempt
        let before = state.noiseReduction
        state.noiseReduction = on
        micOperations += 1
        defer { if mine == attempt { micOperations = max(0, micOperations - 1) } }
        do {
            try await media.setNoiseReduction(enabled: on)
        } catch {
            guard mine == attempt else { return }
            state.noiseReduction = before
            await restoreMicrophone(attempt: mine)
            return
        }
        guard mine == attempt else { return }
        micChangedAt = now()
    }

    /// After a failed change of the filter: the microphone is put back as the call wants it (open only when it is
    /// meant to be), and if it cannot be, the button says closed and the notice says why.
    private func restoreMicrophone(attempt mine: Int) async {
        guard let media else { return }
        let wanted = (micPending ?? state.micEnabled) && !state.deafened && !state.interrupted
        do {
            try await media.setMicrophone(enabled: wanted)
        } catch {
            guard mine == attempt else { return }
            if wanted {
                state.micEnabled = false
                state.notice = .micFailed
            }
        }
        micChangedAt = now()
    }

    /// Silences everyone for the user and closes their microphone; coming back reopens it if it was open.
    public func toggleDeafened() async {
        guard state.isActive, media != nil || rejoining else { return }
        let mine = attempt
        let deafen = !state.deafened
        state.deafened = deafen
        media?.setDeafened(deafen)
        announce(deafen)
        if deafen {
            micBeforeDeafen = state.micEnabled || micBeforeInterruption
            micBeforeInterruption = false
            if state.micEnabled {
                state.micEnabled = false
                micChangedAt = now()
                try? await media?.setMicrophone(enabled: false)
            }
        } else if micBeforeDeafen, !state.micDenied {
            micBeforeDeafen = false
            if state.interrupted {
                // The phone has the audio: the microphone comes back when it gives it back.
                micBeforeInterruption = true
            } else {
                await setMic(true, attempt: mine)
            }
        }
    }

    public func setVolume(_ volume: Double, of identity: String) {
        let clamped = min(1, max(0, volume))
        state.volumes[identity] = clamped
        media?.setVolume(clamped, identity: identity)
    }

    /// The people they were given to are those of somebody who left.
    public func forgetVolumes() { state.volumes = [:] }

    /// Watches the shared screen of `identity`, or nothing.
    public func watch(_ identity: String?) {
        guard identity != state.watching else { return }
        if let old = state.watching { media?.setWatching(identity: old, false) }
        state.watching = identity
        if let identity { media?.setWatching(identity: identity, true) }
    }

    // MARK: Repairs

    private func startHealthWatch(attempt mine: Int) {
        healthTask?.cancel()
        guard let period = healthPeriod else { return }
        healthTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(period))
                guard let self, !Task.isCancelled, mine == self.attempt else { return }
                await self.healthTick()
            }
        }
    }

    /// One reading of the media statistics, and what the two detectors make of it. Does nothing unless the call really is
    /// connected: not while joining, reconnecting, in a phone call, without a network, or while the microphone or camera is
    /// being changed.
    func healthTick() async {
        guard let media, state.isActive else { return }
        let mine = attempt
        let ms = Int(now().timeIntervalSince1970 * 1000)
        let eligible = state.phase == .connected && !state.interrupted && micOperations == 0 && !state.cameraBusy && isOnline()
        let health = eligible ? await media.health() : nil
        guard mine == attempt, state.isActive, self.media === media else { return }
        // Read again after the wait: the state may have moved while the statistics were being read.
        let steady = state.phase == .connected && !state.interrupted && micOperations == 0 && !state.cameraBusy
        let reading = steady ? health : nil
        let micOpen = state.micEnabled && !state.deafened
        let cameraOn = state.cameraEnabled
        // Open here and not known to the media yet (just published, no statistics): no sign, and not a microphone that was closed.
        let known = reading.map {
            (!micOpen || ($0.micPublished && state.me?.isMuted == false)) && (!cameraOn || $0.cameraPublished)
        } ?? false
        let verdict = stuck.check(
            StuckCallDetector.Reading(
                eligible: known, micOpen: micOpen, micSent: reading?.micSent ?? 0, cameraOn: cameraOn,
                cameraSent: reading?.cameraSent ?? 0, remoteTracks: reading?.remoteMics ?? 0,
                remoteReceived: reading?.remoteReceived ?? 0, serverMuted: serverSaysMuted(),
                sharing: state.isSharingOwnScreen),
            now: ms)
        switch verdict {
        case .none: break
        case .clear:
            // Our own packets flow again, or nothing of ours is left to send: the notice has nothing left to say.
            if state.notice == .stuck { state.notice = nil }
        case .repair:
            // On its own task: this one is ended by the rejoin, and a cancelled task would cancel the new join with it. The user may
            // leave or enter another room before it runs: that wins.
            Task { [weak self] in
                guard let self, mine == self.attempt else { return }
                await self.rejoin(byUser: false)
            }
            return
        case .giveUp:
            state.notice = .stuck
        }
        if stuck.wantsCameraList { readCameraList(attempt: mine, startedAt: ms) }
        guard let reading else { return }
        // Nobody looks at a picture while the app is in the background, and iOS may refuse to decode it there.
        guard !inBackground else {
            video = VideoWatchdog()
            return
        }
        var frozen: [String] = []
        for sample in reading.videos {
            if case .resubscribe = video.check(sample, now: ms) { frozen.append(sample.key) }
        }
        video.retain(Set(reading.videos.map(\.key)))
        guard !frozen.isEmpty else { return }
        await withTaskGroup(of: Void.self) { group in
            for key in frozen { group.addTask { await media.resubscribeVideo(key: key) } }
        }
    }

    /// Asks for the room list itself (`readRooms`) to see whether the server shows the user's camera: no event brings it when
    /// the answer was lost. One read at a time; the detector says when, and how the answer counts.
    private func readCameraList(attempt mine: Int, startedAt: Int) {
        guard let readRooms, !cameraListInFlight else { return }
        cameraListInFlight = true
        stuck.cameraListAsked(at: startedAt)
        Task { [weak self] in
            let rooms = try? await readRooms()
            guard let self else { return }
            self.cameraListInFlight = false
            guard mine == self.attempt, self.state.isActive else { return }
            guard let roomId = self.state.roomId, let who = self.state.me?.identity,
                let person = rooms?.first(where: { $0.id == roomId })?.participants.first(where: { $0.identity == who })
            else {
                self.stuck.cameraListFailed()
                return
            }
            self.stuck.cameraListRead(off: !person.camera, startedAt: startedAt)
        }
    }

    // MARK: Telling the others about the sound

    /// Nothing more is sent: the person left, the call ended, or another one starts.
    private func dropDeafenAnnouncement() {
        deafenWish = nil
        deafenWorker?.cancel()
        deafenWorker = nil
        deafenUnsure = false
    }

    /// Tells the server that the sound is off or on again. Never waits: the button has already acted. A wish made while one
    /// is being sent replaces it, and is sent when that request is answered.
    private func announce(_ deafened: Bool) {
        guard announceDeafened != nil, state.roomId != nil else { return }
        deafenWish = deafened
        guard deafenWorker == nil else { return }
        let mine = attempt
        deafenWorker = Task { [weak self] in await self?.sendDeafenWishes(attempt: mine) }
    }

    private func sendDeafenWishes(attempt mine: Int) async {
        var refused = 0
        while mine == attempt, let wish = deafenWish, let roomId = state.roomId, let send = announceDeafened {
            do {
                try await send(roomId, wish)
                guard mine == attempt else { return }
                refused = 0
                deafenUnsure = false
                // A newer wish made meanwhile is still there: the loop sends it.
                if deafenWish == wish { deafenWish = nil }
            } catch {
                guard mine == attempt else { return }
                let newer = deafenWish != wish
                if (error as? ChatAPIError)?.status == 404 {
                    // Not in that room yet for the server, or an older server: tried again a few times, then ignored.
                    refused = newer ? 0 : refused + 1
                    if refused >= Self.announceTries {
                        deafenWish = nil
                    } else if !newer {
                        await pause(1)
                    }
                } else {
                    // The server may keep an older state: the next reconnection says it again. A newer wish still goes.
                    deafenUnsure = true
                    refused = 0
                    if !newer { deafenWish = nil }
                }
            }
        }
        if mine == attempt { deafenWorker = nil }
    }

    // MARK: The camera

    /// The share-screen button. Not sharing: asks iOS for its broadcast sheet (the user starts the sharing there, and the
    /// button then shows it through the media's peers). Sharing: ends the broadcast. Nothing happens in a build that cannot.
    public func toggleScreenShare() async {
        guard state.isActive, state.screenShareAvailable, let media else { return }
        let start = !state.isSharingOwnScreen
        do {
            try await media.setScreenShare(enabled: start)
        } catch {
            if self.media === media, state.isActive { state.notice = .screenShareFailed }
        }
    }

    /// The camera button. Off to on: asks the permission (iOS answers at once once it was chosen), then starts the capture;
    /// on to off, or a tap while it starts: stops the capture. Independent of the microphone and of deafening.
    public func toggleCamera() async {
        if rejoining {
            rejoinCamera.toggle()
            state.cameraBusy = rejoinCamera
            return
        }
        guard state.isActive, let media else { return }
        if state.cameraEnabled || state.cameraBusy {
            // Closing is always allowed, in a network cut too.
            await closeCamera(media: media)
        } else if state.phase == .connected {
            await openCamera(media: media)
        }
    }

    private func isCurrent(_ mine: Int, _ request: Int) -> Bool {
        mine == attempt && request == cameraRequest && state.isActive
    }

    /// A start that comes back stale (the user turned it off, left, or was removed) closes what it opened, unless a newer
    /// start of the same call wants the camera on: that one is not to be closed by an older one.
    private func closeStale(_ media: any CallMedia, attempt mine: Int) async {
        guard mine != attempt || !cameraWanted else { return }
        try? await media.setCamera(enabled: false, facing: .front)
    }

    private func openCamera(media: any CallMedia) async {
        cameraRequest += 1
        let request = cameraRequest
        let mine = attempt
        cameraWanted = true
        if state.notice.map(Self.isCameraNotice) == true { state.notice = nil }
        state.cameraBusy = true
        let allowed = await askCamera()
        // Left, removed, turned off, or the app went to the background meanwhile: nothing is started.
        guard isCurrent(mine, request) else { return }
        guard allowed else {
            cameraWanted = false
            state.cameraBusy = false
            state.cameraDenied = true
            state.notice = .cameraDenied
            return
        }
        state.cameraDenied = false
        cameraOperations += 1
        defer { if mine == attempt { cameraOperations = max(0, cameraOperations - 1) } }
        do {
            try await media.setCamera(enabled: true, facing: state.cameraFacing)
        } catch {
            guard isCurrent(mine, request) else {
                // The failure came after the user turned it off: make sure nothing films.
                await closeStale(media, attempt: mine)
                return
            }
            cameraWanted = false
            state.cameraBusy = false
            state.cameraEnabled = false
            state.notice = Self.cameraNotice(for: error)
            return
        }
        guard isCurrent(mine, request) else {
            // It started after the user turned it off, left or was removed: closed again, never left filming.
            await closeStale(media, attempt: mine)
            return
        }
        state.cameraBusy = false
        state.cameraEnabled = true
        cameraChangedAt = now()
    }

    /// Stops the camera. The button keeps saying "on" (busy) until the media has answered: it never says off while the
    /// capture may still run.
    private func closeCamera(media: any CallMedia) async {
        // Invalidates a start in flight (it closes itself when it comes back).
        cameraRequest += 1
        let request = cameraRequest
        let mine = attempt
        let wasEnabled = state.cameraEnabled
        cameraWanted = false
        state.cameraBusy = true
        cameraOperations += 1
        defer { if mine == attempt { cameraOperations = max(0, cameraOperations - 1) } }
        do {
            try await media.setCamera(enabled: false, facing: state.cameraFacing)
        } catch {
            guard mine == attempt, request == cameraRequest else { return }
            // It could not be stopped: the button must not say off while it may film.
            state.cameraBusy = false
            if wasEnabled {
                cameraWanted = true
                state.cameraEnabled = true
                state.notice = .cameraFailed
            }
            return
        }
        guard mine == attempt, request == cameraRequest else { return }
        state.cameraBusy = false
        state.cameraEnabled = false
        cameraChangedAt = now()
    }

    /// Front or back. The camera goes on as it was when it cannot; when it was lost on the way it shows off.
    public func switchCamera() async {
        guard state.isActive, state.cameraEnabled, !state.cameraBusy, let media else { return }
        let mine = attempt
        let request = cameraRequest
        let target = state.cameraFacing.other
        state.cameraBusy = true
        do {
            try await media.switchCamera(to: target)
        } catch {
            guard mine == attempt, request == cameraRequest else { return }
            state.cameraBusy = false
            state.notice = .cameraFailed
            if (error as? CallMediaCameraError) == .closed {
                // The media could not take the old side back either and ended the camera.
                cameraWanted = false
                state.cameraEnabled = false
                cameraChangedAt = now()
            }
            return
        }
        guard mine == attempt, request == cameraRequest else { return }
        state.cameraBusy = false
        state.cameraFacing = target
    }

    /// Where the user is: the camera films only while the app is in front of them and unlocked.
    public func appPlace(inFront: Bool, locked: Bool) async {
        if inFront, !locked { await appCameToFront() } else { await appWentToBackground() }
    }

    /// The app went to the background: iOS stops the camera there, so it is stopped here too and the others see the avatar.
    /// The audio goes on. Only a camera that was on is remembered, for `appCameToFront`.
    public func appWentToBackground() async {
        inBackground = true
        guard state.isActive, !rejoining, let media else { return }
        guard state.cameraEnabled || state.cameraBusy else { return }
        cameraBeforeBackground = true
        await closeCamera(media: media)
    }

    /// The app is back: a camera that was on in this same call comes back, and nothing else is opened.
    public func appCameToFront() async {
        inBackground = false
        guard cameraBeforeBackground else { return }
        cameraBeforeBackground = false
        guard state.isActive, state.phase == .connected, let media, !state.cameraEnabled else { return }
        await openCamera(media: media)
    }

    private func closeCameraInTheBackground() {
        guard let media else { return }
        let facing = state.cameraFacing
        Task { try? await media.setCamera(enabled: false, facing: facing) }
    }

    private static func isCameraNotice(_ notice: CallNotice) -> Bool {
        switch notice {
        case .cameraDenied, .cameraNotFound, .cameraUnavailable, .cameraFailed: true
        case .micDenied, .micFailed, .interrupted, .screenShareFailed, .screenShareStopped, .stuck: false
        }
    }

    private static func cameraNotice(for error: any Error) -> CallNotice {
        guard let known = error as? CallMediaCameraError else { return .cameraFailed }
        return known == .notFound ? .cameraNotFound : .cameraUnavailable
    }

    // MARK: The phone

    /// Another app or a phone call took the audio: the microphone closes (the system does it anyway).
    public func interruptionBegan() async {
        guard state.isActive, !state.interrupted else { return }
        state.interrupted = true
        // It takes the place of a notice about a stuck call: judged anew afterwards, not left unsaid.
        stuck.startCountOver()
        state.notice = .interrupted
        micBeforeInterruption = state.micEnabled || micBeforeInterruption
        if state.micEnabled {
            state.micEnabled = false
            micChangedAt = now()
            try? await media?.setMicrophone(enabled: false)
        }
    }

    /// The audio is back (the app has put its audio session back): the microphone reopens if it was open.
    public func interruptionEnded() async {
        guard state.isActive, state.interrupted, media != nil || rejoining else { return }
        let mine = attempt
        state.interrupted = false
        if state.notice == .interrupted { state.notice = nil }
        guard micBeforeInterruption, !state.micDenied else { return }
        micBeforeInterruption = false
        if state.deafened {
            // Deafened: the microphone stays closed, and comes back with the sound.
            micBeforeDeafen = true
            return
        }
        await setMic(true, attempt: mine)
    }

    // MARK: Media events

    private func handle(_ event: CallMediaEvent, attempt mine: Int) {
        guard mine == attempt else { return }
        switch event {
        case .peers(let list):
            state.peers = RoomCallState.ordered(list)
            // A manager's mute closes the user's microphone from outside: the button follows what is true. Not just after
            // the user's own change: an older picture of the call may still be on its way.
            // The other way too: the media may publish the microphone again by itself (a full reconnection), and then it is open.
            if let me = state.me, state.phase == .connected, !state.deafened, !state.interrupted, !state.micDenied,
                micOperations == 0, state.micEnabled == me.isMuted, now().timeIntervalSince(micChangedAt) > 2
            {
                state.micEnabled = !me.isMuted
            }
            // The camera follows what is true, with care: not while it changes, not just after (an older picture of the call
            // may still be on its way), and not in the moments after a reconnection (the media publishes it again by itself).
            if let me = state.me, state.phase == .connected, cameraOperations == 0, !state.cameraBusy,
                now().timeIntervalSince(cameraChangedAt) > 2, now() >= cameraGraceUntil
            {
                if state.cameraEnabled, !me.hasCamera {
                    // The picture is gone (a manager, a lost connection). Closed on the media side too, so that a camera
                    // that comes back later is not left filming while the button says off.
                    state.cameraEnabled = false
                    cameraWanted = false
                    closeCameraInTheBackground()
                } else if !state.cameraEnabled, me.hasCamera {
                    // It films while the call says off: closed.
                    cameraWanted = false
                    closeCameraInTheBackground()
                }
            }
            // A screen that stopped is no longer watched.
            // Not while the call is joined again: the new connection learns who shares little by little.
            if !rejoining, let watching = state.watching, !state.peers.contains(where: { $0.identity == watching && $0.isSharingScreen }) {
                state.watching = nil
            }
        case .reconnecting:
            if state.phase == .connected { state.phase = .reconnecting }
        case .reconnected:
            if state.phase == .reconnecting { state.phase = .connected }
            // Its counters may start again, and the server's list is late.
            stuck.connected(at: Int(now().timeIntervalSince1970 * 1000))
            // A new connection is a new participant for the server: it hears of the sound again.
            if state.deafened || deafenUnsure { announce(state.deafened) }
            cameraGraceUntil = now().addingTimeInterval(Self.reconnectGrace)
        case .disconnected(let cause):
            let reason: CallEndReason
            switch cause {
            case .requested: return
            case .removed: reason = .removed
            case .roomDeleted: reason = .roomDeleted
            case .otherDevice: reason = .otherDevice
            case .lost: reason = .connectionLost
            }
            attempt += 1
            let mine = attempt
            dropDeafenAnnouncement()
            healthTask?.cancel()
            healthTask = nil
            let old = media
            media = nil
            eventsTask?.cancel()
            eventsTask = nil
            let identity = state.me?.identity
            let roomId = state.roomId
            cameraRequest += 1
            cameraBeforeBackground = false
            cameraWanted = false
            showEnded(reason)
            Task { await old?.disconnect() }
            if reason == .removed, let readRooms, let roomId, let identity {
                removalTask = Task { [weak self] in
                    // The old call is cut a moment before the server lists the person in the room they entered elsewhere:
                    // a removal nothing explains yet is asked about again, until a new call starts or the message goes.
                    var delays = Self.explainAgain[...]
                    while true {
                        if let rooms = try? await readRooms() {
                            guard let self, mine == self.attempt, self.state.endReason == .removed else { return }
                            let why = CallEndReason.afterRemoval(roomId: roomId, identity: identity, rooms: rooms)
                            if why != .removed {
                                self.state.phase = .ended(why)
                                return
                            }
                        }
                        guard let wait = delays.popFirst() else { return }
                        guard let self else { return }
                        await self.pause(wait)
                        guard !Task.isCancelled, mine == self.attempt, self.state.endReason == .removed else { return }
                    }
                }
            }
        }
    }
}
