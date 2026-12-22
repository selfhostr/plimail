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

    var calls: [String] { lock.withLock { log } }
    private func note(_ line: String) { lock.withLock { log.append(line) } }

    func events() -> AsyncStream<CallMediaEvent> {
        AsyncStream { continuation in lock.withLock { self.continuation = continuation } }
    }

    func send(_ event: CallMediaEvent) { _ = lock.withLock { continuation }?.yield(event) }

    func connect(url: String, token: String) async throws {
        note("connect \(url) \(token)")
        if let connectError { throw connectError }
    }

    func setMicrophone(enabled: Bool) async throws {
        note("mic \(enabled)")
        if let microphoneError { throw microphoneError }
    }

    func setVolume(_ volume: Double, identity: String) { note("volume \(identity) \(volume)") }
    func setDeafened(_ deafened: Bool) { note("deafened \(deafened)") }
    func setWatching(identity: String, _ watching: Bool) { note("watching \(identity) \(watching)") }
    func disconnect() async { note("disconnect") }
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
        allowMicrophone: Bool = true, join: (@Sendable (String) async throws -> ChatRoomJoin)? = nil,
        volumes: [String: Double] = [:]
    ) -> Setup {
        let media = FakeCallMedia()
        let clock = Clock()
        let grant = granted
        let controller = RoomCallController(
            volumes: volumes, makeMedia: { media }, join: join ?? { _ in grant },
            askMicrophone: { allowMicrophone })
        controller.now = { clock.date }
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
        #expect(s.media.calls == ["connect wss://rtc.example.org tok", "volume u2 0.4", "mic true"])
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
}
