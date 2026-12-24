import Foundation

// Two repairs for what libwebrtc sometimes does to a call, decided here with the time given by the caller (the tests move it
// by hand): a remote picture that arrives and is not shown (`VideoWatchdog`), and a call that says connected and carries
// nothing (`StuckCallDetector`). Both do nothing when all is well, and both stay out of the way of anything that is not a
// fault: a quiet network, a still shared screen, a paused track, a join, a reconnection, a phone call, no network.

/// One remote picture (a camera or a shared screen), read once a second.
public struct CallVideoSample: Equatable, Sendable {
    /// Which picture: "identity|camera" or "identity|screen".
    public var key: String
    /// Subscribed, not muted by its sender, not paused, and asked for by the screen (on screen, or the screen being watched).
    public var watched: Bool
    /// Frames that reached the renderers of the track. Counts up; starts again with a new track.
    public var rendered: UInt64
    /// Video packets received on it. Counts up; starts again with a new track.
    public var packets: UInt64

    public init(key: String, watched: Bool, rendered: UInt64, packets: UInt64) {
        self.key = key
        self.watched = watched
        self.rendered = rendered
        self.packets = packets
    }
}

/// What the media statistics say, read once a second. nil from the media: no sign yet, nothing is judged.
public struct CallMediaHealth: Equatable, Sendable {
    /// The own microphone is published, not muted, and its statistics were read (even when they list nothing sent: a negotiation
    /// that is stuck has no outbound stream at all).
    public var micPublished: Bool
    /// Packets the own microphone has sent. A silent microphone still sends (Opus DTX keeps a packet going out every few hundred ms).
    public var micSent: UInt64
    /// Other people's open microphones and cameras (subscribed, not muted by their sender, with statistics) that are read, and the
    /// packets received on them and on shared screens since this connection was made.
    public var remoteMics: Int
    public var remoteReceived: UInt64
    public var videos: [CallVideoSample]
    /// The own camera is published, not muted, and its statistics were read; and the packets it has sent (all its layers).
    public var cameraPublished: Bool
    public var cameraSent: UInt64

    public init(
        micPublished: Bool, micSent: UInt64, remoteMics: Int, remoteReceived: UInt64, videos: [CallVideoSample] = [],
        cameraPublished: Bool = false, cameraSent: UInt64 = 0
    ) {
        self.micPublished = micPublished
        self.micSent = micSent
        self.remoteMics = remoteMics
        self.remoteReceived = remoteReceived
        self.videos = videos
        self.cameraPublished = cameraPublished
        self.cameraSent = cameraSent
    }
}

/// Decides when a remote picture is frozen by the media stack and must be subscribed again.
///
/// A renegotiation can detach someone's video output for good: packets keep coming, no frame reaches the view, until the
/// track is subscribed again. Once a second per picture:
///  - not watched: nothing, and the wait starts over;
///  - a frame reached the renderers: all is well, the count of tries starts over;
///  - no frame for `stallMs` and fewer than `minPackets` received over that time: a bad network, a paused track, a still
///    shared screen. Never acted on;
///  - no frame for `stallMs` while at least `minPackets` arrived: it arrives and is not shown. Subscribe again, at most
///    `maxTries` times in a row, with waits that grow, until a frame comes.
public struct VideoWatchdog: Sendable {
    public enum Action: Equatable, Sendable {
        case none
        case resubscribe(attempt: Int)
    }

    public static let stallMs = 3_000
    public static let minPackets: UInt64 = 30
    public static let maxTries = 3

    private struct Entry {
        var rendered: UInt64?
        var stallSince = 0
        var packetsAtStall: UInt64 = 0
        var tries = 0
        var notBefore = 0
        var readAt = 0
    }

    private var entries: [String: Entry] = [:]

    public init() {}

    /// `now`: milliseconds, from any clock that only goes forward.
    public mutating func check(_ sample: CallVideoSample, now: Int) -> Action {
        var entry = entries[sample.key] ?? Entry()
        defer { entries[sample.key] = entry }
        guard sample.watched else {
            entry.rendered = nil
            return .none
        }
        let late = now < entry.readAt || now - entry.readAt > StuckCallDetector.lateMs
        entry.readAt = now
        guard let seen = entry.rendered, !late else {
            // The first reading of a watched picture, or one after the app was suspended.
            entry.rendered = sample.rendered
            entry.stallSince = now
            entry.packetsAtStall = sample.packets
            return .none
        }
        if sample.rendered != seen {
            // A frame came (or a new track started counting again): the window starts over. Only frames end the tries.
            entry.rendered = sample.rendered
            entry.stallSince = now
            entry.packetsAtStall = sample.packets
            if sample.rendered > 0 {
                entry.tries = 0
                entry.notBefore = 0
            }
            return .none
        }
        // Packets that went back (a new track) start the count again.
        if sample.packets < entry.packetsAtStall { entry.packetsAtStall = sample.packets }
        if now - entry.stallSince < Self.stallMs || now < entry.notBefore { return .none }
        let arrived = sample.packets - entry.packetsAtStall
        entry.stallSince = now
        entry.packetsAtStall = sample.packets
        if arrived < Self.minPackets || entry.tries >= Self.maxTries { return .none }
        entry.tries += 1
        entry.notBefore = now + Self.stallMs * (entry.tries + 1)
        return .resubscribe(attempt: entry.tries)
    }

    /// Forgets the pictures that are no longer read.
    public mutating func retain(_ keys: Set<String>) {
        entries = entries.filter { keys.contains($0.key) }
    }
}

/// Tells a call that says connected but carries no media from one that is merely quiet.
///
/// An answer lost after the join can leave the negotiation stuck: the phone says connected, the microphone or camera on, and
/// nothing goes out. The rules, checked on an emulator:
///  1. Our own sending is the main sign. Microphone open (published, not muted): its packets not growing for `stuckMs` is a
///     repair; the server saying muted too shortens the wait to `confirmedMs`, but not in the first `settleMs` of a connection
///     (its list is late). The camera alone proves nothing: with dynacast the server stops a video nobody watches, and a healthy
///     call then sends none. It is suspect only when it is on here, sends nothing for `stuckMs`, AND the server's list, asked
///     for by the call itself (`wantsCameraList`, `cameraListRead`), said it was off in `cameraOffReads` reads at least
///     `cameraReadGapMs` apart, all started after the camera was turned on. At most one such pair of reads every
///     `cameraPairMs` while the camera stays silent, so that a healthy call does not poll the server.
///  2. Others' silence proves nothing once anything was received on this connection, from anyone. Only with nothing of ours
///     open, at least one other microphone or camera open, and NOTHING ever received since the connection was made: one single
///     silent rejoin for the whole call, never a second, never a notice.
///  3. A notice about a stuck call leaves when the packets of what it is about (microphone or camera, not the other one) grow
///     again, when the user closes that, and on leaving. Receiving something never removes it: in this fault the others are heard.
///     Closing or opening something starts the count of repairs and the « gave up » state from zero: it is judged anew.
///  4. A new connection starts from zero (`connected(at:)`): counters, windows and what was received are forgotten.
///  5. A reading that comes late (`lateMs`: the app was suspended) starts every wait again.
/// After `maxRepairs` repairs of our own sending in a row the verdict is `giveUp`, once. Its packets growing start the count over.
public struct StuckCallDetector: Sendable {
    public struct Reading: Equatable, Sendable {
        /// Connected, the media up, a network, no phone call, no change in flight, not rejoining.
        public var eligible: Bool
        /// The microphone is open as the user has it (not muted, not deafened). A reading that cannot tell yet what it sends (just
        /// published, no statistics) is not `eligible`: it must not pass for a microphone the user closed.
        public var micOpen: Bool
        public var micSent: UInt64
        /// The camera is on as the user has it (not busy), with the same condition.
        public var cameraOn: Bool
        public var cameraSent: UInt64
        /// Other people's open microphones and cameras read, and the packets received on them.
        public var remoteTracks: Int
        public var remoteReceived: UInt64
        /// The server's list says this person is muted.
        public var serverMuted: Bool
        /// The phone's screen is being shared.
        public var sharing: Bool

        public init(
            eligible: Bool, micOpen: Bool, micSent: UInt64, cameraOn: Bool = false, cameraSent: UInt64 = 0, remoteTracks: Int,
            remoteReceived: UInt64, serverMuted: Bool, sharing: Bool = false
        ) {
            self.eligible = eligible
            self.micOpen = micOpen
            self.micSent = micSent
            self.cameraOn = cameraOn
            self.cameraSent = cameraSent
            self.remoteTracks = remoteTracks
            self.remoteReceived = remoteReceived
            self.serverMuted = serverMuted
            self.sharing = sharing
        }
    }

    public enum Verdict: Equatable, Sendable {
        case none
        /// What the notice was about sends again or was closed, or nothing of ours is open: a notice about a stuck call can go.
        case clear
        case repair
        case giveUp
    }

    public static let stuckMs = 10_000
    public static let confirmedMs = 5_000
    public static let settleMs = 15_000
    public static let maxRepairs = 2
    public static let cameraOffReads = 2
    public static let cameraReadGapMs = 3_000
    public static let cameraPairMs = 30_000

    /// A reading this late says nothing about the time in between (the app was suspended, the clock was set).
    public static let lateMs = 4_000

    private enum Sign { case mic, camera }

    private var baseline = false
    private var lastCheck: Int?
    private var micStart: Int?
    private var cameraStart: Int?
    private var cameraOffRun = 0
    private var cameraOnAt: Int?
    private var lastCameraRead = 0
    private var lastCameraAsk = 0
    private var nextCameraPair = 0
    private var silentStart: Int?
    private var lastMic: UInt64 = 0
    private var lastCamera: UInt64 = 0
    /// What the user had open at the last reading, kept through a rejoin: a difference is the user's doing.
    private var micWas: Bool?
    private var cameraWas: Bool?
    private var receivedEver = false
    private var connectedAt = 0
    private var repairs = 0
    private var gaveUp = false
    /// What the repairs being counted (and the notice) are about: only its own recovery, or closing it, ends them.
    private var blamed: Sign?
    private var silentRepairDone = false

    /// The number of the repair of our own sending just asked for (1 or 2).
    public var attempt: Int { repairs }

    /// The camera is on, has sent nothing for `stuckMs`, and the server's list should be read now (the call says so with
    /// `cameraListAsked`, then `cameraListRead` or `cameraListFailed`). Set by `check`.
    public private(set) var wantsCameraList = false

    public init() {}

    private mutating func clearWindows() {
        baseline = false
        micStart = nil
        cameraStart = nil
        cameraOffRun = 0
        cameraOnAt = nil
        silentStart = nil
        wantsCameraList = false
    }

    /// A connection was made (the join, or a repair): counters, windows and what was received start from zero.
    public mutating func connected(at now: Int) {
        clearWindows()
        receivedEver = false
        connectedAt = now
        lastCheck = nil
    }

    public mutating func check(_ r: Reading, now: Int) -> Verdict {
        let late = lastCheck.map { now < $0 || now - $0 > Self.lateMs } ?? false
        if let last = lastCheck, now < last {
            // The clock went back: what was dated by it is dated again.
            connectedAt = min(connectedAt, now)
            nextCameraPair = min(nextCameraPair, now + Self.cameraPairMs)
        }
        lastCheck = now
        guard r.eligible else {
            clearWindows()
            return .none
        }
        var clear = false
        if micWas.map({ $0 != r.micOpen }) == true || cameraWas.map({ $0 != r.cameraOn }) == true {
            // The user closed or opened something: what follows is judged anew. The notice goes with what it was about.
            repairs = 0
            gaveUp = false
            if (blamed == .mic && !r.micOpen) || (blamed == .camera && !r.cameraOn) {
                blamed = nil
                clear = true
            }
        }
        micWas = r.micOpen
        cameraWas = r.cameraOn
        let first = !baseline
        let micGrew = !first && r.micOpen && r.micSent > lastMic
        let cameraGrew = !first && r.cameraOn && r.cameraSent > lastCamera
        baseline = true
        lastMic = r.micSent
        lastCamera = r.cameraSent
        if r.remoteReceived > 0 { receivedEver = true }
        wantsCameraList = false
        if late {
            // Every wait starts again from here.
            micStart = nil
            cameraStart = nil
            silentStart = nil
            cameraOffRun = 0
        }
        if !r.micOpen { micStart = nil } else if micGrew || micStart == nil { micStart = now }
        if !r.cameraOn {
            cameraStart = nil
            cameraOnAt = nil
            cameraOffRun = 0
        } else {
            // Turned on (or the first reading): the list is read from now on, not before.
            if cameraOnAt == nil { cameraOnAt = now }
            if cameraGrew || cameraStart == nil { cameraStart = now }
            if cameraGrew { cameraOffRun = 0 }
        }
        if (micGrew && blamed == .mic) || (cameraGrew && blamed == .camera) {
            blamed = nil
            repairs = 0
            gaveUp = false
            clear = true
        }
        if !r.micOpen, !r.cameraOn {
            // Nothing of ours is open: our sending proves nothing, and others' silence only once, from the very start. Not while
            // the phone shares its screen: that is sending, and a rejoin would end it.
            guard !silentRepairDone, !receivedEver, !r.sharing, r.remoteTracks > 0 else {
                silentStart = nil
                return .clear
            }
            let start = silentStart ?? now
            silentStart = start
            if now - start < Self.stuckMs { return clear ? .clear : .none }
            silentRepairDone = true
            clearWindows()
            return .repair
        }
        silentStart = nil
        let quiet: Verdict = clear || (blamed == nil && (micGrew || cameraGrew)) ? .clear : .none
        let settled = now - connectedAt >= Self.settleMs
        let micNeed = r.serverMuted && settled ? Self.confirmedMs : Self.stuckMs
        let micStuck = micStart.map { now - $0 >= micNeed } == true
        let cameraSilent = cameraStart.map { now - $0 >= Self.stuckMs } == true
        let cameraStuck = cameraSilent && cameraOffRun >= Self.cameraOffReads
        if cameraSilent, !gaveUp, cameraOffRun < Self.cameraOffReads {
            // The first read of a pair once every `cameraPairMs`; the second at least `cameraReadGapMs` after the first.
            wantsCameraList =
                cameraOffRun == 0 ? now >= nextCameraPair : now - max(lastCameraRead, lastCameraAsk) >= Self.cameraReadGapMs
        }
        guard micStuck || cameraStuck else { return quiet }
        clearWindows()
        if repairs >= Self.maxRepairs {
            if gaveUp { return quiet }
            gaveUp = true
            blamed = micStuck ? .mic : .camera
            return .giveUp
        }
        repairs += 1
        blamed = micStuck ? .mic : .camera
        return .repair
    }

    /// The call asks for the server's list now: whatever becomes of the request, it is not asked again at the next reading.
    public mutating func cameraListAsked(at now: Int) {
        lastCameraAsk = now
        if cameraOffRun == 0 { nextCameraPair = now + Self.cameraPairMs }
    }

    /// The list could not be read, or does not know the user: the pair is over, the next one is not before `cameraPairMs`.
    public mutating func cameraListFailed() { cameraOffRun = 0 }

    /// The call read the server's list (`startedAt`: when the read began) and found the camera off here (`off`) or not. Reads
    /// that began before the camera was turned on, or less than `cameraReadGapMs` after the one that counted, do not count.
    public mutating func cameraListRead(off: Bool, startedAt: Int) {
        guard let on = cameraOnAt, startedAt >= on else { return }
        // A first read of a pair, whatever it finds: the next pair is not before `cameraPairMs`.
        if cameraOffRun == 0 { nextCameraPair = startedAt + Self.cameraPairMs }
        guard off else {
            cameraOffRun = 0
            return
        }
        if cameraOffRun == 0 {
            cameraOffRun = 1
            lastCameraRead = startedAt
        } else if startedAt - lastCameraRead >= Self.cameraReadGapMs {
            cameraOffRun += 1
            lastCameraRead = startedAt
        }
    }

    /// Something outside the readings happened to what we send (a phone call closed the microphone): the count starts over, so
    /// that a call still stuck afterwards is repaired, or told about, again.
    public mutating func startCountOver() {
        repairs = 0
        gaveUp = false
        blamed = nil
    }

    /// The user rejoined by hand: all starts over.
    public mutating func reset() {
        clearWindows()
        startCountOver()
        silentRepairDone = false
    }
}
