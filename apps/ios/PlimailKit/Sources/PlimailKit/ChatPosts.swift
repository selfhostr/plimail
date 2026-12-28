import Foundation

// Posts channels (specs/api/chat.md#posts-channels): the rows of the list, the open post, and every rule the screens
// follow, here so that Linux tests cover them. The wording and the mark rules are the web's (Posts.tsx, postMark.ts).

/// The state of a webhook's post (its card's `status`).
public enum ChatPostStatus: String, Codable, Equatable, Sendable {
    case ok, warn, bad

    /// What a screen reader says in place of the colour (the web's `tc.status`).
    public var words: String {
        switch self {
        case .ok: "OK"
        case .warn: String(localized: "Attention", bundle: .module)
        case .bad: String(localized: "Échec", bundle: .module)
        }
    }
}

/// A row of `chat.posts`. Every field after `webhookId` may be missing on an older server: the name then falls back to
/// `title`, then `excerpt`.
public struct ChatPostSummary: Decodable, Equatable, Sendable, Identifiable {
    public var id: String
    public var title: String?
    public var authorId: String?
    public var authorName: String
    public var createdAt: Date
    public var lastActivityAt: Date
    /// `lastActivityAt` as the server wrote it: what `before` takes to read the next page, with no rounding.
    public var cursor: String
    public var replyCount: Int
    public var excerpt: String
    public var deleted: Bool
    public var webhookId: String?
    public var heading: String?
    public var preview: String?
    public var status: ChatPostStatus?

    public init(
        id: String, title: String? = nil, authorId: String? = nil, authorName: String, createdAt: Date,
        lastActivityAt: Date, cursor: String = "", replyCount: Int = 0, excerpt: String = "", deleted: Bool = false,
        webhookId: String? = nil, heading: String? = nil, preview: String? = nil, status: ChatPostStatus? = nil
    ) {
        self.id = id
        self.title = title
        self.authorId = authorId
        self.authorName = authorName
        self.createdAt = createdAt
        self.lastActivityAt = lastActivityAt
        self.cursor = cursor
        self.replyCount = replyCount
        self.excerpt = excerpt
        self.deleted = deleted
        self.webhookId = webhookId
        self.heading = heading
        self.preview = preview
        self.status = status
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, authorId, authorName, createdAt, lastActivityAt, replyCount, excerpt, deleted, webhookId
        case heading, preview, status
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decodeIfPresent(String.self, forKey: .title)
        authorId = try c.decodeIfPresent(String.self, forKey: .authorId)
        authorName = try c.decode(String.self, forKey: .authorName)
        createdAt = try c.decode(Date.self, forKey: .createdAt)
        lastActivityAt = try c.decode(Date.self, forKey: .lastActivityAt)
        cursor = try c.decode(String.self, forKey: .lastActivityAt)
        replyCount = try c.decodeIfPresent(Int.self, forKey: .replyCount) ?? 0
        excerpt = try c.decodeIfPresent(String.self, forKey: .excerpt) ?? ""
        deleted = try c.decodeIfPresent(Bool.self, forKey: .deleted) ?? false
        webhookId = try c.decodeIfPresent(String.self, forKey: .webhookId)
        heading = try c.decodeIfPresent(String.self, forKey: .heading)
        preview = try c.decodeIfPresent(String.self, forKey: .preview)
        // An unknown state is no state: the row simply has no dot.
        status = (try? c.decodeIfPresent(String.self, forKey: .status)).flatMap(ChatPostStatus.init(rawValue:))
    }

    /// What names the post: the server's heading (plain already), else (an older server) the title or the start of the text,
    /// which may carry Markdown marks and go through the chat's plain-text rule, as the preview does.
    public var name: String {
        if let heading, !heading.isEmpty { return heading }
        for candidate in [title, excerpt] {
            if let candidate {
                let plain = ChatMarkdown.plainText(candidate)
                if !plain.isEmpty { return plain }
            }
        }
        return ChatPostWords.noTitle
    }

    /// The grey line under the name: « Author : preview », or the author alone; a deleted post has none. The preview is
    /// plain text by contract, but a line that still carries marks (`**Déploiement** terminé`) is shown without them.
    public var previewLine: String {
        if deleted { return "" }
        let text = ChatMarkdown.plainText(preview ?? "")
        return text.isEmpty ? authorName : "\(authorName) : \(text)"
    }

    /// The mark before the name and the name without the emoji it began with. Nothing for a deleted post.
    public var mark: (mark: ChatPostMark?, title: String) {
        ChatPostMark.split(name: name, status: status)
    }

    /// What a screen reader hears for the whole row: the name, who, how it stands, the replies (never the colour alone).
    public func spoken(time: String) -> String {
        [
            deleted ? ChatPostWords.deleted : name, authorName, status?.words,
            replyCount > 0 ? ChatPostWords.replies(replyCount) : nil, time,
        ]
        .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
    }
}

/// `chat.posts`: a page of the list, newest activity first.
public struct ChatPostsPage: Decodable, Equatable, Sendable {
    public var posts: [ChatPostSummary]
    public var hasMore: Bool

    public init(posts: [ChatPostSummary], hasMore: Bool) {
        self.posts = posts
        self.hasMore = hasMore
    }
}

/// `chat.post`: one post with its replies, oldest first.
public struct ChatPostDetail: Decodable, Equatable, Sendable {
    public var post: ChatMessage
    public var replies: [ChatMessage]
    public var heading: String?
    /// Where `post.text` goes on when the heading is its first line (UTF-16 units, as the server counts), else 0.
    public var bodyStart: Int?

    public init(post: ChatMessage, replies: [ChatMessage], heading: String? = nil, bodyStart: Int? = nil) {
        self.post = post
        self.replies = replies
        self.heading = heading
        self.bodyStart = bodyStart
    }

    /// The title of the open post: the heading, else the title as written, else « Sans titre ».
    public var title: String {
        if let heading, !heading.isEmpty { return heading }
        if let title = post.title {
            let plain = ChatMarkdown.plainText(title)
            if !plain.isEmpty { return plain }
        }
        return ChatPostWords.noTitle
    }

    /// The state of a webhook's post, from its card.
    public var status: ChatPostStatus? { post.card?.status.flatMap(ChatPostStatus.init(rawValue:)) }

    /// The post as the body shows it: without the heading line it began with, and the card without the title the
    /// heading already says.
    public var shownPost: ChatMessage {
        var shown = post
        shown.text = ChatPostBody.text(post.text, bodyStart: bodyStart ?? 0)
        if let card = shown.card, let cardTitle = card.title, cardTitle == title || cardTitle == heading {
            shown.card?.title = nil
        }
        return shown
    }

    public var liveReplies: Int { replies.filter { !$0.isDeleted }.count }
}

public enum ChatPostWords {
    public static let noTitle = String(localized: "Sans titre", bundle: .module)
    public static let deleted = String(localized: "Message supprimé", bundle: .module)
    public static let none = String(localized: "Aucun post pour le moment.", bundle: .module)
    public static let more = String(localized: "Posts plus anciens", bundle: .module)
    public static let titleField = String(localized: "Titre", bundle: .module)
    public static let publish = String(localized: "Publier", bundle: .module)
    public static let loadError = String(localized: "Impossible de charger les messages.", bundle: .module)
    public static let titleRequired = String(localized: "Donnez un titre au post.", bundle: .module)
    public static let bodyRequired = String(localized: "Écrivez le texte du post.", bundle: .module)
    public static let failed = String(localized: "Le post n’a pas pu être publié.", bundle: .module)
    public static let deletePost = String(localized: "Supprimer le post", bundle: .module)
    public static let deleteReply = String(localized: "Supprimer la réponse", bundle: .module)

    public static func replies(_ n: Int) -> String { n == 0 ? String(localized: "Aucune réponse", bundle: .module) : String(localized: "\(n) réponses", bundle: .module) }
    public static func composer(_ name: String) -> String { String(localized: "Écrire un post dans \(name)", bundle: .module) }
}

/// The mark that may open a post's name: the webhook's state, or the emoji the title starts with. Nothing else takes its
/// place: a post with neither has no mark and no empty room for one (web: postMark.ts).
public enum ChatPostMark: Equatable, Sendable {
    /// A coloured dot: a webhook's state, or a coloured circle the title started with.
    case dot(status: ChatPostStatus, fromEmoji: Bool)
    /// Any other emoji the title started with.
    case emoji(String)

    private static let circles: [Character: ChatPostStatus] = ["🔴": .bad, "🟠": .warn, "🟡": .warn, "🟢": .ok]

    /// An emoji however composed (a flag, a family, a skin tone): a digit or « # » is not one.
    static func isEmoji(_ grapheme: Character) -> Bool {
        grapheme.unicodeScalars.contains {
            $0.properties.isEmojiPresentation || $0.value == 0xFE0F || (0x1F1E6...0x1F1FF).contains($0.value)
        }
    }

    /// The name of a post split into its mark and the title that goes after it. A webhook's state wins over an emoji
    /// (which is left out of the title all the same). A title made of an emoji only stays as it is, with no mark of its own.
    public static func split(name: String, status: ChatPostStatus?) -> (mark: ChatPostMark?, title: String) {
        guard let first = name.first, isEmoji(first) else {
            return (status.map { .dot(status: $0, fromEmoji: false) }, name)
        }
        let rest = String(name.dropFirst().drop(while: { $0.isWhitespace }))
        if rest.isEmpty { return (status.map { .dot(status: $0, fromEmoji: false) }, name) }
        if let status { return (.dot(status: status, fromEmoji: false), rest) }
        if let circle = circles[first] { return (.dot(status: circle, fromEmoji: true), rest) }
        return (.emoji(String(first)), rest)
    }
}

public enum ChatPostBody {
    /// What comes first in `text` once its blank lead is left out: the length, in UTF-16 units, of the leading blank space up
    /// to and including its last line break, as JavaScript's `/^\s*\n/` matches it (0 when there is none).
    static func blankLeadLength(_ rest: String) -> Int {
        var lastBreak: String.Index?
        var index = rest.startIndex
        while index < rest.endIndex, rest[index].isWhitespace {
            if rest[index].isNewline { lastBreak = index }
            index = rest.index(after: index)
        }
        guard let lastBreak else { return 0 }
        return rest[...lastBreak].utf16.count
    }

    /// `rest` without its blank lead.
    static func dropBlankLead(_ rest: String) -> String {
        let n = blankLeadLength(rest)
        return n == 0 ? rest : String(decoding: Array(rest.utf16).dropFirst(n), as: UTF16.self)
    }

    /// The text cut at `bodyStart` (UTF-16 units, as the server counts): the heading line with its blank lead, and the rest.
    static func split(_ text: String, bodyStart: Int) -> (lead: String, rest: String) {
        guard bodyStart > 0 else { return ("", text) }
        let units = Array(text.utf16)
        guard bodyStart < units.count else { return (text, "") }
        let head = String(decoding: units[..<bodyStart], as: UTF16.self)
        let after = String(decoding: units[bodyStart...], as: UTF16.self)
        let n = blankLeadLength(after)
        let blank = String(decoding: Array(after.utf16)[..<n], as: UTF16.self)
        return (head + blank, dropBlankLead(after))
    }

    /// `text` from `bodyStart`, without the blank line that follows the heading.
    public static func text(_ text: String, bodyStart: Int) -> String { split(text, bodyStart: bodyStart).rest }
}

/// One day of the list: the posts whose last activity fell on it, in the order they come.
public struct ChatPostDay: Equatable, Sendable, Identifiable {
    public var date: Date
    public var posts: [ChatPostSummary]
    public var id: Date { date }
}

public enum ChatPostList {
    /// The posts grouped by the day of their last activity.
    public static func days(_ posts: [ChatPostSummary], calendar: Calendar = .current) -> [ChatPostDay] {
        var days: [ChatPostDay] = []
        for post in posts {
            let day = calendar.startOfDay(for: post.lastActivityAt)
            if let index = days.firstIndex(where: { $0.date == day }) {
                days[index].posts.append(post)
            } else {
                days.append(ChatPostDay(date: day, posts: [post]))
            }
        }
        return days
    }

    /// The same days turned like messages: the oldest day first and, in a day, the oldest post first, so that the newest
    /// post is the last row, next to the field. The list itself (the server's order) is not changed.
    public static func chronological(_ posts: [ChatPostSummary], calendar: Calendar = .current) -> [ChatPostDay] {
        days(posts, calendar: calendar).reversed().map { ChatPostDay(date: $0.date, posts: $0.posts.reversed()) }
    }

    /// Where the list shows when it comes on the screen.
    public enum Opening: Equatable, Sendable {
        /// The newest post, whole, at the bottom.
        case newest(String)
        /// Back from an open post: this post at the top, as it was.
        case back(String)
    }

    /// Entering the channel shows its newest post. `saved` is what `position` kept when a post opened over the list: only
    /// then, and while that post is still in the list, the user finds the place again. Nil: there is no post yet.
    public static func opening(saved: String?, in posts: [ChatPostSummary]) -> Opening? {
        if let saved, posts.contains(where: { $0.id == saved }) { return .back(saved) }
        return posts.first.map { .newest($0.id) }
    }

    /// What to keep while a post is open over the list: nothing when the newest post was on the screen or when the open
    /// post was just published here (the list then shows it), else the post at the top.
    public static func position(top: String?, newestVisible: Bool, published: Bool = false) -> String? {
        newestVisible || published ? nil : top
    }

    /// Whether the list goes down to its newest post when that post changes: the first posts to come (`before` nil), the
    /// end of the list was in view, or the post is one the user has just published.
    public static func follows(before: String?, newest: ChatPostSummary?, atNewest: Bool, me: String?) -> Bool {
        guard newest != nil else { return false }
        return before == nil || atNewest || isJustPublished(newest, by: me)
    }

    /// Whether the channel may be marked read up to its last message. With a post open over the list only that post and its
    /// replies are in view: not while a message of somebody else about another post waits after the read mark.
    public static func mayMarkRead(
        _ messages: [ChatMessage], after lastReadSeq: String, openPost: String?, me: String?
    ) -> Bool {
        guard let openPost else { return true }
        // Nothing read of the channel: what waits in it is not known.
        if messages.isEmpty { return false }
        return !messages.contains { message in
            ChatThread.isAfter(message.seq, lastReadSeq) && !message.isDeleted
                && message.id != openPost && message.parentId != openPost
                && (message.webhook || message.authorId != me)
        }
    }

    /// Whether the end of the list is on the screen, or so near (`slack` points, about one row) that a new post may bring
    /// the list down to it. `visibleBottom` is the lower edge of the screen in the list's own coordinates.
    public static func isAtNewest(contentHeight: Double, visibleBottom: Double, slack: Double = 90) -> Bool {
        contentHeight - visibleBottom <= slack
    }

    /// The post at the end of the list is one the user has just published (not an older one that a reply moved there).
    public static func isJustPublished(_ newest: ChatPostSummary?, by me: String?) -> Bool {
        guard let newest, let me, newest.webhookId == nil, newest.authorId == me else { return false }
        return newest.replyCount == 0
    }

    private static func order(_ a: ChatPostSummary, _ b: ChatPostSummary) -> Bool {
        a.lastActivityAt != b.lastActivityAt ? a.lastActivityAt > b.lastActivityAt : a.id > b.id
    }

    /// The next (older) page added to the list, without doubles.
    public static func appended(_ list: [ChatPostSummary], page: [ChatPostSummary]) -> [ChatPostSummary] {
        var byId: [String: ChatPostSummary] = [:]
        for post in list + page { byId[post.id] = post }
        return byId.values.sorted(by: order)
    }

    /// The first page read again over a list that may hold older pages: what the page says replaces what the list had in
    /// its range (a post deleted meanwhile leaves), the older pages stay.
    public static func refreshed(_ list: [ChatPostSummary], firstPage: ChatPostsPage) -> [ChatPostSummary] {
        guard firstPage.hasMore, let oldest = firstPage.posts.last else { return firstPage.posts.sorted(by: order) }
        let ids = Set(firstPage.posts.map(\.id))
        let older = list.filter { !ids.contains($0.id) && $0.lastActivityAt < oldest.lastActivityAt }
        return (firstPage.posts + older).sorted(by: order)
    }

    /// Whether the list has to be read again for this message of the channel, and which open post.
    public static func affected(by message: ChatMessage) -> (postId: String, isReply: Bool) {
        (message.parentId ?? message.id, message.parentId != nil)
    }
}

/// What the composer of a posts channel checks before « Publier » (the web's `submit`).
public enum ChatPostDraft {
    public static let titleLimit = 200

    /// The message to show, nil when the post can go.
    public static func problem(title: String, text: String, hasFiles: Bool) -> String? {
        if title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return ChatPostWords.titleRequired }
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !hasFiles { return ChatPostWords.bodyRequired }
        return nil
    }

    /// The title as sent: trimmed, at most 200 characters.
    public static func sent(title: String) -> String {
        String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(titleLimit))
    }

    /// The title field shows once the user is in the field or has written something (the web's `withTitle`).
    public static func showsTitle(inside: Bool, title: String, text: String, hasFiles: Bool) -> Bool {
        inside || !title.isEmpty || !text.isEmpty || hasFiles
    }
}

extension ChatDeleteRights {
    /// The confirmation for a row of the list: as for the post's message.
    public static func prompt(
        forPost post: ChatPostSummary, in conversation: ChatConversation, userId: String?, isAdmin: Bool,
        mineWebhooks: Set<String>
    ) -> ChatDeletePrompt? {
        let message = ChatMessage(
            id: post.id, seq: "0", conversationId: conversation.id, authorId: post.authorId, authorName: post.authorName,
            webhook: post.webhookId != nil, text: "", createdAt: post.createdAt, deletedAt: post.deleted ? post.lastActivityAt : nil,
            webhookId: post.webhookId)
        return prompt(
            for: message, in: conversation, userId: userId, isAdmin: isAdmin, mineWebhooks: mineWebhooks,
            loadedReplies: post.replyCount)
    }
}
