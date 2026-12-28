public import Foundation

/// What the extension knows of the account, written by the app into the App Group's container (`Share/directory.json`):
/// where a share can go and the server's limit. Never a session, an address of the server or a message. With the app lock
/// on it holds no name at all: there is nothing to show before the app is unlocked, and nothing to read either.
public struct ShareDirectory: Codable, Equatable, Sendable {
    public static let currentVersion = 1
    static let maxPlaces = 2000

    /// A channel or a person.
    public struct Place: Codable, Equatable, Sendable, Identifiable {
        public var destination: ShareJob.Destination
        public var name: String
        public var isPerson: Bool
        /// What else finds it: a person's username.
        public var alias: String?
        public var lastAt: Date?
        /// Off the user's list in the app: found by a search only.
        public var isHidden: Bool
        /// Someone outside the organisation, who chooses their own name: said beside it. Nil for everybody else, and in a
        /// directory written before it was known.
        public var isExternal: Bool?

        public var id: ShareJob.Destination { destination }

        public init(
            destination: ShareJob.Destination, name: String, isPerson: Bool, alias: String? = nil, lastAt: Date? = nil,
            isHidden: Bool = false, isExternal: Bool? = nil
        ) {
            self.isExternal = isExternal
            self.destination = destination
            self.name = name
            self.isPerson = isPerson
            self.alias = alias
            self.lastAt = lastAt
            self.isHidden = isHidden
        }
    }

    public var version = ShareDirectory.currentVersion
    /// Which account on which server, for ShareJob.owner.
    public let owner: String
    public let isLocked: Bool
    /// The account has a chat.
    public let hasChat: Bool
    /// `features.maxAttachmentBytes`, nil when not known.
    public let maxFileBytes: Int?
    /// Empty with the app lock on.
    public let places: [Place]

    /// Which account on which server a share belongs to.
    public static func owner(serverURL: URL, userId: String) -> String { userId.lowercased() + "@" + serverURL.absoluteString }

    public init(owner: String, isLocked: Bool, hasChat: Bool, maxFileBytes: Int?, places: [Place]) {
        self.owner = owner
        self.isLocked = isLocked
        self.hasChat = hasChat
        self.maxFileBytes = maxFileBytes
        self.places = isLocked || !hasChat ? [] : Array(ShareSearch.ordered(places).prefix(Self.maxPlaces))
    }

    /// The same account without a name.
    public func locked() -> ShareDirectory {
        ShareDirectory(owner: owner, isLocked: true, hasChat: hasChat, maxFileBytes: maxFileBytes, places: [])
    }
}

public enum ShareSearch {
    /// The most recent first, then the others by name.
    public static func ordered(_ places: [ShareDirectory.Place]) -> [ShareDirectory.Place] {
        places.sorted { a, b in
            switch (a.lastAt, b.lastAt) {
            case (let x?, let y?) where x != y: return x > y
            case (_?, nil): return true
            case (nil, _?): return false
            default:
                let order = a.name.localizedStandardCompare(b.name)
                return order == .orderedSame ? (a.alias ?? "") < (b.alias ?? "") : order == .orderedAscending
            }
        }
    }

    /// The places every word of `query` is found in, without regard to case or accents: those whose name starts with it,
    /// then those with a word that does, then the others, each in the order given. Without a query, all but the hidden.
    public static func matching(_ query: String, in places: [ShareDirectory.Place]) -> [ShareDirectory.Place] {
        let wanted = fold(query)
        let words = wanted.split(separator: " ").map(String.init)
        guard !words.isEmpty else { return places.filter { !$0.isHidden } }
        var ranks: [[ShareDirectory.Place]] = [[], [], []]
        for place in places {
            let name = fold(place.name)
            let all = name + " " + fold(place.alias ?? "")
            guard words.allSatisfy({ all.contains($0) }) else { continue }
            let starts = all.split(whereSeparator: { !$0.isLetter && !$0.isNumber }).map(String.init)
            let rank = name.hasPrefix(words.joined(separator: " ")) ? 0
                : words.allSatisfy({ word in starts.contains { $0.hasPrefix(word) } }) ? 1 : 2
            ranks[rank].append(place)
        }
        return ranks.flatMap { $0 }
    }

    static func fold(_ text: String) -> String {
        let plain = text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).lowercased()
        // « #general » finds the channel general, « @camille » the person.
        return plain.trimmingCharacters(in: CharacterSet(charactersIn: "#@").union(.whitespacesAndNewlines))
    }
}

extension ShareOutbox {
    private var directoryURL: URL { root.appendingPathComponent("directory.json") }

    /// Nil when nobody is signed in (or the app was not opened since the update).
    public func directory() -> ShareDirectory? {
        guard let data = try? Data(contentsOf: directoryURL), let found = try? JSONDecoder().decode(ShareDirectory.self, from: data),
            found.version == ShareDirectory.currentVersion
        else { return nil }
        return found
    }

    /// Readable only while the phone is unlocked: the share sheet needs no more. The names already there go first when the
    /// lock is on, or when they are another account's, even if the new file cannot be written.
    public func save(_ directory: ShareDirectory) {
        let kept = self.directory()
        guard kept != directory else { return }
        if directory.isLocked || (kept.map { $0.owner != directory.owner } ?? false) { clearDirectory() }
        guard let data = try? JSONEncoder().encode(directory) else { return }
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        #if os(iOS)
        try? data.write(to: directoryURL, options: [.atomic, .completeFileProtection])
        #else
        try? data.write(to: directoryURL, options: .atomic)
        #endif
    }

    public func clearDirectory() { try? FileManager.default.removeItem(at: directoryURL) }
}
