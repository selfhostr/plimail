import Foundation
import Testing

@testable import PlimailKit

/// A media connection that does what it is told, to drive the call's state machine.
final class FakeCallMedia: CallMedia, @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: AsyncStream<CallMediaEvent>.Continuation?
    private var log: [String] = []
    var connectError: (any Error)?
    var microphoneError: (any Error)?
    /// Fails `setNoiseReduction` (the microphone calls that follow still work unless `microphoneError` is set too).
    var noiseReductionError: (any Error)?
    var cameraError: (any Error)?
    /// The phone can share its screen, and what asking for it does.
    var screenShareAllowed = true
    var screenShareError: (any Error)?
    var canShareScreen: Bool { screenShareAllowed }
    var switchError: (any Error)?
    /// Held until it returns, for a camera that starts late.
    var cameraGate: (@Sendable () async -> Void)?
    /// Held while the camera is being stopped, and while a flip or a change of the noise filter runs.
    var cameraOffGate: (@Sendable () async -> Void)?
    var switchGate: (@Sendable () async -> Void)?
    var noiseGate: (@Sendable () async -> Void)?
    /// Held while the microphone is being closed.
    var micOffGate: (@Sendable () async -> Void)?
    /// Held until it returns: an answer that comes late. `disconnectGate` is used once.
    var microphoneGate: (@Sendable () async -> Void)?
    var connectGate: (@Sendable () async -> Void)?
    var disconnectGate: (@Sendable () async -> Void)?

    var calls: [String] { lock.withLock { log } }
    private func note(_ line: String) { lock.withLock { log.append(line) } }

    func events() -> AsyncStream<CallMediaEvent> {
        AsyncStream { continuation in lock.withLock { self.continuation = continuation } }
    }

    func send(_ event: CallMediaEvent) { _ = lock.withLock { continuation }?.yield(event) }

    func connect(url: String, token: String) async throws {
        note("connect \(url) \(token)")
        if let gate = lock.withLock({ connectGate }) { await gate() }
        if let connectError { throw connectError }
    }

    func setMicrophone(enabled: Bool) async throws {
        note("mic \(enabled)")
        if enabled, let gate = lock.withLock({ microphoneGate }) { await gate() }
        if !enabled, let gate = lock.withLock({ micOffGate }) { await gate() }
        if let microphoneError { throw microphoneError }
    }

    func setNoiseReduction(enabled: Bool) async throws {
        note("noise \(enabled)")
        if let gate = lock.withLock({ noiseGate }) { await gate() }
        if let noiseReductionError { throw noiseReductionError }
    }

    func setCamera(enabled: Bool, facing: CameraFacing) async throws {
        note("camera \(enabled) \(facing)")
        if enabled, let gate = lock.withLock({ cameraGate }) { await gate() }
        if !enabled, let gate = lock.withLock({ cameraOffGate }) { await gate() }
        if enabled, let cameraError { throw cameraError }
    }

    func setScreenShare(enabled: Bool) async throws {
        note("screen \(enabled)")
        if let screenShareError { throw screenShareError }
    }

    func switchCamera(to facing: CameraFacing) async throws {
        note("switch \(facing)")
        if let gate = lock.withLock({ switchGate }) { await gate() }
        if let switchError { throw switchError }
    }

    /// What the statistics say now (nil: no sign), read by the repairs; and the pictures asked to be subscribed again.
    var healthNow: CallMediaHealth?
    private(set) var healthReads = 0
    func health() async -> CallMediaHealth? {
        lock.withLock {
            healthReads += 1
            return healthNow
        }
    }
    func resubscribeVideo(key: String) async { note("resubscribe \(key)") }

    func setVolume(_ volume: Double, identity: String) { note("volume \(identity) \(volume)") }
    func setDeafened(_ deafened: Bool) { note("deafened \(deafened)") }
    func setWatching(identity: String, _ watching: Bool) { note("watching \(identity) \(watching)") }
    func disconnect() async {
        note("disconnect")
        let gate = lock.withLock { () -> (@Sendable () async -> Void)? in
            defer { disconnectGate = nil }
            return disconnectGate
        }
        await gate?()
    }
}

@MainActor @Suite struct RoomCallTests {
    struct Setup {
        var controller: RoomCallController
        var media: FakeCallMedia
        var clock: Clock
    }

    final class Clock: @unchecked Sendable { var date = Date(timeIntervalSince1970: 1_000_000) }

    private func settle() async { for _ in 0..<30 { await Task.yield() } }

    private let granted = ChatRoomJoin(url: "wss://rtc.example.org", token: "tok", identity: "me")

    private func make(
        allowMicrophone: Bool = true, allowCamera: @escaping @MainActor () async -> Bool = { true }, join: (@Sendable (String) async throws -> ChatRoomJoin)? = nil,
        volumes: [String: Double] = [:], readRooms: (@Sendable () async throws -> [ChatRoom])? = nil
    ) -> Setup {
        let media = FakeCallMedia()
        let clock = Clock()
        let grant = granted
        let controller = RoomCallController(
            volumes: volumes, makeMedia: { media }, join: join ?? { _ in grant },
            askMicrophone: { allowMicrophone }, readRooms: readRooms,
            askCamera: allowCamera)
        controller.now = { clock.date }
        controller.pause = { _ in }
        return Setup(controller: controller, media: media, clock: clock)
    }

    private let me = CallPeer(identity: "me", name: "Moi", isLocal: true)
    private let camille = CallPeer(identity: "u2", name: "Camille")

    @Test func joiningConnectsAndOpensTheMicrophone() async {
        let s = make(volumes: ["u2": 0.4])
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        let state = s.controller.state
        #expect(state.phase == .connected && state.roomId == "r1" && state.roomName == "Cafe")
        #expect(state.micEnabled && !state.micDenied && state.notice == nil)
        #expect(s.media.calls == ["noise true", "connect wss://rtc.example.org tok", "volume u2 0.4", "mic true"])
        #expect(state.isActive)
    }

    @Test func aRefusedMicrophoneMeansListeningOnly() async {
        let s = make(allowMicrophone: false)
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        let state = s.controller.state
        #expect(state.phase == .connected && state.micDenied && !state.micEnabled && state.notice == .micDenied)
        #expect(!s.media.calls.contains("mic true"))
    }

    @Test func aMicrophoneThatWillNotStartIsSaidAndTheCallGoesOn() async {
        let s = make()
        s.media.microphoneError = URLError(.unknown)
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        #expect(s.controller.state.phase == .connected && !s.controller.state.micEnabled)
        #expect(s.controller.state.notice == .micFailed)
    }

    @Test(arguments: [
        (403, "chat_room_forbidden", CallEndReason.forbidden), (409, "chat_room_full", .full),
        (429, "rate_limited", .rateLimited), (502, "chat_rooms_unreachable", .unreachable),
        (404, "chat_not_found", .notFound),
    ])
    func aRefusedJoinEndsTheCallWithItsReason(status: Int, code: String, reason: CallEndReason) async {
        let s = make(join: { _ in throw ChatAPIError(status: status, code: code) })
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        #expect(s.controller.state.phase == .ended(reason) && !s.controller.state.isActive)
        #expect(s.media.calls.isEmpty, "no media connection was made")
        s.controller.dismissEnded()
        #expect(s.controller.state.phase == .idle)
    }

    @Test func aMediaServerThatDoesNotAnswerEndsTheCall() async {
        let s = make()
        s.media.connectError = URLError(.cannotConnectToHost)
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        #expect(s.controller.state.phase == .ended(.unreachable))
        #expect(s.media.calls.last == "disconnect")
    }

    @Test func peersAreOrderedWithTheUserFirst() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        let zoe = CallPeer(identity: "u9", name: "Zoé", isSpeaking: true)
        s.media.send(.peers([zoe, camille, me]))
        await settle()
        #expect(s.controller.state.peers.map(\.name) == ["Moi", "Camille", "Zoé"])
        #expect(s.controller.state.peers[2].isSpeaking)
    }

    @Test func reconnectionIsShownThenCleared() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.media.send(.reconnecting)
        await settle()
        #expect(s.controller.state.phase == .reconnecting && s.controller.state.isActive)
        s.media.send(.reconnected)
        await settle()
        #expect(s.controller.state.phase == .connected)
    }

    @Test(arguments: [
        (CallDisconnectCause.removed, CallEndReason.removed), (.roomDeleted, .roomDeleted),
        (.otherDevice, .otherDevice), (.lost, .connectionLost),
    ])
    func aDisconnectionSaysWhy(cause: CallDisconnectCause, reason: CallEndReason) async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.media.send(.peers([me, camille]))
        await settle()
        s.media.send(.disconnected(cause))
        await settle()
        #expect(s.controller.state.phase == .ended(reason))
        #expect(s.controller.state.peers.isEmpty)
        #expect(s.media.calls.last == "disconnect")
    }

    @Test func theScreenButtonAsksToStartThenToStopWhatTheMediaShows() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        #expect(s.controller.state.screenShareAvailable)
        await s.controller.toggleScreenShare()
        #expect(s.media.calls.last == "screen true")
        // Starting is iOS's sheet: the state follows what the media says of the user, not the tap.
        #expect(!s.controller.state.isSharingOwnScreen)
        var sharing = me
        sharing.isSharingScreen = true
        s.media.send(.peers([sharing, camille]))
        await settle()
        #expect(s.controller.state.isSharingOwnScreen)
        await s.controller.toggleScreenShare()
        #expect(s.media.calls.last == "screen false")
        s.media.send(.peers([me, camille]))
        await settle()
        #expect(!s.controller.state.isSharingOwnScreen)
    }

    @Test func withoutTheBroadcastExtensionThereIsNoScreenButton() async {
        let s = make()
        s.media.screenShareAllowed = false
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        #expect(!s.controller.state.screenShareAvailable)
        await s.controller.toggleScreenShare()
        #expect(!s.media.calls.contains { $0.hasPrefix("screen") })
    }

    @Test func aScreenShareThatCannotStartSaysSo() async {
        struct Boom: Error {}
        let s = make()
        s.media.screenShareError = Boom()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.toggleScreenShare()
        #expect(s.controller.state.notice == .screenShareFailed)
        #expect(s.controller.state.phase == .connected)
    }

    @Test func aRequestedDisconnectionIsNotAnError() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.media.send(.disconnected(.requested))
        await settle()
        #expect(s.controller.state.phase == .connected)
    }

    @Test func leavingGoesBackToIdleAndKeepsTheVolumes() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.controller.setVolume(0.25, of: "u2")
        await s.controller.leave()
        #expect(s.controller.state.phase == .idle && s.controller.state.peers.isEmpty)
        #expect(s.controller.state.volumes == ["u2": 0.25])
        #expect(s.media.calls.last == "disconnect")
    }

    @Test func theVolumesAreForgottenWithThePerson() async {
        let s = make(volumes: ["u2": 0.4])
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.controller.forgetVolumes()
        await s.controller.leave()
        #expect(s.controller.state.volumes.isEmpty)
    }

    @Test func endingForASignOutSaysSo() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.end(.signedOut)
        #expect(s.controller.state.phase == .ended(.signedOut))
        // Nothing to end once it is over.
        await s.controller.end(.removed)
        #expect(s.controller.state.phase == .ended(.signedOut))
    }

    @Test func theMicrophoneButtonToggles() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.toggleMicrophone()
        #expect(!s.controller.state.micEnabled)
        await s.controller.toggleMicrophone()
        #expect(s.controller.state.micEnabled)
        #expect(s.media.calls.suffix(2) == ["mic false", "mic true"])
    }

    @Test func theNoiseFilterIsOnByDefaultAndTheChoiceIsGivenToTheMediaBeforeTheMicrophone() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        #expect(s.controller.state.noiseReduction)
        let calls = s.media.calls
        #expect(calls.firstIndex(of: "noise true")! < calls.firstIndex(of: "mic true")!)
        let grant = granted
        let media = s.media
        let off = RoomCallController(
            noiseReduction: false, makeMedia: { media }, join: { _ in grant }, askMicrophone: { true })
        await off.start(roomId: "r1", roomName: "Cafe")
        #expect(!off.state.noiseReduction && s.media.calls.contains("noise false"))
    }

    @Test func theNoiseFilterSwitchWorksInTheCallAndKeepsTheMicrophone() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.setNoiseReduction(false)
        #expect(!s.controller.state.noiseReduction && s.controller.state.micEnabled)
        #expect(s.media.calls.last == "noise false")
        // A muted microphone stays muted: nothing opens it.
        await s.controller.toggleMicrophone()
        #expect(!s.controller.state.micEnabled)
        await s.controller.setNoiseReduction(true)
        #expect(s.controller.state.noiseReduction && !s.controller.state.micEnabled)
        #expect(s.media.calls.suffix(2) == ["mic false", "noise true"])
        // Setting the same value again does nothing.
        let count = s.media.calls.count
        await s.controller.setNoiseReduction(true)
        #expect(s.media.calls.count == count)
    }

    @Test func aFailedChangeKeepsTheOldChoiceAndPutsTheMicrophoneBackAsItWas() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.media.noiseReductionError = URLError(.unknown)
        await s.controller.setNoiseReduction(false)
        #expect(s.controller.state.noiseReduction && s.controller.state.micEnabled && s.controller.state.notice == nil)
        #expect(s.media.calls.suffix(2) == ["noise false", "mic true"])
        // Muted before the failure: it is asked to be closed, never opened.
        await s.controller.toggleMicrophone()
        await s.controller.setNoiseReduction(false)
        #expect(!s.controller.state.micEnabled && s.media.calls.suffix(2) == ["noise false", "mic false"])
    }

    @Test func aFailedChangeThatCannotReopenTheMicrophoneShowsItClosed() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.media.noiseReductionError = URLError(.unknown)
        s.media.microphoneError = URLError(.unknown)
        await s.controller.setNoiseReduction(false)
        #expect(!s.controller.state.micEnabled && s.controller.state.notice == .micFailed)
        #expect(s.controller.state.noiseReduction)
    }

    @Test func theNoiseFilterChoiceSurvivesTheCall() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.setNoiseReduction(false)
        await s.controller.leave()
        #expect(!s.controller.state.noiseReduction)
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        #expect(!s.controller.state.noiseReduction && s.media.calls.last(where: { $0.hasPrefix("noise") }) == "noise false")
        // Outside a call it only remembers.
        await s.controller.leave()
        await s.controller.setNoiseReduction(true)
        #expect(s.controller.state.noiseReduction)
    }

    // MARK: The camera

    @Test func theCameraIsOffAtEveryJoinAndNothingOpensIt() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        #expect(!s.controller.state.cameraEnabled && !s.controller.state.cameraBusy)
        #expect(!s.media.calls.contains { $0.hasPrefix("camera") })
        await s.controller.toggleCamera()
        #expect(s.controller.state.cameraEnabled && s.controller.state.cameraFacing == .front)
        await s.controller.leave()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        #expect(!s.controller.state.cameraEnabled && s.controller.state.cameraFacing == .front)
    }

    @Test func theCameraTogglesAndLeavesTheMicrophoneAndTheSoundAlone() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        let before = s.media.calls.count
        await s.controller.toggleCamera()
        await s.controller.toggleDeafened()
        #expect(s.controller.state.cameraEnabled && s.controller.state.deafened)
        await s.controller.toggleDeafened()
        await s.controller.toggleCamera()
        #expect(!s.controller.state.cameraEnabled)
        let calls = Array(s.media.calls.dropFirst(before)).filter { $0.hasPrefix("camera") }
        #expect(calls == ["camera true front", "camera false front"])
        #expect(s.controller.state.micEnabled)
    }

    @Test func aRefusedCameraSaysSoAndAsksAgainAtTheNextTap() async {
        var allowed = false
        let s = make(allowCamera: { allowed })
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.toggleCamera()
        #expect(!s.controller.state.cameraEnabled && s.controller.state.cameraDenied && s.controller.state.notice == .cameraDenied)
        #expect(!s.media.calls.contains { $0.hasPrefix("camera") })
        allowed = true
        await s.controller.toggleCamera()
        #expect(s.controller.state.cameraEnabled && !s.controller.state.cameraDenied && s.controller.state.notice == nil)
    }

    @Test func aCameraThatFailsIsSaidAndStaysOff() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.media.cameraError = CallMediaCameraError.notFound
        await s.controller.toggleCamera()
        #expect(!s.controller.state.cameraEnabled && s.controller.state.notice == .cameraNotFound)
        s.media.cameraError = CallMediaCameraError.notAllowed
        await s.controller.toggleCamera()
        #expect(s.controller.state.notice == .cameraUnavailable)
        s.media.cameraError = URLError(.unknown)
        await s.controller.toggleCamera()
        #expect(!s.controller.state.cameraEnabled && s.controller.state.notice == .cameraFailed)
        #expect(s.controller.state.micEnabled && s.controller.state.phase == .connected)
    }

    @Test func aPermissionAnsweredAfterLeavingNeverStartsTheCapture() async {
        let gate = Gate()
        let s = make(allowCamera: { await gate.wait(); return true })
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        let toggling = Task { await s.controller.toggleCamera() }
        await settle()
        #expect(s.controller.state.cameraBusy)
        await s.controller.leave()
        gate.open()
        await toggling.value
        #expect(!s.controller.state.cameraEnabled && !s.controller.state.cameraBusy)
        #expect(!s.media.calls.contains("camera true front"))
    }

    @Test func aTapWhileTheCameraStartsCancelsItAndALateStartIsClosed() async {
        let gate = Gate()
        let s = make()
        s.media.cameraGate = { await gate.wait() }
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        let starting = Task { await s.controller.toggleCamera() }
        await settle()
        #expect(s.controller.state.cameraBusy)
        await s.controller.toggleCamera()
        #expect(!s.controller.state.cameraEnabled && !s.controller.state.cameraBusy)
        gate.open()
        await starting.value
        #expect(!s.controller.state.cameraEnabled)
        // The capture that started late was closed again.
        #expect(s.media.calls.last == "camera false front")
    }

    @Test func aRemovalDuringTheStartLeavesNothingFilming() async {
        let gate = Gate()
        let s = make()
        s.media.cameraGate = { await gate.wait() }
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        let starting = Task { await s.controller.toggleCamera() }
        await settle()
        s.media.send(.disconnected(.removed))
        await settle()
        gate.open()
        await starting.value
        #expect(!s.controller.state.cameraEnabled && s.controller.state.endReason == .removed)
        #expect(s.media.calls.last == "camera false front")
    }

    @Test func theBackgroundStopsTheCameraAndTheForegroundBringsBackOnlyThatOne() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        // Camera off: the foreground opens nothing.
        await s.controller.appWentToBackground()
        await s.controller.appCameToFront()
        #expect(!s.controller.state.cameraEnabled && !s.media.calls.contains("camera true front"))
        // Camera on: it goes with the background, the microphone stays open, it comes back with the app.
        await s.controller.toggleCamera()
        await s.controller.appWentToBackground()
        #expect(!s.controller.state.cameraEnabled && s.controller.state.micEnabled)
        #expect(s.media.calls.last == "camera false front")
        await s.controller.appCameToFront()
        #expect(s.controller.state.cameraEnabled)
        // Turned off by the user, then a background trip: nothing comes back.
        await s.controller.toggleCamera()
        await s.controller.appWentToBackground()
        await s.controller.appCameToFront()
        #expect(!s.controller.state.cameraEnabled)
    }

    /// Back behind the PIN screen, nothing films: the camera comes back with the unlock.
    @Test func theCameraDoesNotComeBackBehindTheLock() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.toggleCamera()
        await s.controller.appWentToBackground()
        await s.controller.appPlace(inFront: true, locked: true)
        #expect(!s.controller.state.cameraEnabled && s.controller.state.micEnabled)
        #expect(s.media.calls.last == "camera false front")
        await s.controller.appPlace(inFront: true, locked: false)
        #expect(s.controller.state.cameraEnabled)
        // The lock comes over the app in use: the camera closes.
        await s.controller.appPlace(inFront: true, locked: true)
        #expect(!s.controller.state.cameraEnabled)
    }

    @Test func aCameraOnInAnotherCallDoesNotComeBack() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.toggleCamera()
        await s.controller.appWentToBackground()
        await s.controller.leave()
        await s.controller.start(roomId: "r2", roomName: "Autre")
        await s.controller.appCameToFront()
        #expect(!s.controller.state.cameraEnabled)
    }

    @Test func switchingMovesToTheOtherSideAndAFailureKeepsTheFirst() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        // Nothing to switch while the camera is off.
        await s.controller.switchCamera()
        #expect(!s.media.calls.contains { $0.hasPrefix("switch") })
        await s.controller.toggleCamera()
        await s.controller.switchCamera()
        #expect(s.controller.state.cameraFacing == .back && s.media.calls.last == "switch back")
        s.media.switchError = URLError(.unknown)
        await s.controller.switchCamera()
        #expect(s.controller.state.cameraFacing == .back && s.controller.state.cameraEnabled)
        #expect(s.controller.state.notice == .cameraFailed && !s.controller.state.cameraBusy)
        // The camera started again keeps the side that was chosen.
        s.media.switchError = nil
        await s.controller.toggleCamera()
        await s.controller.toggleCamera()
        #expect(s.media.calls.last == "camera true back")
    }

    @Test func theCameraButtonFollowsAPictureThatWentAway() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.toggleCamera()
        s.media.send(.peers([CallPeer(identity: "me", name: "Moi", isLocal: true, hasCamera: true)]))
        await settle()
        #expect(s.controller.state.cameraEnabled)
        s.clock.date.addTimeInterval(5)
        s.media.send(.peers([CallPeer(identity: "me", name: "Moi", isLocal: true)]))
        await settle()
        #expect(!s.controller.state.cameraEnabled)
        #expect(s.controller.state.peers.first?.hasCamera == false)
    }

    @Test func aCameraNotShownRightAfterAReconnectionIsNotTakenForLostAndIsClosedWhenItIs() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.toggleCamera()
        s.media.send(.reconnecting)
        s.media.send(.reconnected)
        await settle()
        // The media publishes the camera again a moment later: the button keeps saying on meanwhile.
        s.clock.date.addTimeInterval(5)
        s.media.send(.peers([CallPeer(identity: "me", name: "Moi", isLocal: true)]))
        await settle()
        #expect(s.controller.state.cameraEnabled)
        #expect(s.media.calls.last == "camera true front")
        // It never came back: off, and closed on the media side too.
        s.clock.date.addTimeInterval(10)
        s.media.send(.peers([CallPeer(identity: "me", name: "Moi", isLocal: true)]))
        await settle()
        #expect(!s.controller.state.cameraEnabled)
        #expect(s.media.calls.last == "camera false front")
    }

    @Test func aCameraThatFilmsWhileTheCallSaysOffIsClosed() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.clock.date.addTimeInterval(5)
        s.media.send(.peers([CallPeer(identity: "me", name: "Moi", isLocal: true, hasCamera: true)]))
        await settle()
        #expect(!s.controller.state.cameraEnabled && s.media.calls.last == "camera false front")
    }

    @Test func offDuringAFlipStaysOffAndTheFlipIsDropped() async {
        let gate = Gate()
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.toggleCamera()
        s.media.switchGate = { await gate.wait() }
        let flipping = Task { await s.controller.switchCamera() }
        await settle()
        #expect(s.controller.state.cameraBusy)
        await s.controller.toggleCamera()
        #expect(!s.controller.state.cameraEnabled && !s.controller.state.cameraBusy)
        gate.open()
        await flipping.value
        #expect(!s.controller.state.cameraEnabled && s.controller.state.cameraFacing == .front)
        #expect(s.media.calls.suffix(2) == ["switch back", "camera false front"])
    }

    @Test func aFlipThatLostTheCameraShowsItOff() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.toggleCamera()
        s.media.switchError = CallMediaCameraError.closed
        await s.controller.switchCamera()
        #expect(!s.controller.state.cameraEnabled && !s.controller.state.cameraBusy)
        #expect(s.controller.state.notice == .cameraFailed && s.controller.state.cameraFacing == .front)
    }

    @Test func theButtonStillSaysOnWhileTheCameraIsBeingStopped() async {
        let gate = Gate()
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.toggleCamera()
        s.media.cameraOffGate = { await gate.wait() }
        let stopping = Task { await s.controller.toggleCamera() }
        await settle()
        #expect(s.controller.state.cameraEnabled && s.controller.state.cameraBusy)
        gate.open()
        await stopping.value
        #expect(!s.controller.state.cameraEnabled && !s.controller.state.cameraBusy)
    }

    @Test func onOffOnQuicklyEndsOnAndTheFirstStartDoesNotCloseTheSecond() async {
        let gate = Gate()
        let s = make()
        s.media.cameraGate = { await gate.wait() }
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        let first = Task { await s.controller.toggleCamera() }
        await settle()
        await s.controller.toggleCamera()
        let second = Task { await s.controller.toggleCamera() }
        await settle()
        gate.open()
        await first.value
        await second.value
        #expect(s.controller.state.cameraEnabled && !s.controller.state.cameraBusy)
        #expect(s.media.calls.last == "camera true front")
    }

    @Test func aMuteDuringTheNoiseChangeKeepsTheMicrophoneClosed() async {
        let gate = Gate()
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.media.noiseGate = { await gate.wait() }
        let changing = Task { await s.controller.setNoiseReduction(false) }
        await settle()
        await s.controller.toggleMicrophone()
        #expect(!s.controller.state.micEnabled)
        gate.open()
        await changing.value
        #expect(!s.controller.state.micEnabled && !s.controller.state.noiseReduction)
        #expect(s.media.calls.filter { $0 == "mic true" }.count == 1)
    }

    @Test func aDeafeningDuringAFailedNoiseChangeNeverReopensTheMicrophone() async {
        let gate = Gate()
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.media.noiseGate = { await gate.wait() }
        s.media.noiseReductionError = URLError(.unknown)
        let changing = Task { await s.controller.setNoiseReduction(false) }
        await settle()
        await s.controller.toggleDeafened()
        gate.open()
        await changing.value
        #expect(!s.controller.state.micEnabled && s.controller.state.noiseReduction)
        #expect(s.media.calls.filter { $0 == "mic true" }.count == 1)
    }

    @Test func aFailedNoiseChangeNeverReopensAMicrophoneThatIsBeingClosed() async {
        let noise = Gate()
        let off = Gate()
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.media.noiseGate = { await noise.wait() }
        s.media.noiseReductionError = URLError(.unknown)
        let changing = Task { await s.controller.setNoiseReduction(false) }
        await settle()
        s.media.micOffGate = { await off.wait() }
        let muting = Task { await s.controller.toggleMicrophone() }
        await settle()
        // The mute is still waiting for the media when the noise change fails.
        noise.open()
        await settle()
        off.open()
        await changing.value
        await muting.value
        #expect(!s.controller.state.micEnabled)
        #expect(s.media.calls.filter { $0 == "mic true" }.count == 1)
    }

    @Test func theCameraCanBeTurnedOffDuringANetworkCut() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.toggleCamera()
        s.media.send(.reconnecting)
        await settle()
        #expect(s.controller.state.phase == .reconnecting)
        await s.controller.toggleCamera()
        #expect(!s.controller.state.cameraEnabled && s.media.calls.last == "camera false front")
        // Turning it on needs the connection.
        await s.controller.toggleCamera()
        #expect(!s.controller.state.cameraEnabled && s.media.calls.last == "camera false front")
    }

    @Test func afterARefusalTheButtonAsksAgain() async {
        var allowed = false
        let media = FakeCallMedia()
        let grant = granted
        let controller = RoomCallController(makeMedia: { media }, join: { _ in grant }, askMicrophone: { allowed })
        await controller.start(roomId: "r1", roomName: "Cafe")
        #expect(controller.state.micDenied)
        allowed = true
        await controller.toggleMicrophone()
        #expect(!controller.state.micDenied && controller.state.micEnabled)
    }

    @Test func aManagersMuteClosesTheButtonButNotRightAfterOwnChange() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        var muted = me
        muted.isMuted = true
        // Right after the user opened it, an older picture says muted: ignored.
        s.media.send(.peers([muted]))
        await settle()
        #expect(s.controller.state.micEnabled)
        // Later, the same picture is the truth.
        s.clock.date.addTimeInterval(5)
        s.media.send(.peers([muted, camille]))
        await settle()
        #expect(!s.controller.state.micEnabled)
    }

    @Test func deafeningSilencesEveryoneAndClosesTheMicrophoneThenBringsItBack() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.toggleDeafened()
        #expect(s.controller.state.deafened && !s.controller.state.micEnabled)
        await s.controller.toggleMicrophone()
        #expect(!s.controller.state.micEnabled, "the microphone stays closed while deafened")
        await s.controller.toggleDeafened()
        #expect(!s.controller.state.deafened && s.controller.state.micEnabled)
        #expect(s.media.calls.contains("deafened true") && s.media.calls.last == "mic true")
    }

    @Test func aMicrophoneClosedBeforeDeafeningStaysClosedAfter() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.toggleMicrophone()
        await s.controller.toggleDeafened()
        await s.controller.toggleDeafened()
        #expect(!s.controller.state.micEnabled)
    }

    @Test func volumeIsClampedAndSentToTheMedia() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.controller.setVolume(3, of: "u2")
        s.controller.setVolume(-1, of: "u3")
        #expect(s.controller.state.volume(of: "u2") == 1 && s.controller.state.volume(of: "u3") == 0)
        #expect(s.controller.state.volume(of: "nobody") == 1)
        #expect(s.media.calls.contains("volume u3 0.0"))
    }

    @Test func watchingAScreenAsksForItAndStopsWhenItEnds() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        var sharing = camille
        sharing.isSharingScreen = true
        s.media.send(.peers([me, sharing]))
        await settle()
        #expect(s.controller.state.sharers.map(\.identity) == ["u2"])
        s.controller.watch("u2")
        #expect(s.controller.state.watching == "u2" && s.media.calls.last == "watching u2 true")
        s.media.send(.peers([me, camille]))
        await settle()
        #expect(s.controller.state.watching == nil)
    }

    @Test func aPhoneCallClosesTheMicrophoneAndItComesBack() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.interruptionBegan()
        #expect(s.controller.state.interrupted && !s.controller.state.micEnabled && s.controller.state.notice == .interrupted)
        await s.controller.toggleMicrophone()
        #expect(!s.controller.state.micEnabled, "no toggling during the interruption")
        await s.controller.interruptionEnded()
        #expect(!s.controller.state.interrupted && s.controller.state.micEnabled && s.controller.state.notice == nil)
    }

    @Test func joiningAnotherRoomLeavesTheFirstAndAStaleJoinIsDropped() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        await s.controller.start(roomId: "r2", roomName: "Jeux")
        #expect(s.controller.state.roomId == "r2" && s.controller.state.phase == .connected)
        #expect(s.media.calls.filter { $0 == "disconnect" }.count == 1)
    }

    // MARK: The review's cases

    /// A gate that opens once `open()` is called.
    private final class Gate: @unchecked Sendable {
        private let lock = NSLock()
        private var opened = false
        private var waiting: [CheckedContinuation<Void, Never>] = []
        func wait() async {
            await withCheckedContinuation { continuation in
                let now = lock.withLock { () -> Bool in
                    if !opened { waiting.append(continuation) }
                    return opened
                }
                if now { continuation.resume() }
            }
        }
        func open() {
            let all = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
                opened = true
                defer { waiting = [] }
                return waiting
            }
            all.forEach { $0.resume() }
        }
    }

    @Test func aMicrophonePublishedAgainByTheMediaIsShownOpen() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.clock.date.addTimeInterval(3)
        s.media.send(.peers([CallPeer(identity: "me", name: "Moi", isLocal: true, isMuted: true)]))
        await settle()
        #expect(!s.controller.state.micEnabled, "a mute from outside closes the button")
        s.clock.date.addTimeInterval(3)
        s.media.send(.peers([CallPeer(identity: "me", name: "Moi", isLocal: true, isMuted: false)]))
        await settle()
        #expect(s.controller.state.micEnabled, "the microphone is live again: the button says so")
        // Right after the user's own change an older picture changes nothing.
        await s.controller.toggleMicrophone()
        s.media.send(.peers([CallPeer(identity: "me", name: "Moi", isLocal: true, isMuted: false)]))
        await settle()
        #expect(!s.controller.state.micEnabled)
    }

    @Test func deafeningWhileTheMicrophoneOpensLeavesItClosed() async {
        let s = make()
        let gate = Gate()
        s.media.microphoneGate = { await gate.wait() }
        let joining = Task { await s.controller.start(roomId: "r1", roomName: "Cafe") }
        await settle()
        await s.controller.toggleDeafened()
        gate.open()
        await joining.value
        #expect(s.controller.state.deafened && !s.controller.state.micEnabled)
        #expect(s.media.calls.last == "mic false", "the media was told to close it again")
        s.media.microphoneGate = nil
        await s.controller.toggleDeafened()
        #expect(!s.controller.state.deafened && s.controller.state.micEnabled, "it comes back with the sound")
    }

    @Test func aPhoneCallWhileTheMicrophoneOpensLeavesItClosed() async {
        let s = make()
        let gate = Gate()
        s.media.microphoneGate = { await gate.wait() }
        let joining = Task { await s.controller.start(roomId: "r1", roomName: "Cafe") }
        await settle()
        await s.controller.interruptionBegan()
        gate.open()
        await joining.value
        #expect(s.controller.state.interrupted && !s.controller.state.micEnabled)
        #expect(s.media.calls.last == "mic false")
        s.media.microphoneGate = nil
        await s.controller.interruptionEnded()
        #expect(s.controller.state.micEnabled)
    }

    @Test func leavingThatFinishesAfterANewJoinDoesNotEraseTheNewCall() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        let gate = Gate()
        s.media.disconnectGate = { await gate.wait() }
        let leaving = Task { await s.controller.leave() }
        await settle()
        await s.controller.start(roomId: "r2", roomName: "Jeux")
        gate.open()
        await leaving.value
        #expect(s.controller.state.roomId == "r2" && s.controller.state.phase == .connected)
    }

    @Test func endingThatFinishesAfterANewJoinDoesNotEraseTheNewCall() async {
        let s = make()
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        let gate = Gate()
        s.media.disconnectGate = { await gate.wait() }
        let ending = Task { await s.controller.end(.signedOut) }
        await settle()
        await s.controller.start(roomId: "r2", roomName: "Jeux")
        gate.open()
        await ending.value
        #expect(s.controller.state.roomId == "r2" && s.controller.state.phase == .connected)
    }

    private func room(_ id: String, canJoin: Bool = true, people: [String] = []) -> ChatRoom {
        ChatRoom(id: id, name: id, canJoin: canJoin, participants: people.map { ChatRoomParticipant(identity: $0, name: $0) })
    }

    @Test(arguments: [
        ([[("r1", true, [String]())]], CallEndReason.removed), ([], .roomDeleted), ([[("r1", false, [String]())]], .forbidden),
        ([[("r1", true, [String]()), ("r2", true, ["me"])]], .otherDevice),
    ] as [([[(String, Bool, [String])]], CallEndReason)])
    func aRemovalIsToldApartByTheRoomsTheServerLists(rooms: [[(String, Bool, [String])]], reason: CallEndReason) {
        let list = (rooms.first ?? []).map { room($0.0, canJoin: $0.1, people: $0.2) }
        #expect(CallEndReason.afterRemoval(roomId: "r1", identity: "me", rooms: list) == reason)
    }

    @Test func aRemovalIsFirstSaidThenRefinedFromTheRooms() async {
        let others = [room("r1"), room("r2", people: ["me"])]
        let s = make(readRooms: { others })
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.media.send(.peers([me]))
        await settle()
        s.media.send(.disconnected(.removed))
        await settle()
        await s.controller.settled()
        #expect(s.controller.state.phase == .ended(.otherDevice))
    }

    @Test func aRemovalStaysARemovalWhenTheRoomsCannotBeRead() async {
        let s = make(readRooms: { throw URLError(.notConnectedToInternet) })
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.media.send(.peers([me]))
        await settle()
        s.media.send(.disconnected(.removed))
        await settle()
        await s.controller.settled()
        #expect(s.controller.state.phase == .ended(.removed))
    }

    @Test func deafeningWhileConnectingNeverOpensTheMicrophone() async {
        let s = make()
        let gate = Gate()
        s.media.connectGate = { await gate.wait() }
        let joining = Task { await s.controller.start(roomId: "r1", roomName: "Cafe") }
        await settle()
        await s.controller.toggleDeafened()
        gate.open()
        await joining.value
        #expect(s.controller.state.deafened && !s.controller.state.micEnabled)
        #expect(!s.media.calls.contains("mic true"), "the microphone was not opened at all")
        await s.controller.toggleDeafened()
        #expect(s.controller.state.micEnabled && s.media.calls.last == "mic true")
    }

    @Test func aRemovalIsAskedAboutAgainWhileTheServerCatchesUp() async {
        final class Reads: @unchecked Sendable {
            let lock = NSLock()
            var count = 0
            func next() -> Int { lock.withLock { count += 1; return count } }
        }
        let reads = Reads()
        let s = make(readRooms: {
            // The first two readings do not list the person elsewhere yet; the third does.
            reads.next() < 3 ? [ChatRoom(id: "r1", name: "r1")] : [ChatRoom(id: "r1", name: "r1"), ChatRoom(id: "r2", name: "r2", participants: [ChatRoomParticipant(identity: "me", name: "Moi")])]
        })
        s.controller.pause = { _ in }
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.media.send(.peers([me]))
        await settle()
        s.media.send(.disconnected(.removed))
        await settle()
        await s.controller.settled()
        #expect(s.controller.state.phase == .ended(.otherDevice))
        #expect(reads.count == 3)
    }

    @Test func theAskingStopsWhenTheMessageIsDismissed() async {
        final class Reads: @unchecked Sendable {
            let lock = NSLock()
            var count = 0
            func next() { lock.withLock { count += 1 } }
        }
        let reads = Reads()
        let s = make(readRooms: { reads.next(); return [ChatRoom(id: "r1", name: "r1")] })
        s.controller.pause = { [controller = s.controller] _ in controller.dismissEnded() }
        await s.controller.start(roomId: "r1", roomName: "Cafe")
        s.media.send(.peers([me]))
        await settle()
        s.media.send(.disconnected(.removed))
        await settle()
        await s.controller.settled()
        #expect(s.controller.state.phase == .idle && reads.count == 1)
    }
}
