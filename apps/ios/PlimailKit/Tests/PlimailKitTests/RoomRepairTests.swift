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

    @Test func aPictureBeingSubscribedAgainKeepsItsTries() {
        // After each repair there is no track for a second and no statistics for another: a sample that is not watched.
        var dog = VideoWatchdog()
        var acted: [Int] = []
        for t in 0...120 {
            let since = acted.last.map { t - $0 } ?? 100
            let s = since <= 2 ? sample(watched: false, rendered: 0, packets: 0) : sample(rendered: 0, packets: UInt64(t) * 20)
            if case .resubscribe = dog.check(s, now: t * 1000) { acted.append(t) }
            dog.retain(["u2|camera"])
        }
        #expect(acted.count == VideoWatchdog.maxTries, "\(acted)")
    }

    @Test func aReadingAfterTheAppWasSuspendedProvesNothing() {
        var dog = VideoWatchdog()
        _ = dog.check(sample(rendered: 50, packets: 100), now: 0)
        #expect(dog.check(sample(rendered: 50, packets: 900), now: 60_000) == .none)
        #expect(dog.check(sample(rendered: 75, packets: 920), now: 61_000) == .none)
    }
}

@Suite struct StuckCallDetectorTests {
    private typealias R = StuckCallDetector.Reading
    private typealias V = StuckCallDetector.Verdict

    private func reading(
        eligible: Bool = true, micOpen: Bool = false, sent: UInt64 = 0, cameraOn: Bool = false, cameraSent: UInt64 = 0,
        remote: Int = 0, received: UInt64 = 0, serverMuted: Bool = false
    ) -> R {
        R(eligible: eligible, micOpen: micOpen, micSent: sent, cameraOn: cameraOn, cameraSent: cameraSent, remoteTracks: remote,
            remoteReceived: received, serverMuted: serverMuted)
    }

    /// Reads once a second from `from` to `to` (a new connection made at `from`); the seconds and verdicts that are a repair or a give-up.
    private func run(_ d: inout StuckCallDetector, from: Int = 0, to: Int, connect: Bool = true, _ make: (Int) -> R) -> [(Int, V)] {
        if connect { d.connected(at: from * 1000) }
        var out: [(Int, V)] = []
        for t in from...to {
            let v = d.check(make(t), now: t * 1000)
            if v == .repair || v == .giveUp { out.append((t, v)) }
        }
        return out
    }

    private func seconds(_ list: [(Int, V)]) -> [Int] { list.map { $0.0 } }

    /// Like `run`, with the call reading the server's list when the detector asks: `listOff(t)` is what it finds. Returns the
    /// repairs and the seconds at which the list was read.
    private func runCamera(
        _ d: inout StuckCallDetector, from: Int = 0, to: Int, listOff: (Int) -> Bool, _ make: (Int) -> R
    ) -> (repairs: [(Int, V)], reads: [Int]) {
        d.connected(at: from * 1000)
        var out: [(Int, V)] = []
        var reads: [Int] = []
        for t in from...to {
            let v = d.check(make(t), now: t * 1000)
            if v == .repair || v == .giveUp { out.append((t, v)) }
            if d.wantsCameraList {
                reads.append(t)
                d.cameraListRead(off: listOff(t), startedAt: t * 1000)
            }
        }
        return (out, reads)
    }

    @Test func anOpenMicrophoneThatSendsIsHealthy() {
        var d = StuckCallDetector()
        #expect(run(&d, to: 300) { t in reading(micOpen: true, sent: UInt64(t) * 3) }.isEmpty)
    }

    @Test func anOpenMicrophoneThatSendsNothingIsRepairedAfterTenSeconds() {
        var d = StuckCallDetector()
        let list = run(&d, to: 12) { _ in reading(micOpen: true, sent: 100) }
        #expect(seconds(list) == [10] && d.attempt == 1)
    }

    @Test func theServerSayingMutedShortensTheWaitOnceTheConnectionHasSettled() {
        var d = StuckCallDetector()
        // Sending until 20 s, then nothing, the server's list saying muted: 5 s later.
        let list = run(&d, to: 40) { t in reading(micOpen: true, sent: UInt64(min(t, 20)), serverMuted: true) }
        #expect(seconds(list).first == 25)
    }

    @Test func theShortcutDoesNotApplyInTheFirstFifteenSecondsOfAConnection() {
        var d = StuckCallDetector()
        // The server's list is late after a join: a stale « muted » must not rejoin after 5 s, only the plain 10 s.
        let list = run(&d, to: 14) { _ in reading(micOpen: true, sent: 100, serverMuted: true) }
        #expect(seconds(list) == [10])
    }

    // MARK: The scenes of the emulator report

    @Test func frozenBrowser() {
        // Nothing of ours is open; another person's browser froze after we heard them: never a repair, never a notice.
        var d = StuckCallDetector()
        #expect(run(&d, to: 600) { t in reading(remote: 1, received: UInt64(min(t, 30)) * 40) }.isEmpty)
    }

    @Test func publishedButSilent() {
        // Someone's microphone is published and sends nothing, while another person was heard earlier.
        var d = StuckCallDetector()
        #expect(run(&d, to: 600) { t in reading(remote: 2, received: UInt64(min(t, 5)) * 50) }.isEmpty)
        // Our own microphone open and sending: the silence of others is theirs.
        var talking = StuckCallDetector()
        #expect(run(&talking, to: 600) { t in reading(micOpen: true, sent: UInt64(t), remote: 3, received: 7) }.isEmpty)
    }

    @Test func nobodySendingFromTheStart() {
        // Nothing of ours open, someone else's microphone open, nothing ever received: one single silent rejoin.
        var d = StuckCallDetector()
        let first = run(&d, to: 30) { _ in reading(remote: 1, received: 0) }
        #expect(seconds(first) == [10] && first.map { $0.1 } == [.repair])
        // The new connection is the same: no second rejoin, no notice, for minutes.
        #expect(run(&d, from: 31, to: 600) { _ in reading(remote: 1, received: 0) }.isEmpty)
    }

    @Test func cameraOnly() {
        // Microphone closed, camera on, and the answer was lost: the server shows no camera. The list is asked for at 10 s and
        // again 3 s later, then the repair.
        var d = StuckCallDetector()
        let found = runCamera(&d, to: 20, listOff: { _ in true }) { _ in reading(cameraOn: true, cameraSent: 50) }
        #expect(found.reads == [10, 13])
        #expect(seconds(found.repairs) == [14])
        // The same silence with the server showing the camera (a video nobody watches, dynacast): nothing, and the list is
        // not polled more than once a pair per 30 s.
        var quiet = StuckCallDetector()
        let healthy = runCamera(&quiet, to: 600, listOff: { _ in false }) { _ in reading(cameraOn: true, cameraSent: 50) }
        #expect(healthy.repairs.isEmpty)
        #expect(healthy.reads.count <= 20 && healthy.reads.first == 10, "\(healthy.reads.count) reads")
        for (a, b) in zip(healthy.reads, healthy.reads.dropFirst()) { #expect(b - a >= 30) }
        // A camera that sends is healthy, and is never asked about.
        var sending = StuckCallDetector()
        let live = runCamera(&sending, to: 600, listOff: { _ in true }) { t in reading(cameraOn: true, cameraSent: UInt64(t) * 5) }
        #expect(live.repairs.isEmpty && live.reads.isEmpty)
    }

    @Test func cameraOnAndUnwatchedAloneInTheRoom() {
        var d = StuckCallDetector()
        let alone = runCamera(&d, to: 600, listOff: { _ in false }) { _ in reading(cameraOn: true, cameraSent: 0, remote: 0) }
        #expect(alone.repairs.isEmpty)
        // One read saying off, then the list shows the camera again: not two in a row.
        var once = StuckCallDetector()
        #expect(runCamera(&once, to: 600, listOff: { t in t == 10 }) { _ in reading(cameraOn: true, cameraSent: 0) }.repairs.isEmpty)
    }

    @Test func theCameraListIsReadAfterTheCameraWasTurnedOnAndTwoReadsAreThreeSecondsApart() {
        var d = StuckCallDetector()
        d.connected(at: 0)
        // The camera is turned on at 20 s: a read that began at 5 s says nothing about it.
        for t in 0...19 { _ = d.check(reading(micOpen: true, sent: UInt64(t)), now: t * 1000) }
        d.cameraListRead(off: true, startedAt: 19_000)
        for t in 20...29 { _ = d.check(reading(micOpen: true, sent: UInt64(t), cameraOn: true, cameraSent: 0), now: t * 1000) }
        d.cameraListRead(off: true, startedAt: 10_000)
        d.cameraListRead(off: true, startedAt: 10_030)
        #expect(d.check(reading(micOpen: true, sent: 30, cameraOn: true, cameraSent: 0), now: 30_000) == .clear)
        // Two reads 30 ms apart count as one: no repair for a camera alone either.
        var c = StuckCallDetector()
        c.connected(at: 0)
        var repairs = 0
        for t in 0...40 {
            if c.check(reading(cameraOn: true, cameraSent: 0), now: t * 1000) == .repair { repairs += 1 }
            if t == 12 {
                c.cameraListRead(off: true, startedAt: 12_000)
                c.cameraListRead(off: true, startedAt: 12_030)
            }
        }
        #expect(repairs == 0)
    }

    @Test func allClosedForMinutes() {
        var d = StuckCallDetector()
        #expect(run(&d, to: 900) { _ in reading(remote: 0, received: 0) }.isEmpty)
        var others = StuckCallDetector()
        #expect(run(&others, to: 900) { t in reading(remote: 2, received: UInt64(t) * 20) }.isEmpty)
    }

    @Test func oneGoodRepairFollowedByQuiet() {
        var d = StuckCallDetector()
        // Stuck, repaired at 10 s.
        #expect(seconds(run(&d, to: 12) { _ in reading(micOpen: true, sent: 100, serverMuted: true) }) == [10])
        // The new connection: the server's list is still late (muted), the microphone sends nothing yet for 6 s, then it does.
        let after = run(&d, from: 13, to: 400) { t in
            reading(micOpen: true, sent: t < 19 ? 0 : UInt64(t) * 3, serverMuted: t < 40)
        }
        #expect(after.isEmpty, "no second rejoin after a good one, and no notice")
    }

    // MARK: Repairs and the notice

    @Test func twoRepairsThenGiveUpOnceAndGrowingPacketsStartOver() {
        var d = StuckCallDetector()
        var log: [V] = []
        d.connected(at: 0)
        for t in 0...80 {
            let v = d.check(reading(micOpen: true, sent: 100), now: t * 1000)
            if v == .repair { d.connected(at: t * 1000) }
            if v == .repair || v == .giveUp { log.append(v) }
        }
        #expect(log == [.repair, .repair, .giveUp])
        // A packet goes out: all starts over.
        #expect(d.check(reading(micOpen: true, sent: 101), now: 90_000) == .clear)
        var again: [V] = []
        for t in 91...140 {
            let v = d.check(reading(micOpen: true, sent: 101), now: t * 1000)
            if v == .repair { d.connected(at: t * 1000) }
            if v == .repair || v == .giveUp { again.append(v) }
        }
        #expect(again == [.repair, .repair, .giveUp])
    }

    @Test func receivingAloneNeverClearsTheNoticeOurPacketsAndClosingDo() {
        var d = StuckCallDetector()
        d.connected(at: 0)
        var t = 0
        var verdicts: [V] = []
        for _ in 0..<50 {
            t += 1
            let v = d.check(reading(micOpen: true, sent: 100, remote: 1, received: UInt64(t) * 30), now: t * 1000)
            if v == .repair { d.connected(at: t * 1000) }
            verdicts.append(v)
        }
        #expect(verdicts.contains(.giveUp))
        // The others are heard all along: nothing ever says clear, so the notice stays.
        #expect(!verdicts.contains(.clear))
        t += 1
        #expect(d.check(reading(micOpen: true, sent: 100, remote: 1, received: 5_000), now: t * 1000) == .none)
        // Our packets grow again: clear.
        t += 1
        #expect(d.check(reading(micOpen: true, sent: 103, remote: 1, received: 5_100), now: t * 1000) == .clear)
        // Stuck again, then the user closes the microphone: clear.
        var e = StuckCallDetector()
        e.connected(at: 0)
        for k in 0...40 where e.check(reading(micOpen: true, sent: 7), now: k * 1000) == .repair { e.connected(at: k * 1000) }
        #expect(e.check(reading(micOpen: false, sent: 7, remote: 1, received: 50), now: 41_000) == .clear)
    }

    @Test func closingWhatWeFailedToSendStartsTheCountOverSoOpeningAgainIsJudged() {
        var d = StuckCallDetector()
        d.connected(at: 0)
        var t = 0
        var gaveUp = false
        while t < 60 {
            t += 1
            let v = d.check(reading(micOpen: true, sent: 100), now: t * 1000)
            if v == .repair { d.connected(at: t * 1000) }
            if v == .giveUp { gaveUp = true }
        }
        #expect(gaveUp)
        // The user closes the microphone: the notice goes, and the count with it.
        t += 1
        #expect(d.check(reading(micOpen: false, sent: 100), now: t * 1000) == .clear)
        #expect(d.attempt == 0)
        // Opening it again, still stuck: judged anew, repaired again.
        var verdicts: [V] = []
        for _ in 0..<15 {
            t += 1
            let v = d.check(reading(micOpen: true, sent: 100), now: t * 1000)
            if v == .repair || v == .giveUp { verdicts.append(v) }
        }
        #expect(verdicts == [.repair])
    }

    @Test func notEligibleMeansNotJudgedAndTheWindowStartsOver() {
        var d = StuckCallDetector()
        d.connected(at: 0)
        for t in 0...8 { _ = d.check(reading(micOpen: true, sent: 100), now: t * 1000) }
        #expect(d.check(reading(eligible: false, micOpen: true, sent: 100), now: 9_000) == .none)
        var at: Int?
        for t in 10...25 where d.check(reading(micOpen: true, sent: 100), now: t * 1000) == .repair { at = at ?? t }
        #expect(at == 20, "ten seconds from the first reading after the pause")
    }

    @Test func aSuspendedAppIsNotAStuckCall() {
        var d = StuckCallDetector()
        d.connected(at: 0)
        for t in 0...5 { _ = d.check(reading(micOpen: true, sent: UInt64(t) * 3), now: t * 1000) }
        // The app slept for a minute: the first counter read is the old one, then the packets go on.
        #expect(d.check(reading(micOpen: true, sent: 15), now: 65_000) != .repair)
        #expect(d.check(reading(micOpen: true, sent: 18), now: 66_000) == .clear)
        // Nothing of ours open: the same.
        var closed = StuckCallDetector()
        closed.connected(at: 0)
        for t in 0...5 { _ = closed.check(reading(remote: 1), now: t * 1000) }
        #expect(closed.check(reading(remote: 1), now: 65_000) != .repair)
        // The clock set back does not stop the watch.
        var back = StuckCallDetector()
        back.connected(at: 1_000_000)
        _ = back.check(reading(micOpen: true, sent: 1), now: 1_001_000)
        var repairs = 0
        for t in 0...12 where back.check(reading(micOpen: true, sent: 1), now: t * 1000) == .repair { repairs += 1 }
        #expect(repairs == 1)
    }

    @Test func aCameraThatSendsHidesNoStuckMicrophoneAndDoesNotTakeItsNoticeAway() {
        var d = StuckCallDetector()
        d.connected(at: 0)
        var log: [V] = []
        for t in 0...60 {
            let v = d.check(reading(micOpen: true, sent: 100, cameraOn: true, cameraSent: UInt64(t) * 30), now: t * 1000)
            if v == .repair { d.connected(at: t * 1000) }
            if v == .repair || v == .giveUp { log.append(v) }
            if log.last == .giveUp { #expect(v != .clear) }
        }
        #expect(log == [.repair, .repair, .giveUp])
        #expect(d.check(reading(micOpen: true, sent: 101, cameraOn: true, cameraSent: 9_000), now: 61_000) == .clear)
    }

    @Test func aStuckCameraBesideAMicrophoneThatSendsIsRepairedTwiceThenTold() {
        var d = StuckCallDetector()
        d.connected(at: 0)
        var log: [V] = []
        var reads = 0
        for t in 0...600 {
            let v = d.check(reading(micOpen: true, sent: UInt64(t) * 3, cameraOn: true, cameraSent: 0), now: t * 1000)
            if v == .repair { d.connected(at: t * 1000) }
            if v == .repair || v == .giveUp { log.append(v) }
            if d.wantsCameraList {
                reads += 1
                d.cameraListAsked(at: t * 1000)
                d.cameraListRead(off: true, startedAt: t * 1000)
            }
        }
        #expect(log == [.repair, .repair, .giveUp], "the microphone's packets do not start the camera's count over")
        #expect(reads == 6, "and the list is left alone once the user was told")
    }

    @Test func aListThatCannotBeReadIsNotAskedForEverySecond() {
        var d = StuckCallDetector()
        d.connected(at: 0)
        var reads: [Int] = []
        for t in 0...100 {
            _ = d.check(reading(cameraOn: true), now: t * 1000)
            if d.wantsCameraList {
                reads.append(t)
                d.cameraListAsked(at: t * 1000)
                d.cameraListFailed()
            }
        }
        #expect(reads == [10, 40, 70, 100])
    }

    @Test func aPhoneThatSharesItsScreenIsNotRejoinedForTheSilenceOfOthers() {
        var d = StuckCallDetector()
        let found = run(&d, to: 60) { _ in
            R(eligible: true, micOpen: false, micSent: 0, remoteTracks: 1, remoteReceived: 0, serverMuted: false, sharing: true)
        }
        #expect(found.isEmpty)
    }

    @Test func aRejoinByHandStartsTheCountOver() {
        var d = StuckCallDetector()
        d.connected(at: 0)
        for t in 0...60 where d.check(reading(micOpen: true, sent: 100), now: t * 1000) == .repair { d.connected(at: t * 1000) }
        d.reset()
        #expect(d.attempt == 0)
        var verdicts: [V] = []
        for t in 61...120 {
            let v = d.check(reading(micOpen: true, sent: 100), now: t * 1000)
            if v == .repair { d.connected(at: t * 1000) }
            if v == .repair || v == .giveUp { verdicts.append(v) }
        }
        #expect(verdicts == [.repair, .repair, .giveUp])
    }
}

@MainActor @Suite struct RoomRepairTests {
    private func settle() async { for _ in 0..<60 { await Task.yield() } }

    final class Box: @unchecked Sendable {
        var online = true
        var serverMuted = false
        var serverCamera = true
        var listReads = 0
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
            readRooms: {
                box.listReads += 1
                return [ChatRoom(id: "r1", name: "Cafe", participants: [ChatRoomParticipant(identity: "me", name: "Moi", camera: box.serverCamera)])]
            },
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

    private func health(
        sent: UInt64, remote: Int = 0, received: UInt64 = 0, videos: [CallVideoSample] = [], camera: UInt64? = nil
    ) -> CallMediaHealth {
        CallMediaHealth(
            micPublished: true, micSent: sent, remoteMics: remote, remoteReceived: received, videos: videos,
            cameraPublished: camera != nil, cameraSent: camera ?? 0)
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
        #expect(controller.state.micEnabled, "the button shows what the user wants, as in any reconnection")
        gate.open()
        await rejoining.value
        #expect(controller.state.phase == .connected && controller.state.micEnabled)
    }

    @Test func aClosedMicrophoneStaysClosedThroughTheOneSilentRepair() async {
        let (controller, media, box) = await started()
        await controller.toggleMicrophone()
        #expect(!controller.state.micEnabled)
        let micOpensBefore = media.calls.filter { $0 == "mic true" }.count
        // Someone else is in the room and nothing has ever arrived on this connection.
        for _ in 0..<13 { await tick(controller, box, health: health(sent: 0, remote: 2, received: 0), media: media) }
        #expect(connects(media) == 2)
        #expect(!controller.state.micEnabled)
        #expect(media.calls.filter { $0 == "mic true" }.count == micOpensBefore, "never opened by a repair")
        // Still nothing, for minutes: one single silent rejoin, and no notice.
        for _ in 0..<120 { await tick(controller, box, health: health(sent: 0, remote: 2, received: 0), media: media) }
        #expect(connects(media) == 2 && controller.state.notice == nil)
    }

    @Test func othersSilenceAfterSomethingWasReceivedNeverRejoinsAHealthyCall() async {
        let (controller, media, box) = await started()
        await controller.toggleMicrophone()
        for t in 0..<5 { await tick(controller, box, health: health(sent: 0, remote: 2, received: UInt64(t + 1) * 40), media: media) }
        for _ in 0..<200 { await tick(controller, box, health: health(sent: 0, remote: 2, received: 200), media: media) }
        #expect(connects(media) == 1 && controller.state.notice == nil)
    }

    @Test func aCameraThatSendsNothingIsRepairedOnlyWhenTheServerShowsNone() async {
        let (controller, media, box) = await started()
        await controller.toggleMicrophone()
        await controller.toggleCamera()
        #expect(controller.state.cameraEnabled)
        // Alone and unwatched, the server still lists the camera: nothing sends, nothing is wrong.
        for _ in 0..<120 { await tick(controller, box, health: health(sent: 0, camera: 40), media: media) }
        #expect(connects(media) == 1)
        #expect(box.listReads <= 5, "the list is not polled by a healthy call: \(box.listReads) reads")
        // The server's list shows none, read twice a few seconds apart: the answer was lost.
        box.serverCamera = false
        for _ in 0..<20 { await tick(controller, box, health: health(sent: 0, camera: 40), media: media) }
        #expect(connects(media) == 2)
        #expect(controller.state.cameraEnabled, "the camera comes back with the new connection")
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

    @Test func theServerSayingMutedShortensTheWaitOnceSettled() async {
        let (controller, media, box) = await started()
        box.serverMuted = true
        for t in 0..<20 { await tick(controller, box, health: health(sent: UInt64(t) * 3), media: media) }
        #expect(connects(media) == 1)
        for _ in 0..<7 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(connects(media) == 2)
    }

    @Test func aStaleMutedListRightAfterARejoinDoesNotRejoinAgainAtOnce() async {
        let (controller, media, box) = await started()
        for _ in 0..<12 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(connects(media) == 2)
        box.serverMuted = true
        // The new microphone has not sent yet for a few seconds, and the list still says muted.
        for _ in 0..<7 { await tick(controller, box, health: health(sent: 0), media: media) }
        for t in 0..<30 { await tick(controller, box, health: health(sent: 10 + UInt64(t) * 3), media: media) }
        #expect(connects(media) == 2 && controller.state.notice == nil)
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

    @Test func theNoticeStaysWhileOnlyReceivingAndLeavesWhenOurPacketsGrow() async {
        let (controller, media, box) = await started()
        for t in 0..<60 { await tick(controller, box, health: health(sent: 100, remote: 1, received: UInt64(t) * 20), media: media) }
        #expect(controller.state.notice == .stuck)
        // Others are heard all along: the notice stays.
        for t in 60..<90 { await tick(controller, box, health: health(sent: 100, remote: 1, received: UInt64(t) * 20), media: media) }
        #expect(controller.state.notice == .stuck)
        await tick(controller, box, health: health(sent: 103, remote: 1, received: 2_000), media: media)
        #expect(controller.state.notice == nil)
    }

    @Test func openingTheMicrophoneAgainAfterTheNoticeIsJudgedAnew() async {
        let (controller, media, box) = await started()
        for _ in 0..<60 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(controller.state.notice == .stuck && connects(media) == 3)
        await controller.toggleMicrophone()
        await tick(controller, box, health: health(sent: 100), media: media)
        #expect(controller.state.notice == nil)
        await controller.toggleMicrophone()
        #expect(controller.state.micEnabled)
        for _ in 0..<14 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(connects(media) == 4, "repaired again, not mute for good")
    }

    @Test func theNoticeLeavesWhenTheUserClosesTheMicrophoneAndOnLeaving() async {
        let (controller, media, box) = await started()
        for _ in 0..<60 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(controller.state.notice == .stuck)
        await controller.toggleMicrophone()
        await tick(controller, box, health: health(sent: 100), media: media)
        #expect(controller.state.notice == nil)
        let (other, otherMedia, otherBox) = await started()
        for _ in 0..<60 { await tick(other, otherBox, health: health(sent: 100), media: otherMedia) }
        #expect(other.state.notice == .stuck)
        await other.leave()
        #expect(other.state.notice == nil && other.state.phase == .idle)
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

    // MARK: Races

    /// A call whose second join (the rejoin) waits for `gate`.
    private func heldRejoin(
        _ gate: DeafenGate, before: (RoomCallController) async -> Void = { _ in }
    ) async -> (RoomCallController, FakeCallMedia, Box, Task<Void, Never>) {
        let joins = Box()
        let (controller, media, box) = await started(join: { _ in
            joins.joins += 1
            if joins.joins == 2 { await gate.wait() }
            return ChatRoomJoin(url: "wss://rtc.example.org", token: "tok", identity: "me")
        })
        await before(controller)
        let task = Task { await controller.rejoin(byUser: false) }
        await settle()
        #expect(controller.state.phase == .reconnecting)
        return (controller, media, box, task)
    }

    private func after(_ media: FakeCallMedia, _ mark: Int) -> [String] { Array(media.calls.dropFirst(mark)) }

    @Test func leavingWinsOverARepairDecidedMeanwhile() async {
        let (controller, media, box) = await started()
        let gate = DeafenGate()
        media.disconnectGate = { await gate.wait() }
        let leaving = Task { await controller.leave() }
        await settle()
        // The old connection is still closing, and the state still says connected.
        await controller.rejoin(byUser: false)
        await controller.rejoin()
        gate.open()
        await leaving.value
        #expect(controller.state.phase == .idle && box.joins == 1)
    }

    @Test func enteringAnotherRoomWinsOverARepairDecidedMeanwhile() async {
        let (controller, media, box) = await started()
        let gate = DeafenGate()
        media.disconnectGate = { await gate.wait() }
        let entering = Task { await controller.start(roomId: "r2", roomName: "Atelier") }
        await settle()
        await controller.rejoin(byUser: false)
        gate.open()
        await entering.value
        #expect(controller.state.roomId == "r2" && controller.state.phase == .connected && box.joins == 2)
    }

    @Test func leavingOrEnteringAnotherRoomDuringARejoinWins() async {
        let gate = DeafenGate()
        let (controller, media, _, task) = await heldRejoin(gate)
        await controller.leave()
        gate.open()
        await task.value
        #expect(controller.state.phase == .idle && connects(media) == 1)
        let second = DeafenGate()
        let (other, otherMedia, _, otherTask) = await heldRejoin(second)
        await other.start(roomId: "r2", roomName: "Atelier")
        second.open()
        await otherTask.value
        #expect(other.state.roomId == "r2" && other.state.phase == .connected && connects(otherMedia) == 2)
    }

    @Test func twoRejoinsAtOnceAreOne() async {
        let gate = DeafenGate()
        let (controller, media, box, task) = await heldRejoin(gate)
        await controller.rejoin()
        await controller.rejoin(byUser: false)
        gate.open()
        await task.value
        #expect(connects(media) == 2 && box.joins == 2)
    }

    @Test func aMicrophoneClosedDuringTheRejoinIsNotOpened() async {
        let gate = DeafenGate()
        let (controller, media, _, task) = await heldRejoin(gate)
        let mark = media.calls.count
        await controller.toggleMicrophone()
        #expect(!controller.state.micEnabled)
        gate.open()
        await task.value
        #expect(!controller.state.micEnabled && !after(media, mark).contains("mic true"))
    }

    @Test func aMicrophoneBeingClosedWhenTheRejoinStartsStaysClosed() async {
        let (controller, media, _) = await started()
        let gate = DeafenGate()
        media.micOffGate = { await gate.wait() }
        let closing = Task { await controller.toggleMicrophone() }
        await settle()
        let mark = media.calls.count
        await controller.rejoin()
        gate.open()
        await closing.value
        #expect(!controller.state.micEnabled && !after(media, mark).contains("mic true"))
    }

    @Test func aCameraBeingClosedOrClosedDuringTheRejoinStaysClosed() async {
        let (controller, media, _) = await started()
        await controller.toggleCamera()
        let gate = DeafenGate()
        media.cameraOffGate = { await gate.wait() }
        let closing = Task { await controller.toggleCamera() }
        await settle()
        let mark = media.calls.count
        await controller.rejoin()
        gate.open()
        await closing.value
        #expect(!controller.state.cameraEnabled && !controller.state.cameraBusy)
        #expect(!after(media, mark).contains("camera true front"))

        let held = DeafenGate()
        let (other, otherMedia, _, task) = await heldRejoin(held) { await $0.toggleCamera() }
        #expect(other.state.cameraBusy, "shown on its way, not off")
        let otherMark = otherMedia.calls.count
        await other.toggleCamera()
        #expect(!other.state.cameraBusy)
        held.open()
        await task.value
        #expect(!other.state.cameraEnabled && !after(otherMedia, otherMark).contains("camera true front"))
    }

    @Test func aCameraIsNotOpenedInTheBackgroundAndComesBackWithTheApp() async {
        let gate = DeafenGate()
        let (controller, media, _, task) = await heldRejoin(gate) { await $0.toggleCamera() }
        let mark = media.calls.count
        await controller.appWentToBackground()
        gate.open()
        await task.value
        #expect(!after(media, mark).contains("camera true front") && !controller.state.cameraBusy)
        await controller.appCameToFront()
        #expect(controller.state.cameraEnabled)
    }

    @Test func aPhoneCallDuringTheRejoinIsFollowed() async {
        let gate = DeafenGate()
        let (controller, media, _, task) = await heldRejoin(gate)
        let mark = media.calls.count
        await controller.interruptionBegan()
        gate.open()
        await task.value
        #expect(controller.state.interrupted && !controller.state.micEnabled && !after(media, mark).contains("mic true"))
        await controller.interruptionEnded()
        #expect(controller.state.micEnabled)
        // Begun and over before the new connection: nothing stays stuck on « interrompu ».
        let second = DeafenGate()
        let (other, _, _, otherTask) = await heldRejoin(second)
        await other.interruptionBegan()
        await other.interruptionEnded()
        #expect(!other.state.interrupted && other.state.notice == nil)
        second.open()
        await otherTask.value
        #expect(other.state.micEnabled)
    }

    @Test func theSoundTurnedOffDuringTheRejoinIsOffAfterIt() async {
        let gate = DeafenGate()
        let (controller, media, box, task) = await heldRejoin(gate)
        let mark = media.calls.count
        await controller.toggleDeafened()
        gate.open()
        await task.value
        await settle()
        #expect(controller.state.deafened && !controller.state.micEnabled)
        #expect(after(media, mark).contains("deafened true") && !after(media, mark).contains("mic true"))
        #expect(box.presence.last == true)
        await controller.toggleDeafened()
        #expect(controller.state.micEnabled)
    }

    @Test func theSharingOfThePhonesScreenDoesNotSurviveAndTheUserIsTold() async {
        let (controller, media, _) = await started()
        var sharing = me
        sharing.isSharingScreen = true
        media.send(.peers([sharing, camille]))
        await settle()
        #expect(controller.state.isSharingOwnScreen)
        await controller.rejoin(byUser: false)
        #expect(!controller.state.isSharingOwnScreen && controller.state.notice == .screenShareStopped)
    }

    @Test func aRejoinRefusedLeavesNothingOnScreenButTheReason() async {
        let tries = Box()
        let (controller, _, _) = await started(join: { _ in
            tries.joins += 1
            if tries.joins > 1 { throw ChatAPIError(status: 429, code: "rate_limited") }
            return ChatRoomJoin(url: "wss://rtc.example.org", token: "tok", identity: "me")
        })
        await controller.toggleCamera()
        await controller.rejoin()
        #expect(controller.state.phase == .ended(.rateLimited) && controller.state.peers.isEmpty)
        #expect(!controller.state.micEnabled && !controller.state.cameraBusy && !controller.state.cameraEnabled)
        // There is nothing to join again any more.
        await controller.rejoin()
        #expect(controller.state.phase == .ended(.rateLimited))
    }

    @Test func statisticsThatComeLateAfterARepairDoNotStartTheCountOver() async {
        let (controller, media, box) = await started()
        var since = 0
        var seen = 1
        for _ in 0..<120 {
            if connects(media) != seen {
                seen = connects(media)
                since = 0
            }
            since += 1
            // The first two seconds of each connection: published, no statistics yet.
            var h = health(sent: 0)
            if since <= 2 { h.micPublished = false }
            await tick(controller, box, health: h, media: media)
        }
        #expect(connects(media) == 3 && controller.state.notice == .stuck, "two repairs, then the truth")
    }

    @Test func aCallStillStuckAfterAPhoneCallIsToldAboutAgain() async {
        let (controller, media, box) = await started()
        for _ in 0..<60 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(controller.state.notice == .stuck)
        await controller.interruptionBegan()
        await controller.interruptionEnded()
        #expect(controller.state.notice == nil)
        for _ in 0..<60 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(controller.state.notice == .stuck)
    }

    @Test func aRoomListThatFailsIsNotAskedForEverySecond() async {
        let media = FakeCallMedia()
        let box = Box()
        let controller = RoomCallController(
            makeMedia: { media }, join: { _ in ChatRoomJoin(url: "wss://rtc.example.org", token: "tok", identity: "me") },
            askMicrophone: { true },
            readRooms: {
                box.listReads += 1
                throw ChatAPIError(status: 500, code: "internal")
            })
        controller.healthPeriod = nil
        controller.now = { box.date }
        await controller.start(roomId: "r1", roomName: "Cafe")
        media.send(.peers([me, camille]))
        await settle()
        await controller.toggleMicrophone()
        await controller.toggleCamera()
        for _ in 0..<60 { await tick(controller, box, health: health(sent: 0, camera: 0), media: media) }
        #expect(box.listReads == 2 && connects(media) == 1)
    }

    // MARK: The room disappears

    /// The states of a repair in which the server can end the call.
    enum Moment: CaseIterable, Sendable {
        case healthy, stuckNotice, listRead, reconnecting, newConnection, microphoneOpening, cameraOpening, resubscribing
    }

    /// Brings a call to `moment`; what is still running there, and the gate that holds it.
    private func call(at moment: Moment) async -> (RoomCallController, FakeCallMedia, Box, Task<Void, Never>?, DeafenGate) {
        let gate = DeafenGate()
        let (controller, media, box) = await started()
        let hold: @Sendable () async -> Void = { await gate.wait() }
        var running: Task<Void, Never>?
        switch moment {
        case .healthy:
            for t in 0..<5 { await tick(controller, box, health: health(sent: UInt64(t) * 3), media: media) }
        case .stuckNotice:
            for _ in 0..<60 { await tick(controller, box, health: health(sent: 100), media: media) }
            #expect(controller.state.notice == .stuck)
        case .listRead:
            await controller.toggleMicrophone()
            await controller.toggleCamera()
            box.serverCamera = false
            for _ in 0..<12 { await tick(controller, box, health: health(sent: 0, camera: 0), media: media) }
            #expect(box.listReads == 1)
        case .reconnecting:
            media.send(.reconnecting)
        case .newConnection:
            media.connectGate = hold
            running = Task { await controller.rejoin(byUser: false) }
        case .microphoneOpening:
            media.microphoneGate = hold
            running = Task { await controller.rejoin(byUser: false) }
        case .cameraOpening:
            await controller.toggleCamera()
            media.cameraGate = hold
            running = Task { await controller.rejoin(byUser: false) }
        case .resubscribing:
            for t in 0..<5 {
                await tick(controller, box, health: health(sent: UInt64(t) * 3, videos: [video(packets: UInt64(t) * 20)]), media: media)
            }
        }
        await settle()
        #expect(controller.state.isActive, "\(moment)")
        return (controller, media, box, running, gate)
    }

    @Test(arguments: Moment.allCases, [CallDisconnectCause.roomDeleted, .removed, .lost])
    func aRoomThatDisappearsEndsTheCallOnceAndNothingMovesAfterwards(moment: Moment, cause: CallDisconnectCause) async {
        let (controller, media, box, running, gate) = await call(at: moment)
        var changes = 0
        controller.onChange = { changes += 1 }
        let joins = box.joins
        media.send(.disconnected(cause))
        await settle()
        gate.open()
        await running?.value
        await controller.settled()
        await settle()
        // One change says the call is over; a removal may be explained once more by the room list.
        #expect(changes >= 1 && changes <= (cause == .removed ? 2 : 1), "\(moment): \(changes) changes")
        let ended = controller.state
        #expect(ended.endReason != nil && ended.peers.isEmpty && ended.notice == nil && !ended.micEnabled && !ended.cameraBusy)
        let seen = changes
        let (reads, asked, lists) = (media.healthReads, media.calls.count, box.listReads)
        for _ in 0..<120 { await tick(controller, box, health: health(sent: 100, camera: 0), media: media) }
        await controller.rejoin()
        await controller.rejoin(byUser: false)
        #expect(changes == seen && controller.state == ended, "\(moment): the state goes on changing")
        #expect(box.joins == joins && box.listReads == lists, "a room that is gone is not asked for again")
        #expect(media.healthReads == reads && media.calls.count == asked)
    }

    @Test func aRoomDeletedWhileTheRepairAsksToJoinEndsTheCallInOneChange() async {
        let gate = DeafenGate()
        let tries = Box()
        let (controller, media, box) = await started(join: { _ in
            tries.joins += 1
            if tries.joins == 1 { return ChatRoomJoin(url: "wss://rtc.example.org", token: "tok", identity: "me") }
            await gate.wait()
            throw ChatAPIError(status: 404, code: "chat_not_found")
        })
        let rejoining = Task { await controller.rejoin(byUser: false) }
        await settle()
        var changes = 0
        controller.onChange = { changes += 1 }
        gate.open()
        await rejoining.value
        for _ in 0..<60 { await tick(controller, box, health: health(sent: 100), media: media) }
        #expect(changes == 1 && box.joins == 2 && controller.state.phase == .ended(.notFound))
    }

    /// The real loop, with its own sleep: it reads at its pace while the call lasts, and no more once the room is gone.
    @Test func theWatchStopsWithTheCallAndNeverSpins() async throws {
        let media = FakeCallMedia()
        let controller = RoomCallController(
            makeMedia: { media }, join: { _ in ChatRoomJoin(url: "wss://rtc.example.org", token: "tok", identity: "me") },
            askMicrophone: { true })
        controller.healthPeriod = 0.02
        await controller.start(roomId: "r1", roomName: "Cafe")
        media.send(.peers([me, camille]))
        await settle()
        var changes = 0
        controller.onChange = { changes += 1 }
        let begin = ContinuousClock.now
        let before = media.healthReads
        try await Task.sleep(for: .milliseconds(300))
        let took = begin.duration(to: .now)
        let read = media.healthReads - before
        #expect(read >= 1 && read <= Int(took / .milliseconds(20)) + 1)
        #expect(changes == 0, "a media without statistics changes nothing on screen")
        media.send(.disconnected(.roomDeleted))
        await settle()
        let reads = media.healthReads
        try await Task.sleep(for: .milliseconds(200))
        #expect(media.healthReads == reads && changes == 1)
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

    @Test func picturesAreLeftAloneInTheBackground() async {
        let (controller, media, box) = await started()
        await controller.appWentToBackground()
        for t in 0..<30 {
            await tick(controller, box, health: health(sent: UInt64(t) * 3, videos: [video(packets: UInt64(t) * 20)]), media: media)
        }
        #expect(!media.calls.contains("resubscribe u2|camera"))
        await controller.appCameToFront()
        for t in 30..<35 {
            await tick(controller, box, health: health(sent: UInt64(t) * 3, videos: [video(packets: UInt64(t) * 20)]), media: media)
        }
        #expect(media.calls.contains("resubscribe u2|camera"))
    }

    @Test func aPictureThatShowsFramesIsNotTouched() async {
        let (controller, media, box) = await started()
        for t in 0..<60 {
            await tick(controller, box, health: health(sent: UInt64(t) * 3, videos: [video(rendered: UInt64(t) * 20, packets: UInt64(t) * 20)]), media: media)
        }
        #expect(media.calls.filter { $0.hasPrefix("resubscribe") }.isEmpty)
    }
}
