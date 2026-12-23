import Foundation

/// How big a message made only of emojis is drawn: 1 to 3 emojis very large, 4 to 10 large, anything else ordinary.
public enum EmojiOnlySize: Equatable, Sendable {
    case veryLarge
    case large

    /// The size for a text, nil when it is not only emojis and spaces (or has more than 10 emojis).
    public static func of(_ text: String) -> EmojiOnlySize? {
        guard let count = EmojiOnly.count(text) else { return nil }
        switch count {
        case 1...3: return .veryLarge
        case 4...10: return .large
        default: return nil
        }
    }
}

/// Counts the emojis of a text made only of emojis and white space. One grapheme is one emoji: a skin tone, a ZWJ
/// family, a flag, a keycap or a tag sequence each count once. A plain digit, `#`, `*`, `(c)` or `(tm)` in text style
/// is not an emoji (it needs the emoji variation selector U+FE0F, or the keycap mark U+20E3).
public enum EmojiOnly {
    /// The web's limit: a text longer than this many UTF-16 units (JavaScript's `length`) is not scanned.
    static let scanLimit = 400

    /// The number of emojis, or nil when the text holds anything else (or no emoji at all).
    public static func count(_ text: String) -> Int? {
        guard !text.isEmpty, text.utf16.count <= scanLimit else { return nil }
        var total = 0
        for character in text {
            if character.isWhitespace { continue }
            guard isEmoji(character) else { return nil }
            total += 1
        }
        return total > 0 ? total : nil
    }

    /// The emojis one by one, in order, for a text `count` accepted (the animated emoji go one by one); empty otherwise.
    public static func glyphs(_ text: String) -> [String] {
        guard count(text) != nil else { return [] }
        return text.filter { !$0.isWhitespace }.map { String($0) }
    }

    /// Is the grapheme an emoji (and nothing else)?
    static func isEmoji(_ character: Character) -> Bool {
        let scalars = Array(character.unicodeScalars)
        guard let first = scalars.first else { return false }
        // A flag: exactly two regional indicators (one alone is a letter).
        if first.isRegionalIndicator {
            return scalars.count == 2 && scalars[1].isRegionalIndicator
        }
        // A keycap: a key, an optional emoji selector, then U+20E3.
        if scalars.last?.value == 0x20E3 {
            let base = first.value
            let isKey = (0x30...0x39).contains(base) || base == 0x23 || base == 0x2A
            let middle = scalars.dropFirst().dropLast()
            return isKey && scalars.count >= 2 && middle.allSatisfy { $0.value == 0xFE0F }
        }
        let props = first.properties
        guard props.isEmoji else { return false }
        // Text-style by default (digits, #, *, (c), (tm), arrows...): an emoji only with the emoji selector.
        if !props.isEmojiPresentation && !scalars.contains(where: { $0.value == 0xFE0F }) { return false }
        // A text selector (U+FE0E) asks for the text style.
        if scalars.contains(where: { $0.value == 0xFE0E }) { return false }
        // Everything after the first scalar must be part of an emoji sequence, not a letter or a mark.
        return scalars.dropFirst().allSatisfy(isSequencePart)
    }

    private static func isSequencePart(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0xFE0F, 0x200D, 0x20E3: return true  // selector, ZWJ, keycap
        case 0xE0020...0xE007F: return true  // tag characters (subdivision flags)
        case 0x1F3FB...0x1F3FF: return true  // skin tones
        default: return scalar.properties.isEmoji && !scalar.properties.isASCIIHexDigit
        }
    }
}

extension Unicode.Scalar {
    fileprivate var isRegionalIndicator: Bool { (0x1F1E6...0x1F1FF).contains(value) }
}

/// The messages that arrived through the live connection, for a few seconds: the chat animates an emoji-only
/// message once, and only for these (never for the history a scroll brings in).
public struct LiveArrivals: Sendable {
    public var window: TimeInterval
    private var arrivals: [String: Date] = [:]

    public init(window: TimeInterval = 8) { self.window = window }

    public mutating func note(_ id: String, at now: Date = Date()) {
        arrivals = arrivals.filter { now.timeIntervalSince($0.value) <= window }
        arrivals[id] = now
    }

    /// True once for a message noted less than `window` seconds ago.
    public mutating func take(_ id: String, at now: Date = Date()) -> Bool {
        guard let noted = arrivals.removeValue(forKey: id) else { return false }
        return now.timeIntervalSince(noted) <= window
    }
}
