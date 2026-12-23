public import Foundation

// The decoration a member wears around their photo (specs/api/chat-decorations.md), display side: which one a member or a
// mail address wears, which image and how big, with the same proportions as the web's `Decoration.tsx`. Pure: no view, no
// request. The picker and the choice (PUT /api/chat/profile/decoration) are not here.

public enum ChatDecorations {
    /// The fifteen, in the order the picker shows them. An id outside this list is never drawn nor asked for.
    public static let ids = [
        "cuivre", "argent", "or", "emeraude", "amethyste", "diamant", "ocean", "foudre", "inferno", "phenix", "cyber",
        "samourai", "faucheuse", "cosmos", "mythique",
    ]

    /// Below this diameter (points) a frame is a smudge: none is drawn.
    public static let minimumSize: Double = 24
    /// The 480 px image is used when it is drawn at more than this size (points); the small one is 128 px.
    public static let bigFrom: Double = 64
    /// The share of the avatar's box the photo keeps when a decoration is drawn (the web's `--p`).
    public static let photoShare: Double = 0.75
    /// The hole of a ring as a share of the image's width, measured on the real images (the web's `RING_HOLE`).
    public static let holes: [String: Double] = [
        "amethyste": 0.35, "cuivre": 0.43, "cyber": 0.34, "emeraude": 0.43, "faucheuse": 0.38, "inferno": 0.38,
        "ocean": 0.31, "phenix": 0.43,
    ]
    public static let defaultHole: Double = 0.41

    public static func isKnown(_ id: String) -> Bool { ids.contains(id) }

    public static func hole(of id: String) -> Double { holes[id] ?? defaultHole }

    /// Whether an avatar of this diameter gets a decoration at all.
    public static func shows(avatarSize: Double) -> Bool { avatarSize >= minimumSize }

    /// The side of the image: it is centred on the avatar, and the hole of its ring is as big as the shrunk photo.
    public static func side(avatarSize: Double, id: String) -> Double { avatarSize * photoShare / hole(of: id) }

    /// The big image for a photo that large, else the small one.
    public static func usesBigImage(avatarSize: Double) -> Bool { avatarSize * photoShare / defaultHole >= bigFrom }

    /// How far the status dot moves in from the box's corner to sit on the photo's corner (the web's rule).
    public static func dotInset(avatarSize: Double) -> Double {
        max(0, avatarSize * (1 - photoShare) / 2 - 2)
    }

    /// The server path of an image (`?v=` is the directory's version, so that a changed file is fetched again); nil for
    /// an id outside the fifteen.
    public static func imagePath(id: String, big: Bool, version: String) -> String? {
        guard isKnown(id) else { return nil }
        let allowed = CharacterSet.urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&=+#"))
        let v = version.addingPercentEncoding(withAllowedCharacters: allowed) ?? version
        return "/api/chat/decorations/images/\(id)\(big ? "" : "-small").webp?v=\(v)"
    }

    /// The address to look up for a mail, or nil when none must be. A sender can be spoofed, so a decoration shows only
    /// for a mail the app knows is not junk (`junk`) and whose authentication it knows passed (`authenticated == true`):
    /// a failure and an unknown result (no `Authentication-Results`, or a screen that does not carry it) both give nil.
    public static func mailAddress(_ address: String?, junk: Bool, authenticated: Bool?) -> String? {
        guard !junk, authenticated == true, let address, !address.trimmingCharacters(in: .whitespaces).isEmpty
        else { return nil }
        return address
    }
}

/// Who wears which decoration, from `GET /api/chat/decorations/directory`: by member, and by the mail address an admin
/// gave them.
public struct DecorationDirectory: Equatable, Sendable {
    /// The version of the images (their URLs carry it); nil when there is no directory (feature off, not loaded).
    public var version: String?
    public private(set) var byUser: [String: String]
    public private(set) var byAddress: [String: String]

    public static let empty = DecorationDirectory(version: nil, entries: [])

    public struct Entry: Equatable, Sendable {
        public var userId: String
        public var address: String?
        public var decoration: String

        public init(userId: String, address: String? = nil, decoration: String) {
            self.userId = userId
            self.address = address
            self.decoration = decoration
        }
    }

    /// An entry with an id outside the fifteen is left out. Without a version nothing is drawn (no image URL).
    public init(version: String?, entries: [Entry]) {
        self.version = version
        var users: [String: String] = [:]
        var addresses: [String: String] = [:]
        for entry in entries where ChatDecorations.isKnown(entry.decoration) {
            users[entry.userId] = entry.decoration
            if let key = entry.address.flatMap(Self.key) { addresses[key] = entry.decoration }
        }
        byUser = users
        byAddress = addresses
    }

    /// The comparable form of an address: trimmed, lower case; nil when empty.
    public static func key(_ address: String) -> String? {
        let key = address.trimmingCharacters(in: .whitespaces).lowercased()
        return key.isEmpty ? nil : key
    }

    /// The decoration of a member (by id), else of the person behind a mail address; nil for none.
    public func id(userId: String?, address: String? = nil) -> String? {
        guard version != nil else { return nil }
        if let userId { return byUser[userId] }
        if let address, let key = Self.key(address) { return byAddress[key] }
        return nil
    }

    /// Reads the server's answer; anything unreadable is the empty directory (nothing drawn, no error).
    public static func parse(_ data: Data) -> DecorationDirectory {
        struct Body: Decodable {
            var version: String?
            var entries: [Row]?
        }
        struct Row: Decodable {
            var userId: String?
            var address: String?
            var decoration: String?
            init(from decoder: any Decoder) throws {
                let c = try? decoder.container(keyedBy: Keys.self)
                userId = (try? c?.decodeIfPresent(String.self, forKey: .userId)) ?? nil
                address = (try? c?.decodeIfPresent(String.self, forKey: .address)) ?? nil
                decoration = (try? c?.decodeIfPresent(String.self, forKey: .decoration)) ?? nil
            }
            enum Keys: String, CodingKey { case userId, address, decoration }
        }
        guard let body = try? JSONDecoder().decode(Body.self, from: data), let version = body.version, !version.isEmpty
        else { return .empty }
        let entries = (body.entries ?? []).compactMap { row -> Entry? in
            guard let userId = row.userId, let decoration = row.decoration else { return nil }
            return Entry(userId: userId, address: row.address, decoration: decoration)
        }
        return DecorationDirectory(version: version, entries: entries)
    }
}
