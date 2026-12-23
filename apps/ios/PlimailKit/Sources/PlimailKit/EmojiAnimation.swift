public import Foundation

// The animated emoji of an emoji-only message, as the web plays them (apps/web/src/emoji/animated.ts and BigEmoji.tsx).
//
// Licence: the files are Animated Noto Emoji, Copyright Google LLC, Creative Commons Attribution 4.0 International
// (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/legalcode), source https://googlefonts.github.io/noto-emoji-animation/.
// Changes made by the project (apps/web/emoji-anim/NOTICE.txt): each emoji scaled to 80 x 80 pixels, reduced to at most 24
// frames, re-encoded as an animated WebP that plays twice and stops. They are not part of the app: the app loads them from
// the instance, which serves them from its site root under `/emoji-anim/` with an `index.json` giving the length in
// milliseconds of one turn of each. The attribution (`notice`) is printed under the version in the profile sheet.
// This file holds the pure rules: names, index, timing, when to play.

public enum EmojiAnimation {
    /// The attribution CC BY 4.0 asks for: the author, the licence with its link, the source and what was changed. Same
    /// facts as `apps/web/emoji-anim/NOTICE.txt`.
    public static let notice =
        "Animated Noto Emoji, Copyright Google LLC, CC BY 4.0. Scaled to 80 x 80 pixels, at most 24 frames, played twice."
    public static let licenceURL = "https://creativecommons.org/licenses/by/4.0/legalcode"
    public static let sourceURL = "https://googlefonts.github.io/noto-emoji-animation/"

    /// Where the instance serves the files, from its site root (not under `/api`).
    public static let basePath = "/emoji-anim/"
    public static let indexPath = "/emoji-anim/index.json"
    /// The files are made to play this many turns and stop.
    public static let turns = 2
    /// Added to the length of the turns before going back to the still emoji (the web's 120 ms).
    public static let settleMilliseconds = 120
    /// How long the small native movement of an emoji without a file lasts (the web's `MOVE_MS`).
    public static let stillMilliseconds = 900
    /// A turn longer than this is not a file of ours: ignored.
    static let longestTurn = 10_000
    /// Our files have at most 24 frames; more than this is not one of them.
    public static let frameLimit = 48
    /// The animations kept decoded at once; the others are decoded again when they play.
    public static let decodedLimit = 8

    /// The sizes the web draws (CSS px = points): the emoji, and the square box each sits in, which never changes.
    public static func fontSize(_ size: EmojiOnlySize) -> Double { size == .veryLarge ? 48 : 32 }
    public static func boxSize(_ size: EmojiOnlySize) -> Double { size == .veryLarge ? 56 : 40 }

    /// `1f44d_1f3fd` for a thumbs up with a skin tone: the name of the file of an emoji.
    public static func code(of glyph: String) -> String {
        glyph.unicodeScalars.map { String($0.value, radix: 16) }.joined(separator: "_")
    }

    /// The names a glyph may have in the index: as typed, without the emoji selector, with one at the end.
    public static func candidates(of glyph: String) -> [String] {
        let code = code(of: glyph)
        let bare = code.replacingOccurrences(of: "_fe0f", with: "")
        var names: [String] = []
        for name in [code, bare, "\(bare)_fe0f"] where !names.contains(name) { names.append(name) }
        return names
    }

    /// Nothing moves with Reduce Motion or Low Power Mode.
    public static func mayPlay(reduceMotion: Bool, lowPower: Bool) -> Bool { !reduceMotion && !lowPower }

    public struct Animation: Equatable, Sendable {
        public var name: String
        /// Length of one turn.
        public var turn: TimeInterval

        public var path: String { "\(EmojiAnimation.basePath)\(name).webp" }
        /// All the turns, then the settle: when the still emoji comes back.
        public var total: TimeInterval {
            turn * Double(EmojiAnimation.turns) + Double(EmojiAnimation.settleMilliseconds) / 1000
        }
    }

    /// `index.json`: the files the instance has, with the length in milliseconds of one turn.
    public struct Index: Equatable, Sendable {
        public var files: [String: Int]

        public static let empty = Index(files: [:])

        /// Anything unreadable is the empty index (every emoji then keeps its still movement).
        public static func parse(_ data: Data) -> Index {
            guard let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return .empty }
            var files: [String: Int] = [:]
            for (name, value) in raw {
                guard let ms = (value as? NSNumber)?.intValue, ms > 0, ms <= EmojiAnimation.longestTurn,
                    name.allSatisfy({ $0.isHexDigit || $0 == "_" })
                else { continue }
                files[name] = ms
            }
            return Index(files: files)
        }

        /// The animation of an emoji, nil when the instance has none.
        public func animation(for glyph: String) -> Animation? {
            for name in EmojiAnimation.candidates(of: glyph) {
                if let ms = files[name] { return Animation(name: name, turn: Double(ms) / 1000) }
            }
            return nil
        }
    }
}

/// Keeps the index of the instance: read once, kept; a failure is kept for a while, so that an older server (404) is not
/// asked again at every message.
public struct EmojiAnimationIndex: Sendable {
    public private(set) var index: EmojiAnimation.Index?
    private var failedAt: Date?
    public var retryAfter: TimeInterval

    public init(retryAfter: TimeInterval = 300) { self.retryAfter = retryAfter }

    /// Whether the index must be fetched now.
    public func needsFetch(at now: Date = Date()) -> Bool {
        if index != nil { return false }
        guard let failedAt else { return true }
        return now.timeIntervalSince(failedAt) >= retryAfter
    }

    /// An answer without a single file is a failure: an older server sends its web page (200) for a path it does not know.
    public mutating func loaded(_ data: Data, at now: Date = Date()) {
        let read = EmojiAnimation.Index.parse(data)
        guard read != .empty else { return failed(at: now) }
        index = read
        failedAt = nil
    }
    public mutating func failed(at now: Date = Date()) { failedAt = now }
    /// A different account or server: start again.
    public mutating func reset() { index = nil; failedAt = nil }

    /// The index to look in: what was read, else the empty one.
    public var current: EmojiAnimation.Index { index ?? .empty }
}
