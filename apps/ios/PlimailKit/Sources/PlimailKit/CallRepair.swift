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
    /// The own microphone is published, with statistics.
    public var micPublished: Bool
    /// Packets the own microphone has sent. A silent microphone still sends (Opus DTX keeps a packet going out every few hundred ms).
    public var micSent: UInt64
    /// Remote microphones that are subscribed, not muted by their sender, and have statistics; and the packets received on them.
    public var remoteMics: Int
    public var remoteReceived: UInt64
    public var videos: [CallVideoSample]

    public init(
        micPublished: Bool, micSent: UInt64, remoteMics: Int, remoteReceived: UInt64, videos: [CallVideoSample] = []
    ) {
        self.micPublished = micPublished
        self.micSent = micSent
        self.remoteMics = remoteMics
        self.remoteReceived = remoteReceived
        self.videos = videos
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
        guard let seen = entry.rendered else {
            // The first reading of a watched picture.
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
/// An answer lost after the join can leave the negotiation stuck: the phone says connected, the microphone open, and nothing
/// goes or comes. The signs, over `stuckMs`:
///  - the microphone is open, published and not muted, and the packets it sent stay where they were (a silent microphone is no
///    sign: DTX still sends);
///  - or, when the own microphone proves nothing (closed), nothing at all arrived on the remote microphones that are
///    subscribed and not muted. Cameras and screens are left out: a still screen sends nothing.
/// The server saying the person is muted while the phone says open confirms, and shortens the wait to `confirmedMs`.
/// After `maxRepairs` repairs in a row the verdict is `giveUp`, once. A healthy sign starts the count over.
public struct StuckCallDetector: Sendable {
    public struct Reading: Equatable, Sendable {
        /// Connected, the media up, a network, no phone call, no change in flight, not rejoining.
        public var eligible: Bool
        /// The call says the microphone is open (not muted, not deafened, not interrupted) and the media has it published.
        public var micOpen: Bool
        public var micSent: UInt64
        public var remoteTracks: Int
        public var remoteReceived: UInt64
        /// The server's list says this person is muted.
        public var serverMuted: Bool

        public init(
            eligible: Bool, micOpen: Bool, micSent: UInt64, remoteTracks: Int, remoteReceived: UInt64, serverMuted: Bool
        ) {
            self.eligible = eligible
            self.micOpen = micOpen
            self.micSent = micSent
            self.remoteTracks = remoteTracks
            self.remoteReceived = remoteReceived
            self.serverMuted = serverMuted
        }
    }

    public enum Verdict: Equatable, Sendable { case none, repair, giveUp }

    public static let stuckMs = 10_000
    public static let confirmedMs = 5_000
    public static let maxRepairs = 2

    private var windowStart: Int?
    private var lastSent: UInt64?
    private var lastReceived: UInt64?
    private var repairs = 0
    private var gaveUp = false

    /// The number of the repair just asked for (1 or 2).
    public var attempt: Int { repairs }

    public init() {}

    private mutating func clearWindow() {
        windowStart = nil
        lastSent = nil
        lastReceived = nil
    }

    public mutating func check(_ r: Reading, now: Int) -> Verdict {
        guard r.eligible else {
            clearWindow()
            return .none
        }
        let firstReading = lastSent == nil
        let sentGrew = lastSent.map { r.micSent > $0 } ?? false
        let receivedGrew = lastReceived.map { r.remoteReceived > $0 } ?? false
        lastSent = r.micSent
        lastReceived = r.remoteReceived
        let ownProof = r.micOpen && sentGrew
        // Remote packets prove the whole call only when the own microphone has nothing to prove (it is closed).
        let remoteProof = !r.micOpen && r.remoteTracks > 0 && receivedGrew
        if ownProof || remoteProof {
            windowStart = now
            repairs = 0
            gaveUp = false
            return .none
        }
        let ownSuspect = r.micOpen
        let remoteSuspect = !r.micOpen && r.remoteTracks > 0
        // With the own microphone sending, a silent remote side is theirs to mend, not ours.
        if (!ownSuspect && !remoteSuspect) || firstReading {
            windowStart = now
            return .none
        }
        let start = windowStart ?? now
        windowStart = start
        let need = ownSuspect && r.serverMuted ? Self.confirmedMs : Self.stuckMs
        if now - start < need { return .none }
        clearWindow()
        if repairs >= Self.maxRepairs {
            if gaveUp { return .none }
            gaveUp = true
            return .giveUp
        }
        repairs += 1
        return .repair
    }

    /// A repair is under way: the readings start again from the new connection, the count of repairs stays.
    public mutating func restartWindow() { clearWindow() }

    /// The user rejoined by hand: all starts over.
    public mutating func reset() {
        clearWindow()
        repairs = 0
        gaveUp = false
    }
}
