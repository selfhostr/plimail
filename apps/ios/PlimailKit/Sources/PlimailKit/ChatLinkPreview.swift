import Foundation

// The cards of the links of a message (specs/api/chat.md#link-previews): what a page says about itself, written by a
// stranger, so shown as plain text; its picture comes from this instance only. Everything that decides what is shown is
// here, for the Linux tests: a malformed entry is dropped (no card, no error), the picture's place is known before it loads.

public struct ChatLinkPreview: Codable, Equatable, Sendable, Identifiable {
    public struct Image: Codable, Equatable, Sendable {
        /// The path of `chat.previewImage` on this instance, never an address.
        public var src: String
        public var width: Int
        public var height: Int
        /// Across the card (a video, or a wide picture), else a small thumbnail.
        public var large: Bool

        public init(src: String, width: Int, height: Int, large: Bool) {
            self.src = src
            self.width = width
            self.height = height
            self.large = large
        }
    }

    public var id: String
    /// What the card opens: http or https.
    public var url: String
    public var siteName: String
    public var title: String
    public var description: String?
    public var video: Bool
    public var image: Image?

    public init(
        id: String, url: String, siteName: String = "", title: String, description: String? = nil, video: Bool = false,
        image: Image? = nil
    ) {
        self.id = id
        self.url = url
        self.siteName = siteName
        self.title = title
        self.description = description
        self.video = video
        self.image = image
    }

    private enum CodingKeys: String, CodingKey { case id, url, siteName, title, description, video, image }

    /// Throws for an entry that cannot be shown: the message then simply has one card fewer.
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let id = try c.decode(String.self, forKey: .id)
        let url = try c.decode(String.self, forKey: .url)
        let title = try c.decode(String.self, forKey: .title).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty, !title.isEmpty, Self.opens(url) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "unusable preview"))
        }
        self.id = id
        self.url = url
        self.title = title
        siteName = ((try? c.decodeIfPresent(String.self, forKey: .siteName)) ?? nil)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let text = ((try? c.decodeIfPresent(String.self, forKey: .description)) ?? nil)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        description = (text?.isEmpty ?? true) ? nil : text
        video = ((try? c.decodeIfPresent(Bool.self, forKey: .video)) ?? nil) ?? false
        // A picture that is not usable leaves a card without one.
        let picture = (try? c.decodeIfPresent(Image.self, forKey: .image)) ?? nil
        image = picture.flatMap { Self.isOwnPath($0.src) && $0.width > 0 && $0.height > 0 ? $0 : nil }
    }

    /// Only http and https open, as the app opens its other links.
    static func opens(_ url: String) -> Bool {
        guard url.count <= 2000, let parsed = URL(string: url), let scheme = parsed.scheme?.lowercased(),
            scheme == "http" || scheme == "https", let host = parsed.host, !host.isEmpty
        else { return false }
        return true
    }

    /// A path on this instance: it starts with one slash and names no host.
    static func isOwnPath(_ path: String) -> Bool {
        path.hasPrefix("/") && !path.hasPrefix("//") && !path.contains("://") && !path.contains("\\")
    }

    /// The address the card opens.
    public var link: URL? { URL(string: url) }

    /// Where the card goes, always shown: the site's name is written by the page, which may take another's.
    public var place: String {
        let host = link?.host()?.lowercased() ?? ""
        let bare = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        return siteName.isEmpty || siteName.lowercased() == bare || siteName.lowercased() == host ? bare : "\(siteName) · \(bare)"
    }

    /// What a screen reader says for the whole card: where it goes and the title.
    public var spoken: String { "\(place), \(title)" }

    public var removeLabel: String { String(localized: "Retirer l’aperçu de \(title)", bundle: .module) }
}

/// How a card is drawn, decided from the data: the picture's place is fixed by its size, so nothing jumps when it loads.
public enum ChatLinkPreviewLayout: Equatable, Sendable {
    /// No picture (none, unusable, or one that failed to load).
    case textOnly
    /// A picture across the card at this width/height ratio; a video is cropped to 16:9 and gets a play mark.
    case large(aspect: Double, video: Bool)
    /// A small picture beside the text.
    case thumbnail

    public static let thumbnailSide = 72.0
    /// The ratios a card's picture may take: a very tall or very wide one is cropped into this range.
    public static let aspects = 0.5...2.5

    public static func make(_ preview: ChatLinkPreview, imageFailed: Bool = false) -> Self {
        guard let image = preview.image, !imageFailed else { return .textOnly }
        guard image.large else { return .thumbnail }
        if preview.video { return .large(aspect: 16.0 / 9.0, video: true) }
        let ratio = Double(image.width) / Double(image.height)
        return .large(aspect: min(max(ratio, aspects.lowerBound), aspects.upperBound), video: false)
    }
}

extension ChatMessage {
    /// Whether the user may take the cards off this message: its author only (never a bot's, a webhook's or a deleted one).
    public func canRemovePreviews(by userId: String?) -> Bool {
        !previews.isEmpty && !isDeleted && !webhook && botId == nil && authorId != nil && authorId == userId
    }
}

/// An array whose bad entries are dropped instead of failing the whole message.
struct LossyArray<Element: Decodable>: Decodable {
    var elements: [Element]

    private struct Entry: Decodable {
        var value: Element?
        init(from decoder: any Decoder) { value = try? Element(from: decoder) }
    }

    init(from decoder: any Decoder) throws {
        var container = try decoder.unkeyedContainer()
        var found: [Element] = []
        while !container.isAtEnd {
            if let value = try container.decode(Entry.self).value { found.append(value) }
        }
        elements = found
    }
}
