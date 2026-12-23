import Foundation
import Testing

@testable import PlimailKit

/// Holds a request until the test lets it go.
final class DeafenGate: @unchecked Sendable {
    private let lock = NSLock()
    private var opened = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let pass = lock.withLock { () -> Bool in
                if opened { return true }
                waiters.append(continuation)
                return false
            }
            if pass { continuation.resume() }
        }
    }

    func open() {
        let list = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
            opened = true
            defer { waiters = [] }
            return waiters
        }
        for waiter in list { waiter.resume() }
    }
}

/// The server's side of `chat.roomPresence`, as the call sees it: what was sent, in which order, and what it answered.
final class DeafenServer: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String] = []
    private var count = 0
    /// What the n-th request (from 0) does: held by a gate, then answered with an error or nothing.
    var behaviour: @Sendable (Int) -> (gate: DeafenGate?, error: ChatAPIError?) = { _ in (nil, nil) }

    /// "begin" and "end" lines, in order.
    var log: [String] { lock.withLock { entries } }
    /// The requests sent, as "room value".
    var sent: [String] { log.filter { $0.hasPrefix("begin ") }.map { String($0.dropFirst(6)) } }

    func call(_ room: String, _ deafened: Bool) async throws {
        let n = lock.withLock { () -> Int in
            entries.append("begin \(room) \(deafened)")
            defer { count += 1 }
            return count
        }
        let plan = behaviour(n)
        if let gate = plan.gate { await gate.wait() }
        lock.withLock { entries.append("end \(room) \(deafened)") }
        if let error = plan.error { throw error }
    }
}

@MainActor @Suite struct RoomDeafenTests {
    private func settle() async { for _ in 0..<40 { await Task.yield() } }

    private let granted = ChatRoomJoin(url: "wss://rtc.example.org", token: "tok", identity: "me")
    private let notFound = ChatAPIError(status: 404, code: "chat_not_found")

    private func make(server: DeafenServer, pauses: PauseCounter = PauseCounter()) -> (RoomCallController, FakeCallMedia) {
        let media = FakeCallMedia()
        let grant = granted
        let controller = RoomCallController(
            makeMedia: { media }, join: { _ in grant }, askMicrophone: { true },
            announceDeafened: { room, deafened in try await server.call(room, deafened) })
        controller.pause = { _ in pauses.count += 1 }
        return (controller, media)
    }

    final class PauseCounter: @unchecked Sendable { var count = 0 }

    private func started(_ server: DeafenServer) async -> (RoomCallController, FakeCallMedia) {
        let (controller, media) = make(server: server)
        await controller.start(roomId: "r1", roomName: "Cafe")
        return (controller, media)
    }

    // MARK: Sending

    @Test func joiningSaysNothingAboutTheSound() async {
        let server = DeafenServer()
        let (_, _) = await started(server)
        await settle()
        #expect(server.sent.isEmpty)
    }

    @Test func turningTheSoundOffAndOnIsSentWithoutWaiting() async {
        let server = DeafenServer()
        let (controller, _) = await started(server)
        await controller.toggleDeafened()
        // The own state is there before the server has been told anything.
        #expect(controller.state.deafened)
        await settle()
        #expect(server.sent == ["r1 true"])
        await controller.toggleDeafened()
        #expect(!controller.state.deafened)
        await settle()
        #expect(server.sent == ["r1 true", "r1 false"])
    }

    @Test func theButtonDoesNotWaitForTheServer() async {
        let server = DeafenServer()
        let gate = DeafenGate()
        server.behaviour = { _ in (gate, nil) }
        let (controller, media) = await started(server)
        await controller.toggleDeafened()
        await settle()
        // The request is still held, and the call has already acted.
        #expect(server.log == ["begin r1 true"])
        #expect(controller.state.deafened && media.calls.contains("deafened true"))
        gate.open()
        await settle()
    }

    @Test func itIsSentAgainAfterAReconnection() async {
        let server = DeafenServer()
        let (controller, media) = await started(server)
        await controller.toggleDeafened()
        await settle()
        media.send(.reconnecting)
        await settle()
        #expect(server.sent == ["r1 true"])
        media.send(.reconnected)
        await settle()
        #expect(server.sent == ["r1 true", "r1 true"])
        #expect(controller.state.deafened)
    }

    @Test func aReconnectionOfSomeoneWhoHearsTellsNothing() async {
        let server = DeafenServer()
        let (controller, media) = await started(server)
        media.send(.reconnecting)
        media.send(.reconnected)
        await settle()
        #expect(server.sent.isEmpty && controller.state.phase == .connected)
    }

    @Test func aWishThatFailedIsToldAgainAtTheNextReconnection() async {
        let server = DeafenServer()
        server.behaviour = { n in (nil, n == 1 ? ChatAPIError(status: 502, code: nil) : nil) }
        let (controller, media) = await started(server)
        await controller.toggleDeafened()
        await settle()
        await controller.toggleDeafened()  // undeafen: this one fails (the network)
        await settle()
        #expect(server.sent == ["r1 true", "r1 false"])
        media.send(.reconnecting)
        media.send(.reconnected)
        await settle()
        // The server may still think the sound is off: it is told what is true now.
        #expect(server.sent == ["r1 true", "r1 false", "r1 false"])
        media.send(.reconnecting)
        media.send(.reconnected)
        await settle()
        #expect(server.sent.count == 3, "told once, then nothing to say")
    }

    // MARK: Refusals

    @Test func aRefusalIsIgnoredWithoutNoticeAndWithoutEndlessRetries() async {
        let server = DeafenServer()
        let pauses = PauseCounter()
        server.behaviour = { _ in (nil, ChatAPIError(status: 404, code: "chat_not_found")) }
        let (controller, media) = make(server: server, pauses: pauses)
        await controller.start(roomId: "r1", roomName: "Cafe")
        await controller.toggleDeafened()
        await settle()
        #expect(server.sent.count == RoomCallController.announceTries)
        #expect(pauses.count == RoomCallController.announceTries - 1)
        #expect(controller.state.notice == nil && controller.state.deafened && controller.state.phase == .connected)
        #expect(media.calls.contains("deafened true"))
        // Nothing keeps trying afterwards.
        await settle()
        #expect(server.sent.count == RoomCallController.announceTries)
    }

    @Test func aServerThatHearsOfTheConnectionLateIsTriedAgain() async {
        let server = DeafenServer()
        server.behaviour = { n in (nil, n < 2 ? ChatAPIError(status: 404, code: "chat_not_found") : nil) }
        let (controller, _) = await started(server)
        await controller.toggleDeafened()
        await settle()
        #expect(server.sent == ["r1 true", "r1 true", "r1 true"])
        #expect(controller.state.notice == nil)
    }

    @Test(arguments: [429, 500, 502])
    func anotherFailureIsNotTriedAgainAndNotShown(status: Int) async {
        let server = DeafenServer()
        server.behaviour = { _ in (nil, ChatAPIError(status: status, code: nil)) }
        let (controller, _) = await started(server)
        await controller.toggleDeafened()
        await settle()
        #expect(server.sent == ["r1 true"])
        #expect(controller.state.notice == nil && controller.state.deafened)
    }

    @Test func aNetworkErrorIsNotShownEither() async {
        let media = FakeCallMedia()
        let grant = granted
        let controller = RoomCallController(
            makeMedia: { media }, join: { _ in grant }, askMicrophone: { true },
            announceDeafened: { _, _ in throw URLError(.notConnectedToInternet) })
        controller.pause = { _ in }
        await controller.start(roomId: "r1", roomName: "Cafe")
        await controller.toggleDeafened()
        await settle()
        #expect(controller.state.notice == nil && controller.state.deafened)
    }

    // MARK: The last wish wins

    @Test func aLateAnswerDoesNotUndoANewerWish() async {
        let server = DeafenServer()
        let gate = DeafenGate()
        server.behaviour = { n in (n == 0 ? gate : nil, nil) }
        let (controller, _) = await started(server)
        await controller.toggleDeafened()  // on: held at the server
        await settle()
        await controller.toggleDeafened()  // off, while the first is not answered
        await settle()
        // One request at a time: the second waits for the first to end, so that they cannot cross.
        #expect(server.log == ["begin r1 true"])
        gate.open()
        await settle()
        #expect(server.log == ["begin r1 true", "end r1 true", "begin r1 false", "end r1 false"])
        #expect(!controller.state.deafened)
    }

    @Test func aWishThatCameBackToTheSentOneSendsNothingMore() async {
        let server = DeafenServer()
        let gate = DeafenGate()
        server.behaviour = { n in (n == 0 ? gate : nil, nil) }
        let (controller, _) = await started(server)
        await controller.toggleDeafened()
        await settle()
        await controller.toggleDeafened()
        await controller.toggleDeafened()  // on again
        gate.open()
        await settle()
        #expect(server.sent == ["r1 true"])
        #expect(controller.state.deafened)
    }

    @Test func aFailedFirstAnswerStillLetsTheNewerWishThrough() async {
        let server = DeafenServer()
        let gate = DeafenGate()
        server.behaviour = { n in (n == 0 ? gate : nil, n == 0 ? ChatAPIError(status: 500, code: nil) : nil) }
        let (controller, _) = await started(server)
        await controller.toggleDeafened()
        await settle()
        await controller.toggleDeafened()
        gate.open()
        await settle()
        #expect(server.sent == ["r1 true", "r1 false"])
    }

    // MARK: Leaving

    @Test func leavingSendsNothingMore() async {
        let server = DeafenServer()
        let gate = DeafenGate()
        server.behaviour = { n in (n == 0 ? gate : nil, n == 0 ? ChatAPIError(status: 404, code: nil) : nil) }
        let (controller, _) = await started(server)
        await controller.toggleDeafened()
        await settle()
        await controller.toggleDeafened()  // a newer wish is waiting behind the held request
        await controller.leave()
        gate.open()  // the held one answers 404 after the departure: no retry, no newer wish
        await settle()
        #expect(server.sent == ["r1 true"])
        #expect(controller.state.phase == .idle && !controller.state.deafened)
        await controller.toggleDeafened()
        await settle()
        #expect(server.sent == ["r1 true"], "not in a call: nothing to say")
    }

    @Test func aCallThatEndedSendsNothingMore() async {
        let server = DeafenServer()
        let (controller, media) = await started(server)
        await controller.toggleDeafened()
        await settle()
        media.send(.disconnected(.lost))
        await settle()
        #expect(controller.state.phase == .ended(.connectionLost))
        #expect(server.sent == ["r1 true"])
    }

    @Test func aNewCallStartsWithTheSoundOn() async {
        let server = DeafenServer()
        let (controller, _) = await started(server)
        await controller.toggleDeafened()
        await settle()
        await controller.start(roomId: "r2", roomName: "Bureau")
        await settle()
        #expect(!controller.state.deafened)
        #expect(server.sent == ["r1 true"], "the server forgets with the connection: nothing to take back")
    }

    // MARK: The phone and the microphone

    @Test func aPhoneCallSendsNothing() async {
        let server = DeafenServer()
        let (controller, _) = await started(server)
        await controller.interruptionBegan()
        await controller.interruptionEnded()
        await settle()
        #expect(server.sent.isEmpty)
        await controller.toggleDeafened()
        await settle()
        await controller.interruptionBegan()
        await controller.interruptionEnded()
        await settle()
        #expect(server.sent == ["r1 true"], "an interruption is not a choice: the state is not touched")
        #expect(controller.state.deafened)
    }

    @Test func theMicrophoneKeepsItsOwnRulesWhateverTheServerSays() async {
        let server = DeafenServer()
        server.behaviour = { _ in (nil, ChatAPIError(status: 404, code: nil)) }
        let (controller, media) = await started(server)
        await controller.toggleDeafened()
        await settle()
        #expect(!controller.state.micEnabled)
        #expect(media.calls.suffix(2) == ["deafened true", "mic false"])
        await controller.toggleDeafened()
        await settle()
        #expect(controller.state.micEnabled)
        #expect(media.calls.suffix(2) == ["deafened false", "mic true"])
    }

    // MARK: Reading

    @Test func aParticipantWithoutTheFieldIsNotDeafened() throws {
        func participant(_ json: String) throws -> ChatRoomParticipant {
            try ChatCoding.decoder().decode(ChatRoomParticipant.self, from: Data(json.utf8))
        }
        #expect(try participant(#"{"identity":"a","name":"A"}"#).deafened == false)
        #expect(try participant(#"{"identity":"a","name":"A","muted":true,"deafened":true}"#).deafened)
        #expect(try participant(#"{"identity":"a","name":"A","deafened":false}"#).deafened == false)
        #expect(try participant(#"{"identity":"a","name":"A","deafened":"yes"}"#).deafened == false)
        #expect(try participant(#"{"identity":"a","name":"A","deafened":null}"#).deafened == false)
    }

    @Test func aRoomListCarriesWhoIsDeafened() throws {
        let json = #"{"id":"r1","name":"Cafe","participants":[{"identity":"a","name":"A","muted":true,"deafened":true},{"identity":"b","name":"B"}]}"#
        let room = try ChatCoding.decoder().decode(ChatRoom.self, from: Data(json.utf8))
        #expect(room.participants.map(\.deafened) == [true, false])
        #expect(room.participants.map(\.voiceMark) == [.deafened, .none])
    }

    // MARK: What the views show

    @Test func theMarkIsHeadphonesInsteadOfTheMicrophoneAndNeverBoth() {
        #expect(VoiceMark(muted: false, deafened: false) == .none)
        #expect(VoiceMark(muted: true, deafened: false) == .muted)
        #expect(VoiceMark(muted: true, deafened: true) == .deafened)
        #expect(VoiceMark(muted: false, deafened: true) == .deafened)
        #expect(VoiceMark.none.spoken == nil)
        #expect(VoiceMark.muted.spoken == "Micro coupé")
        #expect(VoiceMark.deafened.spoken == "Son coupé")
        #expect(ChatRoomParticipant(identity: "a", name: "A", muted: true, deafened: true).voiceMark == .deafened)
        #expect(ChatRoomParticipant(identity: "a", name: "A", muted: true).voiceMark == .muted)
    }

    @Test func theUsersOwnStateShowsAtOnceTheOthersFromTheRoom() async {
        let server = DeafenServer()
                let (controller, media) = await started(server)
        media.send(.peers([CallPeer(identity: "me", name: "Moi", isLocal: true), CallPeer(identity: "u2", name: "Camille"), CallPeer(identity: "u3", name: "Zoé")]))
        await settle()
        let room = ChatRoom(id: "r1", name: "Cafe", participants: [
            ChatRoomParticipant(identity: "me", name: "Moi"),
            ChatRoomParticipant(identity: "u2", name: "Camille", muted: true, deafened: true),
            ChatRoomParticipant(identity: "u3", name: "Zoé", muted: true),
        ])
        var shown = controller.state.shownPeers(room: room)
        #expect(shown.map(\.voiceMark) == [.none, .deafened, .none], "Zoé is muted on the server, not on the media list")
        await controller.toggleDeafened()
        shown = controller.state.shownPeers(room: room)
        #expect(shown[0].isDeafened && shown[0].isMuted && shown[0].voiceMark == .deafened, "own state, before the server knows")
        #expect(shown[1].isDeafened && !shown[2].isDeafened)
        // The room list says the user is not deafened (an older picture): the call's own state wins for the user.
        #expect(controller.state.shownPeers(room: room)[0].voiceMark == .deafened)
        // No list, or another room's list: nobody else is shown deafened.
        #expect(controller.state.shownPeers(room: nil).map(\.isDeafened) == [true, false, false])
        let other = ChatRoom(id: "r2", name: "Autre", participants: room.participants)
        #expect(controller.state.shownPeers(room: other).map(\.isDeafened) == [true, false, false])
    }

    @Test func aDeafenedPersonOnCameraHasHeadphonesOnTheirTile() {
        let peers = [
            CallPeer(identity: "a", name: "A", isLocal: true, hasCamera: true, isDeafened: true),
            CallPeer(identity: "b", name: "B", isMuted: true, hasCamera: true),
            CallPeer(identity: "c", name: "C", hasCamera: true),
        ]
        let layout = CallCameraLayout.make(peers: peers, screenShown: false)
        #expect(layout.tiles.map(\.voiceMark) == [.deafened, .muted, .none])
        #expect(layout.tile("a")?.isDeafened == true)
        #expect(CallCameraLayout.make(peers: peers, screenShown: true).tiles.map(\.voiceMark) == [.deafened, .muted, .none])
    }
}
