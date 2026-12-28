import Foundation

// Replies (specs/api/chat.md#replies): `replyTo` of chat.send names the message answered, and `ChatMessage.replyTo` says
// what it is now. Older apps wrote the quote in the text (`> Name: first line`, a blank line, the answer): it is read
// like a reply (packages/contract/src/chatReply.ts).

/// The message another one answers, as it is now: read from the original at each answer, so an edit or a deletion of it
/// shows. `excerpt` is empty when it has no text (`attachment` then says what to name) and always once it is deleted.
public struct ChatReplyTo: Codable, Equatable, Sendable {
    public enum Attachment: String, Codable, Sendable { case file, voice }

    public var id: String
    /// Opens it in its place (`chat.messages?around=`).
    public var seq: String
    public var authorId: String?
    public var authorName: String
    public var botId: String?
    public var excerpt: String
    public var attachment: Attachment?
    public var deleted: Bool

    public init(
        id: String, seq: String, authorId: String? = nil, authorName: String, botId: String? = nil, excerpt: String,
        attachment: Attachment? = nil, deleted: Bool = false
    ) {
        self.id = id
        self.seq = seq
        self.authorId = authorId
        self.authorName = authorName
        self.botId = botId
        self.excerpt = excerpt
        self.attachment = attachment
        self.deleted = deleted
    }

    private enum CodingKeys: String, CodingKey { case id, seq, authorId, authorName, botId, excerpt, attachment, deleted }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        seq = try c.decode(String.self, forKey: .seq)
        authorId = try c.decodeIfPresent(String.self, forKey: .authorId)
        authorName = try c.decodeIfPresent(String.self, forKey: .authorName) ?? ""
        botId = try c.decodeIfPresent(String.self, forKey: .botId)
        excerpt = try c.decodeIfPresent(String.self, forKey: .excerpt) ?? ""
        // A kind of attachment this app does not know is left unnamed, never an error.
        attachment = (try? c.decodeIfPresent(Attachment.self, forKey: .attachment)) ?? nil
        deleted = try c.decodeIfPresent(Bool.self, forKey: .deleted) ?? false
    }
}

/// What a reply shows of what it answers. `seq` is nil when which message it was is not known (an old quote whose
/// original is not among the messages at hand): it is then shown, without a way to it.
public struct ChatShownReply: Equatable, Sendable {
    public var seq: String?
    public var authorId: String?
    public var authorName: String
    public var botId: String?
    public var excerpt: String
    public var attachment: ChatReplyTo.Attachment?
    public var deleted: Bool

    public init(
        seq: String?, authorId: String?, authorName: String, botId: String? = nil, excerpt: String,
        attachment: ChatReplyTo.Attachment? = nil, deleted: Bool = false
    ) {
        self.seq = seq
        self.authorId = authorId
        self.authorName = authorName
        self.botId = botId
        self.excerpt = excerpt
        self.attachment = attachment
        self.deleted = deleted
    }

    public init(_ reply: ChatReplyTo) {
        self.init(
            seq: reply.seq, authorId: reply.authorId, authorName: reply.authorName, botId: reply.botId,
            excerpt: reply.excerpt, attachment: reply.attachment, deleted: reply.deleted)
    }

    /// What is said of the original: its start, or what stands for it when it has no text.
    public var start: String {
        if deleted { return String(localized: "Message supprimé", bundle: .module) }
        if !excerpt.isEmpty { return excerpt }
        switch attachment {
        case .voice: return String(localized: "Message vocal", bundle: .module)
        case .file: return String(localized: "Pièce jointe", bundle: .module)
        case nil: return ""
        }
    }

    /// What VoiceOver reads for a reply line (and nothing else of it): « En réponse à X : start ».
    public var spoken: String { start.isEmpty ? String(localized: "En réponse à \(authorName)", bundle: .module) : String(localized: "En réponse à \(authorName) : \(start)", bundle: .module) }
}

/// The quote an older app put at the start of an answer.
public struct ChatLegacyQuote: Equatable, Sendable {
    public var authorName: String
    public var excerpt: String
    /// What was written in answer.
    public var text: String
    /// The quote as it stands in the text: `prefix + text` is the whole of it.
    public var prefix: String

    /// The longest start of a quoted text, as the older apps cut it.
    static let cut = 120

    /// Cut in UTF-16 units, as the contract counts: a long line with emojis is otherwise not recognised.
    static func shortened(_ line: String) -> String {
        line.utf16.count > cut ? String(decoding: line.utf16.prefix(cut), as: UTF16.self) + "…" : line
    }

    /// The quote a text starts with and what follows it; nil: an ordinary text (`^> ([^\n]{1,200}?): ([^\n]*)\n[ \t]*\n\s*`).
    public static func split(_ text: String) -> ChatLegacyQuote? {
        // Nearly every message is no quote: said without reading it (this runs for each row that is drawn).
        guard text.unicodeScalars.starts(with: "> ".unicodeScalars) else { return nil }
        let scalars = Array(text.unicodeScalars)
        guard scalars.count > 2 else { return nil }
        let lineEnd = scalars[2...].firstIndex(of: "\n") ?? scalars.count
        // The author is the shortest start of the line that is followed by ": ".
        var colon: Int?
        var i = 3
        while i + 1 < lineEnd, i - 2 <= 200 {
            if scalars[i] == ":" && scalars[i + 1] == " " {
                colon = i
                break
            }
            i += 1
        }
        guard let colon, lineEnd < scalars.count else { return nil }
        // A blank line (spaces and tabs only) must follow the quoted line.
        var j = lineEnd + 1
        while j < scalars.count, scalars[j] == " " || scalars[j] == "\t" { j += 1 }
        guard j < scalars.count, scalars[j] == "\n" else { return nil }
        j += 1
        while j < scalars.count, scalars[j].properties.isWhitespace { j += 1 }
        guard j < scalars.count else { return nil }
        func string(_ range: Range<Int>) -> String {
            var view = String.UnicodeScalarView()
            view.append(contentsOf: scalars[range])
            return String(view)
        }
        return ChatLegacyQuote(
            authorName: string(2..<colon),
            excerpt: string((colon + 2)..<lineEnd).trimmingCharacters(in: .whitespacesAndNewlines),
            text: string(j..<scalars.count), prefix: string(0..<j))
    }

    /// Whether this quote was made from `message`: same author, same first line, cut as it was.
    public func isQuoteOf(_ message: ChatMessage) -> Bool {
        guard message.authorName == authorName else { return false }
        let first = message.text.split(separator: "\n", omittingEmptySubsequences: false)
            .first { !$0.trimmingCharacters(in: .whitespaces).isEmpty }.map(String.init) ?? ""
        let short = Self.shortened(first)
        return short.trimmingCharacters(in: .whitespacesAndNewlines) == excerpt
    }

    /// The quote an app that knows nothing of `replyTo` is sent: `> Name: first line`, a blank line, then the answer.
    public static func written(for original: ChatShownReply, text: String) -> String {
        let flat = original.excerpt.split(separator: "\n", omittingEmptySubsequences: true).first.map(String.init) ?? ""
        let line = shortened(flat)
        return "> \(original.authorName): \(line)\n\n\(text)"
    }
}

extension ChatMessage {
    /// The quote an older app wrote at the start of the text of a person's message (nil for a reply, a webhook, a bot, a
    /// deleted message). The screens of a posts channel do not ask: there `>` is Markdown.
    public var legacyQuote: ChatLegacyQuote? {
        replyTo != nil || webhook || botId != nil || isDeleted ? nil : ChatLegacyQuote.split(text)
    }

    /// What a reply to this message shows of it, before the server says so: for the bar above the field, and for old
    /// quotes whose original is at hand.
    public var shownAsOriginal: ChatShownReply {
        var text = (legacyQuote?.text ?? self.text)
        for gif in gifs { text = text.replacingOccurrences(of: gif.url, with: "") }
        text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var excerpt = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        if excerpt.isEmpty { excerpt = gifs.isEmpty ? (card?.title ?? "") : "GIF" }
        if excerpt.count > ChatReplies.excerptLimit { excerpt = String(excerpt.prefix(ChatReplies.excerptLimit - 1)) + "…" }
        let file = attachments.first
        return ChatShownReply(
            seq: seq, authorId: authorId, authorName: authorName, botId: botId, excerpt: isDeleted ? "" : excerpt,
            attachment: isDeleted || !excerpt.isEmpty || file == nil ? nil : (file?.voice != nil ? .voice : .file),
            deleted: isDeleted)
    }
}

public enum ChatReplies {
    /// The longest excerpt the server gives (`ChatLastMessage.excerpt`).
    public static let excerptLimit = 140

    /// What `message` answers: nil for an ordinary message. An old quote is looked for among `messages` read before it;
    /// not there, it is shown as it was written, without a way to it. `members` tell whose the quoted name is.
    public static func shown(for message: ChatMessage, among messages: [ChatMessage], members: [ChatMember]) -> ChatShownReply? {
        if message.isDeleted { return nil }
        if let reply = message.replyTo { return ChatShownReply(reply) }
        guard let quote = message.legacyQuote else { return nil }
        if let original = messages.last(where: { $0.order < message.order && !$0.isDeleted && quote.isQuoteOf($0) }) {
            return original.shownAsOriginal
        }
        let author = members.first { ($0.displayName ?? $0.username) == quote.authorName }
        return ChatShownReply(seq: nil, authorId: author?.id, authorName: quote.authorName, excerpt: quote.excerpt)
    }

    /// `messages` with `quote` put as the `replyTo` of every one that answers `quote.id`: the original was edited or
    /// deleted (the `quote` of its `edit` or `delete` event). The replies themselves get no event.
    public static func applying(_ quote: ChatReplyTo, to messages: [ChatMessage]) -> [ChatMessage] {
        messages.map { message in
            guard message.replyTo?.id == quote.id, message.replyTo != quote else { return message }
            var next = message
            next.replyTo = quote
            return next
        }
    }

    /// The text of a message as drawn: without the old quote it starts with.
    public static func shownText(of message: ChatMessage) -> ChatMessage {
        guard let quote = message.legacyQuote else { return message }
        var next = message
        next.text = quote.text
        return next
    }
}
