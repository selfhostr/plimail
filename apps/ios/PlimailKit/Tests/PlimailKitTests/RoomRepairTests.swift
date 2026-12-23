import Foundation
import Testing

@testable import PlimailKit

@Suite struct VideoWatchdogTests {
    private func sample(_ key: String = "u2|camera", watched: Bool = true, rendered: UInt64, packets: UInt64) -> CallVideoSample {
        CallVideoSample(key: key, watched: watched, rendered: rendered, packets: packets)
    }

    /// Reads once a second for `seconds`, packets growing by `rate` a second, and returns the seconds at which it acted.
    private func run(_ dog: inout VideoWatchdog, from start: Int = 0, seconds: Int, rate: UInt64, rendered: (Int) -> UInt64 = { _ in 0 }, watched: Bool = true) -> [Int] {
        var acted: [Int] = []
        for t in start...(start + seconds) {
            let action = dog.check(sample(watched: watched, rendered: rendered(t), packets: UInt64(t) * rate), now: t * 1000)
            if case .resubscribe = action { acted.append(t) }
        }
        return acted
    }

    @Test func aPictureThatArrivesAndIsNotShownIsSubscribedAgainAfterThreeSeconds() {
        var dog = VideoWatchdog()
        #expect(run(&dog, seconds: 4, rate: 20) == [3])
    }

    @Test func itTriesThreeTimesWithGrowingWaitsThenStops() {
        var dog = VideoWatchdog()
        // A try at 3 s, the next not before 6 s later (2 x 3 s), the third not before 9 s after that (3 x 3 s).
        let acted = run(&dog, seconds: 60, rate: 20)
        #expect(acted.count == VideoWatchdog.maxTries)
        #expect(acted == [3, 9, 18])
    }

    @Test func aQuietNetworkIsNeverActedOn() {
        var dog = VideoWatchdog()
        #expect(run(&dog, seconds: 120, rate: 5).isEmpty, "5 packets a second, 15 in 3 s: less than 30")
        var screen = VideoWatchdog()
        #expect(run(&screen, seconds: 120, rate: 0).isEmpty, "a still shared screen sends nothing")
    }

    @Test func aPictureThatShowsFramesIsLeftAloneAndTheTriesStartOver() {
        var dog = VideoWatchdog()
        #expect(run(&dog, seconds: 60, rate: 20, rendered: { UInt64($0) * 25 }).isEmpty)
        // Frozen, repaired, frozen again much later: it gets its full tries again.
        var again = VideoWatchdog()
        let first = run(&again, seconds: 4, rate: 20)
        #expect(first == [3])
        // A frame arrives at 5 s (rendered grows), then nothing again.
        _ = again.check(sample(rendered: 5, packets: 100), now: 5_000)
        var later: [Int] = []
        for t in 6...12 {
            if case .resubscribe = again.check(sample(rendered: 5, packets: 100 + UInt64(t - 5) * 20), now: t * 1000) { later.append(t) }
        }
        #expect(later == [8])
    }

    @Test func aPictureNobodyWatchesIsNeverActedOnAndTheWaitStartsOver() {
        var dog = VideoWatchdog()
        #expect(run(&dog, seconds: 60, rate: 20, watched: false).isEmpty)
        // Watched again: the wait counts from now.
        var acted: [Int] = []
        for t in 61...66 {
            if case .resubscribe = dog.check(sample(rendered: 0, packets: UInt64(t) * 20), now: t * 1000) { acted.append(t) }
        }
        #expect(acted == [64])
    }

    @Test func aNewTrackThatStartsCountingAgainKeepsTheTriesWhileItShowsNothing() {
        var dog = VideoWatchdog()
        var acted: [Int] = []
        for t in 0...13 {
            // After each repair the counters start again from zero (a new track).
            let n = UInt64(t % 3)
            let packets = acted.isEmpty ? UInt64(t) * 20 : UInt64(t - acted[acted.count - 1]) * 20
            if case .resubscribe = dog.check(sample(rendered: 0 * n, packets: packets), now: t * 1000) { acted.append(t) }
        }
        #expect(acted.count <= VideoWatchdog.maxTries)
    }

    @Test func picturesAreJudgedOneByOneAndForgottenWhenGone() {
        var dog = VideoWatchdog()
        var acted: [String] = []
        for t in 0...4 {
            for key in ["a|camera", "b|screen"] {
                let shown: UInt64 = key == "b|screen" ? UInt64(t) * 25 : 0
                if case .resubscribe = dog.check(sample(key, rendered: shown, packets: UInt64(t) * 20), now: t * 1000) { acted.append(key) }
            }
        }
        #expect(acted == ["a|camera"])
        dog.retain([])
        #expect(dog.check(sample("a|camera", rendered: 0, packets: 1_000), now: 100_000) == .none, "forgotten: counted from the first reading again")
    }
}

@Suite struct StuckCallDetectorTests {
    private func reading(
        eligible: Bool = true, micOpen: Bool = true, sent: UInt64, remote: Int = 0, received: UInt64 = 0, serverMuted: Bool = false
    ) -> StuckCallDetector.Reading {
        .init(eligible: eligible, micOpen: micOpen, micSent: sent, remoteTracks: remote, remoteReceived: received, serverMuted: serverMuted)
    }

    @Test func anOpenMicrophoneThatSendsIsHealthy() {
        var d = StuckCallDetector()
        for t in 0...120 { #expect(d.check(reading(sent: UInt64(t) * 3), now: t * 1000) == .none) }
    }

    @Test func anOpenMicrophoneThatSendsNothingIsRepairedAfterTenSeconds() {
        var d = StuckCallDetector()
        var verdicts: [Int] = []
        for t in 0...11 where d.check(reading(sent: 100), now: t * 1000) == .repair { verdicts.append(t) }
        #expect(verdicts == [10])
        #expect(d.attempt == 1)
    }

    @Test func theServerSayingMutedConfirmsAndShortensTheWait() {
        var d = StuckCallDetector()
        var at: Int?
        for t in 0...11 where d.check(reading(sent: 100, serverMuted: true), now: t * 1000) == .repair { at = at ?? t }
        #expect(at == 5)
    }

    @Test func aClosedMicrophoneProvesNothingAndWithNoOneElseNothingIsJudged() {
        var d = StuckCallDetector()
        for t in 0...120 { #expect(d.check(reading(micOpen: false, sent: 0), now: t * 1000) == .none) }
    }

    @Test func aClosedMicrophoneWithSilentRemoteMicrophonesIsRepairedAndWithTalkingOnesIsNot() {
        var silent = StuckCallDetector()
        var at: Int?
        for t in 0...12 where silent.check(reading(micOpen: false, sent: 0, remote: 2, received: 50), now: t * 1000) == .repair { at = at ?? t }
        #expect(at == 10)
        var talking = StuckCallDetector()
        for t in 0...120 { #expect(talking.check(reading(micOpen: false, sent: 0, remote: 2, received: UInt64(t) * 10), now: t * 1000) == .none) }
    }

    @Test func aSendingMicrophoneIsNotBlamedForSilentRemoteOnes() {
        var d = StuckCallDetector()
        for t in 0...120 { #expect(d.check(reading(sent: UInt64(t), remote: 3, received: 7), now: t * 1000) == .none) }
    }

    @Test func notEligibleMeansNotJudgedAndTheWindowStartsOver() {
        var d = StuckCallDetector()
        for t in 0...8 { _ = d.check(reading(sent: 100), now: t * 1000) }
        #expect(d.check(reading(eligible: false, sent: 100), now: 9_000) == .none)
        // Eligible again: ten seconds from here, not from before.
        var at: Int?
        for t in 10...25 where d.check(reading(sent: 100), now: t * 1000) == .repair { at = at ?? t }
        #expect(at == 20)
    }

    @Test func twoRepairsThenGiveUpOnceAndAHealthySignStartsOver() {
        var d = StuckCallDetector()
        var log: [StuckCallDetector.Verdict] = []
        for t in 0...80 {
            let v = d.check(reading(sent: 100), now: t * 1000)
            if v != .none { log.append(v) }
        }
        #expect(log == [.repair, .repair, .giveUp])
        // A packet goes out: all starts over.
        _ = d.check(reading(sent: 101), now: 90_000)
        var again: [StuckCallDetector.Verdict] = []
        for t in 91...140 {
            let v = d.check(reading(sent: 101), now: t * 1000)
            if v != .none { again.append(v) }
        }
        #expect(again == [.repair, .repair, .giveUp])
    }

    @Test func aRejoinByHandStartsTheCountOver() {
        var d = StuckCallDetector()
        for t in 0...60 { _ = d.check(reading(sent: 100), now: t * 1000) }
        d.reset()
        #expect(d.attempt == 0)
        var verdicts: [StuckCallDetector.Verdict] = []
        for t in 61...100 {
            let v = d.check(reading(sent: 100), now: t * 1000)
            if v != .none { verdicts.append(v) }
        }
        #expect(verdicts == [.repair, .repair, .giveUp])
    }
}

@MainActor @Suite struct RoomRepairTests {
    private func settle() async { for _ in 0..<60 { await Task.yield() } }

    final class Box: @unchecked Sendable {
        var online = true
        var serverMuted = false
        var joins = 0
        var date = Date(timeIntervalSince1970: 1_000_000)
        var presence: [Bool] = []
    }

    private let me = CallPeer(identity: "me", name: "Moi", isLocal: true)
    private let camille = CallPeer(identity: "u2", name: "Camille")

    /// A started call, the microphone open, the statistics read by hand (`tick`), one second apart.
    private func started(
        allowMicrophone: Bool = true, join: (@Sendable (String) async throws -> ChatRoomJoin)? = nil
    ) async -> (RoomCallController, FakeCallMedia, Box) {
        let media = FakeCallMedia()
        let box = Box()
        let grant = ChatRoomJoin(url: "wss://rtc.example.org", token: "tok", identity: "me")
        let controller = RoomCallController(
            makeMedia: { media },
            join: { id in
                box.joins += 1
                if let join { return try await join(id) }
                return grant
            },
            askMicrophone: { allowMicrophone },
            announceDeafened: { _, deafened in box.presence.append(deafened) },
            isOnline: { box.online }, serverSaysMuted: { box.serverMuted })
        controller.healthPeriod = nil
        controller.now = { box.date }
        controller.pause = { _ in }
        await controller.start(roomId: "r1", roomName: "Cafe")
        media.send(.peers([me, camille]))
        await settle()
        return (controller, media, box)
    }

    private func tick(_ controller: RoomCallController, _ box: Box, health: CallMediaHealth?, media: FakeCallMedia) async {
        media.healthNow = health
        box.date = box.date.addingTimeInterval(1)
        await controller.healthTick()
        await settle()
    }

    private func health(sent: UInt64, remote: Int = 0, received: UInt64 = 0, videos: [CallVideoSample] = []) -> CallMediaHealth {
        CallMediaHealth(micPublished: true, micSent: sent, remoteMics: remote, remoteReceived: received, videos: videos)
    }

    private func connects(_ media: FakeCallMedia) -> Int { media.calls.filter { $0.hasPrefix("connect") }.count }

    // MARK: A healthy call

    @Test func aCallThatCarriesMediaIsNeverTouched() async {
        let (controller, media, box) = await started()
        let before = media.calls
        for t in 0..<60 { await tick(controller, box, health: health(sent: UInt64(t) * 3, remote: 1, received: UInt64(t) * 9), media: media) }
        #expect(media.calls == before)
        #expect(box.joins == 1 && controller.state.phase == .connected && controller.state.notice == nil)
    }

    @Test func aMediaWithoutStatisticsNeverActs() async {
        let (controller, media, box) = await started()
        for _ in 0..<60 { await tick(controller, box, health: nil, media: media) }
        #expect(connects(media) == 1 && controller.state.notice == nil)
    }

    // MARK: A stuck call

    @Test func anOpenMicrophoneThatSendsNothingRejoinsAndKeepsEverything() async {
        let (controller, media, box) = await started()
        await controller.toggleDeafened()
        await controller.toggleDeafened()  // sound back on: the microphone is open again
        await settle()
        controller.setVolume(0.4, of: "u2")
        #expect(controller.state.micEnabled)
        for _ in 0..<12 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(connects(media) == 2 && box.joins == 2, "one more join, one more connection")
        #expect(media.calls.contains("disconnect"))
        #expect(controller.state.phase == .connected && controller.state.micEnabled)
        #expect(controller.state.volumes["u2"] == 0.4)
        #expect(media.calls.suffix(4).contains("volume u2 0.4") && media.calls.last == "mic true")
        #expect(controller.state.notice == nil)
    }

    @Test func itShowsReconnexionWhileItRejoins() async {
        let gate = DeafenGate()
        let join: @Sendable (String) async throws -> ChatRoomJoin = { _ in
            await gate.wait()
            return ChatRoomJoin(url: "wss://rtc.example.org", token: "tok", identity: "me")
        }
        let media = FakeCallMedia()
        let box = Box()
        let calls = Box()
        _ = calls
        let controller = RoomCallController(
            makeMedia: { media }, join: { _ in
                box.joins += 1
                if box.joins > 1 { return try await join("r1") }
                return ChatRoomJoin(url: "wss://rtc.example.org", token: "tok", identity: "me")
            }, askMicrophone: { true })
        controller.healthPeriod = nil
        controller.pause = { _ in }
        await controller.start(roomId: "r1", roomName: "Cafe")
        let rejoining = Task { await controller.rejoin() }
        await settle()
        #expect(controller.state.phase == .reconnecting && controller.state.isActive)
        #expect(!controller.state.micEnabled, "nothing is shown open while the new connection is not there")
        gate.open()
        await rejoining.value
        #expect(controller.state.phase == .connected && controller.state.micEnabled)
    }

    @Test func aClosedMicrophoneStaysClosedThroughARepair() async {
        let (controller, media, box) = await started()
        await controller.toggleMicrophone()
        #expect(!controller.state.micEnabled)
        let micOpensBefore = media.calls.filter { $0 == "mic true" }.count
        // Nothing arrives on the remote microphones either.
        for _ in 0..<13 { await tick(controller, box, health: health(sent: 0, remote: 2, received: 50), media: media) }
        #expect(connects(media) == 2)
        #expect(!controller.state.micEnabled)
        #expect(media.calls.filter { $0 == "mic true" }.count == micOpensBefore, "never opened by a repair")
    }

    @Test func aSoundThatIsOffCameraAndWatchedScreenComeBack() async {
        let (controller, media, box) = await started()
        await controller.toggleCamera()
        controller.watch("u2")
        await controller.toggleDeafened()
        #expect(controller.state.deafened && controller.state.cameraEnabled)
        await settle()
        let announced = box.presence.count
        await controller.rejoin()
        #expect(connects(media) == 2 && controller.state.phase == .connected)
        #expect(controller.state.deafened && !controller.state.micEnabled)
        #expect(media.calls.suffix(6).contains("deafened true") && media.calls.suffix(6).contains("watching u2 true"))
        #expect(controller.state.cameraEnabled && media.calls.last == "camera true front")
        await settle()
        #expect(box.presence.count == announced + 1 && box.presence.last == true, "the server hears of the new connection")
        // The microphone comes back with the sound, as before.
        await controller.toggleDeafened()
        #expect(controller.state.micEnabled)
    }

    @Test func aMicrophoneTheUserNeverOpenedBecauseItWasRefusedStaysRefused() async {
        let (controller, media, _) = await started(allowMicrophone: false)
        #expect(controller.state.micDenied)
        await controller.rejoin()
        #expect(controller.state.micDenied && !controller.state.micEnabled)
        #expect(!media.calls.contains("mic true"))
    }

    @Test func theServerSayingMutedShortensTheWait() async {
        let (controller, media, box) = await started()
        box.serverMuted = true
        for _ in 0..<7 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(connects(media) == 2)
    }

    @Test func twoRepairsThenANoticeWithRejoindreAndThenTheUserRejoins() async {
        let (controller, media, box) = await started()
        for _ in 0..<60 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(connects(media) == 3, "the call and two repairs, no more")
        #expect(controller.state.notice == .stuck)
        #expect(controller.state.phase == .connected)
        await controller.rejoin()
        #expect(connects(media) == 4 && controller.state.notice == nil && controller.state.phase == .connected)
    }

    @Test func aHealthySignAfterARepairStartsTheCountOver() async {
        let (controller, media, box) = await started()
        for _ in 0..<12 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(connects(media) == 2)
        for t in 0..<5 { await tick(controller, box, health: health(sent: 200 + UInt64(t) * 3), media: media) }
        for _ in 0..<12 { await tick(controller, box, health: health(sent: 300), media: media) }
        #expect(connects(media) == 3 && controller.state.notice == nil)
    }

    @Test func aRejoinThatCannotJoinEndsTheCallWithItsReason() async {
        let tries = Box()
        let (controller, media, _) = await started(join: { _ in
            tries.joins += 1
            if tries.joins > 1 { throw ChatAPIError(status: 404, code: "chat_not_found") }
            return ChatRoomJoin(url: "wss://rtc.example.org", token: "tok", identity: "me")
        })
        await controller.rejoin(byUser: false)
        #expect(controller.state.phase == .ended(.notFound))
        #expect(connects(media) == 1)
    }

    // MARK: Never judged

    @Test func notDuringAPhoneCallAReconnectionOrWithoutANetwork() async {
        let (controller, media, box) = await started()
        // A phone call.
        await controller.interruptionBegan()
        for _ in 0..<30 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(connects(media) == 1)
        await controller.interruptionEnded()
        // A reconnection.
        media.send(.reconnecting)
        await settle()
        for _ in 0..<30 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(connects(media) == 1 && controller.state.phase == .reconnecting)
        media.send(.reconnected)
        await settle()
        // No network.
        box.online = false
        for _ in 0..<30 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(connects(media) == 1)
        // Back online: counted from here, so nothing at once.
        box.online = true
        for _ in 0..<5 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(connects(media) == 1)
    }

    @Test func notWhileTheMicrophoneIsBeingChanged() async {
        let (controller, media, box) = await started()
        let gate = DeafenGate()
        media.microphoneGate = { await gate.wait() }
        await controller.toggleMicrophone()
        let on = Task { await controller.toggleMicrophone() }
        await settle()
        for _ in 0..<30 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(connects(media) == 1)
        gate.open()
        await on.value
    }

    @Test func afterTheCallEndsNothingIsRead() async {
        let (controller, media, box) = await started()
        await controller.leave()
        for _ in 0..<30 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(connects(media) == 1 && controller.state.phase == .idle)
    }

    // MARK: Frozen pictures

    private func video(_ watched: Bool = true, rendered: UInt64 = 0, packets: UInt64) -> CallVideoSample {
        CallVideoSample(key: "u2|camera", watched: watched, rendered: rendered, packets: packets)
    }

    @Test func aFrozenPictureIsSubscribedAgainAndTheAudioIsLeftAlone() async {
        let (controller, media, box) = await started()
        let before = media.calls
        for t in 0..<5 {
            await tick(controller, box, health: health(sent: UInt64(t) * 3, videos: [video(packets: UInt64(t) * 20)]), media: media)
        }
        let added = Array(media.calls.dropFirst(before.count))
        #expect(added == ["resubscribe u2|camera"], "nothing else: no join, no microphone, no volume")
        #expect(connects(media) == 1 && controller.state.phase == .connected)
    }

    @Test func itTriesAtMostThreeTimes() async {
        let (controller, media, box) = await started()
        for t in 0..<80 {
            await tick(controller, box, health: health(sent: UInt64(t) * 3, videos: [video(packets: UInt64(t) * 20)]), media: media)
        }
        #expect(media.calls.filter { $0.hasPrefix("resubscribe") }.count == VideoWatchdog.maxTries)
    }

    @Test func aQuietNetworkAStillScreenAPausedOrUnwatchedPictureAreLeftAlone() async {
        let (controller, media, box) = await started()
        for t in 0..<60 {
            let n = UInt64(t)
            let videos = [
                CallVideoSample(key: "u2|camera", watched: true, rendered: 0, packets: n * 3),
                CallVideoSample(key: "u2|screen", watched: true, rendered: 0, packets: 0),
                CallVideoSample(key: "u3|camera", watched: false, rendered: 0, packets: n * 40),
            ]
            await tick(controller, box, health: health(sent: n * 3, videos: videos), media: media)
        }
        #expect(media.calls.filter { $0.hasPrefix("resubscribe") }.isEmpty)
    }

    @Test func aPictureThatShowsFramesIsNotTouched() async {
        let (controller, media, box) = await started()
        for t in 0..<60 {
            await tick(controller, box, health: health(sent: UInt64(t) * 3, videos: [video(rendered: UInt64(t) * 20, packets: UInt64(t) * 20)]), media: media)
        }
        #expect(media.calls.filter { $0.hasPrefix("resubscribe") }.isEmpty)
    }
}
