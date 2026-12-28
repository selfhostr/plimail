public import Foundation

// The reading and writing side of mail: one message, its body, and what the composer sends.

public struct MailAddress: Sendable, Hashable, Codable {
    public var name: String
    public var email: String

    public init(name: String = "", email: String) {
        self.name = name
        self.email = email
    }

    /// The name when there is one, else the address.
    public var label: String { name.trimmingCharacters(in: .whitespaces).nilIfEmpty ?? email }
}

/// Another address of a mail account (`AccountAlias`).
public struct SenderAlias: Sendable, Hashable, Codable, Identifiable {
    public var id: String
    public var name: String
    public var email: String
    /// The alias's own signature (HTML); nil: it inherits the account's.
    public var signature: String?

    public init(id: String, name: String, email: String, signature: String? = nil) {
        self.id = id
        self.name = name
        self.email = email
        self.signature = signature
    }
}

/// An address the composer can send from: an account's own, or one of its aliases.
public struct SenderIdentity: Sendable, Hashable, Identifiable {
    public var accountId: String
    public var aliasId: String?
    public var name: String
    public var email: String

    public var id: String { aliasId.map { "\(accountId)/\($0)" } ?? accountId }

    public init(accountId: String, aliasId: String? = nil, name: String, email: String) {
        self.accountId = accountId
        self.aliasId = aliasId
        self.name = name
        self.email = email
    }

    /// Every account's own address, then its aliases, in the order of `accounts`.
    public static func all(_ accounts: [MailAccount]) -> [SenderIdentity] {
        accounts.flatMap { account in
            [SenderIdentity(accountId: account.id, name: account.senderName ?? account.name, email: account.email)]
                + account.aliases.map {
                    SenderIdentity(accountId: account.id, aliasId: $0.id, name: $0.name, email: $0.email)
                }
        }
    }
}

/// A label of the user (`MailLabel`): put on messages, kept by the server as an IMAP keyword.
public struct MailLabel: Sendable, Hashable, Codable, Identifiable {
    public var id: String
    public var name: String
    /// `#rrggbb`.
    public var color: String

    public init(id: String, name: String, color: String) {
        self.id = id
        self.name = name
        self.color = color
    }
}

/// What `mail.unsubscribe` did.
public enum UnsubscribeOutcome: Sendable, Equatable {
    /// The server unsubscribed on its own (RFC 8058).
    case oneClick
    /// The sender wants the user to open this page.
    case page(URL)
    /// The sender wants a mail to this address.
    case mailto(String)
    /// The one-click request was due and did not work.
    case failed
    /// The mail has nothing to unsubscribe with.
    case unavailable
}

/// What became of an unsubscription from a message's list (`unsubscribe_state`).
public enum UnsubscribeState: String, Sendable, Hashable, Codable {
    /// Accepted by the sender's server, or said by the person.
    case done
    /// The sender's page or mail was only given: it is finished there.
    case page, mail
    /// The one-click request did not work.
    case failed
    /// Marked by an earlier server, which did not tell these apart.
    case unknown
}

/// The headers of one message (`MessageDetail`).
public struct MessageDetail: Sendable, Hashable, Codable, Identifiable {
    public var id: String
    public var accountId: String
    public var accountEmail: String
    /// The IMAP path of the folder that holds it.
    public var folder: String
    /// The IMAP uid in `folder` (a draft is replaced by it).
    public var uid: String
    /// The RFC 5322 `Message-ID`, for a reply's `In-Reply-To`.
    public var messageId: String?
    /// The message this one answers (a draft keeps it when resumed).
    public var inReplyTo: String?
    public var references: String?
    public var subject: String?
    public var from: MailAddress?
    public var to: [MailAddress]
    public var cc: [MailAddress]
    public var replyTo: [MailAddress]
    public var date: Date?
    public var isRead: Bool
    public var isStarred: Bool
    /// The ids of its labels.
    public var labels: [String]?
    /// The sender's `List-Unsubscribe` header: set when the mail can be unsubscribed from.
    public var listUnsubscribe: String?
    /// Nil when nothing was tried, or from a server that does not say.
    public var unsubscribeState: UnsubscribeState?
    /// Only when the server says it is done: its date alone once marked a page or a mail that was merely given.
    public var unsubscribed: Bool { unsubscribeState == .done }
    /// The addresses it was delivered to, beside To and Cc: which of the user's addresses receives it.
    public var deliveryAddresses: [String]?
    /// Replied, replied to all, forwarded; nil from a server that does not say.
    public var replyMarks: ReplyMarks?
    /// The key of its conversation (`mail.getThread`); nil from a server that does not say, or for a lone mail.
    public var threadId: String?
    /// As `MessageSummary.senderVerified`; nil from a server that does not say, or in a message kept before it did.
    public var senderVerified: Bool?

    public init(
        id: String, accountId: String, accountEmail: String, folder: String, uid: String = "", messageId: String? = nil,
        inReplyTo: String? = nil, references: String? = nil, subject: String?, from: MailAddress?, to: [MailAddress],
        cc: [MailAddress] = [], replyTo: [MailAddress] = [], date: Date?, isRead: Bool, isStarred: Bool = false,
        labels: [String]? = nil, listUnsubscribe: String? = nil, unsubscribeState: UnsubscribeState? = nil,
        replyMarks: ReplyMarks? = nil
    ) {
        self.replyMarks = replyMarks
        self.labels = labels
        self.listUnsubscribe = listUnsubscribe
        self.unsubscribeState = unsubscribeState
        self.id = id
        self.accountId = accountId
        self.accountEmail = accountEmail
        self.folder = folder
        self.uid = uid
        self.messageId = messageId
        self.inReplyTo = inReplyTo
        self.references = references
        self.subject = subject
        self.from = from
        self.to = to
        self.cc = cc
        self.replyTo = replyTo
        self.date = date
        self.isRead = isRead
        self.isStarred = isStarred
    }
}

public struct Attachment: Sendable, Hashable, Codable, Identifiable {
    /// The MIME part number, which the download takes.
    public var part: String
    public var filename: String
    public var type: String
    public var size: Int

    public var id: String { part }

    public init(part: String, filename: String, type: String, size: Int) {
        self.part = part
        self.filename = filename
        self.type = type
        self.size = size
    }

    /// "PDF", "JPG"...: the extension, else the subtype of the MIME type.
    public var badge: String {
        let ext = (filename as NSString).pathExtension
        let text = ext.isEmpty ? (type.split(separator: "/").last.map(String.init) ?? "") : ext
        return String(text.prefix(4)).uppercased()
    }
}

/// The sanitized body (`MessageBody`): the server has already removed scripts and, unless asked, remote images.
public struct MessageBody: Sendable, Hashable, Codable {
    public var html: String?
    public var text: String?
    /// The email's own dark-scheme CSS, split out of the HTML.
    public var darkCss: String?
    /// The email declares itself light only: it is drawn on a light ground.
    public var lightOnly: Bool
    public var attachments: [Attachment]
    /// Remote images were removed from this answer (the "Images masquées" banner).
    public var remoteImagesBlocked: Bool
    /// The Bcc of a message the user sent or drafted.
    public var bcc: [MailAddress]
    /// An OpenPGP message: the server cannot read it, the app does (PGPCore).
    public var pgp: PGPKind?
    /// The trackers the server kept from the reader; nil in a body this phone kept before it knew them.
    public var trackers: TrackerCount?
    /// The server that received the mail reports a failure for its sender: said in one plain line. Nil or false (a server
    /// before it, a body kept before it): nothing is said.
    public var senderWarning: Bool?

    public init(
        html: String?, text: String?, darkCss: String? = nil, lightOnly: Bool = false, attachments: [Attachment] = [],
        remoteImagesBlocked: Bool = false, bcc: [MailAddress] = [], pgp: PGPKind? = nil, trackers: TrackerCount? = nil,
        senderWarning: Bool? = nil
    ) {
        self.senderWarning = senderWarning
        self.trackers = trackers
        self.bcc = bcc
        self.pgp = pgp
        self.html = html
        self.text = text
        self.darkCss = darkCss
        self.lightOnly = lightOnly
        self.attachments = attachments
        self.remoteImagesBlocked = remoteImagesBlocked
    }
}

extension MessageSummary {
    /// The start of the text a list shows. The server keeps the first line of an OpenPGP message for an encrypted one:
    /// that is said in words.
    public func shownSnippet(inDrafts: Bool = false) -> String? {
        guard let snippet, !snippet.isEmpty else { return nil }
        guard snippet.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("-----BEGIN PGP MESSAGE-----") else { return snippet }
        return (inDrafts ? MailWarning.encryptedDraftPreview : MailWarning.encryptedPreview).text
    }
}

extension MessageBody {
    /// The body as text, to quote in a reply: the text part, else the HTML without its tags.
    public var plainText: String? {
        if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return text }
        guard let html else { return nil }
        var out = html.replacingOccurrences(
            of: "(?s)<(style|script|head)\\b[^>]*>.*?</\\1\\s*>", with: "",
            options: [.regularExpression, .caseInsensitive])
        out = out.replacingOccurrences(of: "<br\\s*/?>", with: "\n", options: [.regularExpression, .caseInsensitive])
        out = out.replacingOccurrences(
            of: "</(p|div|li|tr|h[1-6]|blockquote)\\s*>", with: "\n", options: [.regularExpression, .caseInsensitive])
        out = out.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
        for (entity, character) in [
            ("&nbsp;", " "), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&apos;", "'"), ("&amp;", "&"),
        ] {
            out = out.replacingOccurrences(of: entity, with: character)
        }
        out = out.replacingOccurrences(of: "[ \\t]+\n", with: "\n", options: .regularExpression)
        out = out.replacingOccurrences(of: "\n{3,}", with: "\n\n", options: .regularExpression)
        let trimmed = out.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}

/// What the composer sends (`SendBody`), the body as plain text.
public struct OutgoingMessage: Sendable, Hashable {
    public enum Priority: String, Sendable, Hashable, CaseIterable, Codable {
        case high, normal, low
    }

    public struct File: Sendable, Hashable, Identifiable {
        public var id = UUID()
        public var filename: String
        public var contentType: String
        public var data: Data

        public init(filename: String, contentType: String, data: Data) {
            self.filename = filename
            self.contentType = contentType
            self.data = data
        }
    }

    public var from: SenderIdentity
    public var to: [String]
    public var cc: [String]
    public var bcc: [String]
    public var subject: String
    public var body: String
    /// The original of a reply, as text: the server appends it after the signature.
    public var quotedBody: String?
    public var inReplyTo: String?
    public var references: String?
    public var priority: Priority
    public var readReceipt: Bool
    public var files: [File]
    /// The saved copy this message replaces: deleted by the server once sent, replaced by the next save.
    public var draft: DraftPointer?
    /// The body already ends with the signature (a resumed draft): the server must not add it again.
    public var bodyHasSignature: Bool
    /// Seconds the server holds the message before it leaves, so that "Annuler" can stop it (nil: none).
    public var undoSeconds: Int?
    /// The original of a reply or a forward as HTML, its `cid:` images going with `forwarded` (nil: the text quote).
    public var quotedBodyHtml: String?
    /// Parts of the original the server attaches itself: the files of a forward, the inline images of the quote.
    public var forwarded: [ForwardedPart] = []

    public init(
        from: SenderIdentity, to: [String], cc: [String] = [], bcc: [String] = [], subject: String, body: String,
        quotedBody: String? = nil, inReplyTo: String? = nil, references: String? = nil, priority: Priority = .normal,
        readReceipt: Bool = false, files: [File] = [], draft: DraftPointer? = nil, bodyHasSignature: Bool = false,
        undoSeconds: Int? = nil
    ) {
        self.undoSeconds = undoSeconds
        self.draft = draft
        self.bodyHasSignature = bodyHasSignature
        self.from = from
        self.to = to
        self.cc = cc
        self.bcc = bcc
        self.subject = subject
        self.body = body
        self.quotedBody = quotedBody
        self.inReplyTo = inReplyTo
        self.references = references
        self.priority = priority
        self.readReceipt = readReceipt
        self.files = files
    }
}

/// Where a saved draft is: what the next save replaces and what a send deletes.
public struct DraftPointer: Sendable, Hashable, Codable {
    public var uid: Int
    public var folder: String
    public var accountId: String

    public init(uid: Int, folder: String, accountId: String) {
        self.uid = uid
        self.folder = folder
        self.accountId = accountId
    }
}

public enum SendOutcome: Sendable, Equatable {
    /// Handed to SMTP. `rejected` lists the recipients the server refused.
    case sent(rejected: [String])
    /// Held by the user's undo delay: it leaves at `sendAt` unless cancelled with `pendingId`.
    case held(pendingId: String, sendAt: Date?)
}

/// A part of another message that the server attaches to the one sent (`forwardedAttachments`): a file of a
/// forward, or an inline image of the quote when `contentId` is set (no chip: it cannot be removed alone).
public struct ForwardedPart: Sendable, Hashable, Identifiable, Codable {
    public var messageId: String
    public var part: String
    public var filename: String?
    public var size: Int?
    public var contentId: String?

    public var id: String { "\(messageId)/\(part)" }

    public init(messageId: String, part: String, filename: String? = nil, size: Int? = nil, contentId: String? = nil) {
        self.messageId = messageId
        self.part = part
        self.filename = filename
        self.size = size
        self.contentId = contentId
    }
}

/// The files the user chose that could not be attached: the message does not go without them before they are asked.
public struct MissedFiles: Sendable, Hashable, Codable {
    private var names: [String]
    /// Those the phone gives no name for: a photo that did not download.
    private var unnamed = 0

    public init(_ names: [String] = []) { self.names = names }

    public var isEmpty: Bool { names.isEmpty && unnamed == 0 }

    public mutating func miss(_ name: String?) {
        guard let name else { return unnamed += 1 }
        if !names.contains(name) { names.append(name) }
    }

    /// The same file was attached after all. A photo has no name to tell that it is the same: a missed one stays missed.
    public mutating func attached(_ name: String?) {
        if let name { names.removeAll { $0 == name } }
    }

    /// What is asked before sending.
    public var question: String {
        let count = names.count + unnamed
        if count > 1 { return String(localized: "\(count) fichiers n'ont pas pu être joints. Envoyer le message sans eux ?", bundle: .module) }
        if let name = names.first { return String(localized: "« \(name) » n'a pas pu être joint. Envoyer le message sans ce fichier ?", bundle: .module) }
        return String(localized: "Un fichier n'a pas pu être joint. Envoyer le message sans lui ?", bundle: .module)
    }
}

/// What a reply or a forward starts with.
public struct Draft: Sendable, Hashable, Codable {
    public enum Kind: String, Sendable, Hashable, Codable {
        case new, reply, replyAll, forward
    }

    public var to: [String] = []
    public var cc: [String] = []
    public var bcc: [String] = []
    public var subject = ""
    public var body = ""
    public var quotedBody: String?
    public var inReplyTo: String?
    public var references: String?
    /// The account the original arrived in: the reply leaves from it.
    public var accountId: String?
    /// The alias it leaves from, when not the account's own address.
    public var aliasId: String?
    /// The copy on the server this draft was opened from, or last saved to.
    public var saved: DraftPointer?
    /// The body already holds the signature (a draft opened again).
    public var bodyHasSignature = false
    /// What this draft answers: its kind and the original's id, to fetch the quote and the files of the original.
    public var kind: Kind?
    public var sourceId: String?
    /// The lines that open the quote (who and when, or the forward header), to build its HTML.
    public var quoteHeader: [String] = []
    /// The HTML quote and the original's parts have been fetched (they are in `quotedBodyHtml` and `forwarded`).
    public var quoteResolved = false
    public var quotedBodyHtml: String?
    public var forwarded: [ForwardedPart] = []
    /// The saved copy has pictures in its text, which this app, writing plain text, would drop.
    public var losesPictures = false
    /// The options of a message that comes back from a send: no saved draft holds them.
    public var priority = OutgoingMessage.Priority.normal
    public var readReceipt = false
    /// The signature was removed from it.
    public var signatureOff = false
    /// The files of the original that go with it (`ForwardedPart.id`), when its quote was too large for the phone to keep and is
    /// fetched again: one the user removed must not come back.
    public var onlyParts: [String]?

    public init(
        to: [String] = [], cc: [String] = [], bcc: [String] = [], subject: String = "", body: String = "",
        quotedBody: String? = nil, inReplyTo: String? = nil, references: String? = nil, accountId: String? = nil,
        aliasId: String? = nil, saved: DraftPointer? = nil, bodyHasSignature: Bool = false
    ) {
        self.saved = saved
        self.bodyHasSignature = bodyHasSignature
        self.to = to
        self.cc = cc
        self.bcc = bcc
        self.subject = subject
        self.body = body
        self.quotedBody = quotedBody
        self.inReplyTo = inReplyTo
        self.references = references
        self.accountId = accountId
        self.aliasId = aliasId
    }

    /// A draft from the Drafts folder, opened again: its recipients, subject and text as saved, the signature
    /// included, its files, and its uid so that the next save replaces it. Nil when the server gave no uid to replace.
    public static func resuming(_ message: MessageDetail, body: MessageBody?) -> Draft? {
        guard let uid = Int(message.uid), uid > 0 else { return nil }
        var draft = Draft(
            to: message.to.map(\.email), cc: message.cc.map(\.email), bcc: (body?.bcc ?? []).map(\.email),
            subject: message.subject ?? "", body: body?.plainText ?? "", inReplyTo: message.inReplyTo,
            references: message.references, accountId: message.accountId,
            saved: DraftPointer(uid: uid, folder: message.folder, accountId: message.accountId),
            bodyHasSignature: true)
        // The server takes them from the saved copy, which goes only once the message has left.
        draft.forwarded = (body?.attachments ?? []).map {
            ForwardedPart(messageId: message.id, part: $0.part, filename: $0.filename, size: $0.size)
        }
        draft.losesPictures = body?.html?.range(of: "<img\\b", options: [.regularExpression, .caseInsensitive]) != nil
        return draft
    }

    /// What opening a message of the Drafts folder does.
    public enum Opening: Sendable, Hashable {
        /// The composer, where it is saved again in place.
        case compose(Draft)
        /// It was saved encrypted (`pgp` of its body): the composer would show it empty and a save would take it away.
        case encrypted
        /// The reader: nothing to save in place.
        case read
    }

    public static func opening(_ message: MessageDetail, body: MessageBody?) -> Opening {
        if body?.pgp == .encrypted { return .encrypted }
        return resuming(message, body: body).map(Opening.compose) ?? .read
    }

    /// A `mailto:` link: its addresses, and the subject, body and copies it names.
    public init?(mailto url: URL) {
        guard url.scheme?.lowercased() == "mailto",
            let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { return nil }
        self.init(to: Recipients.split(components.path))
        for item in components.queryItems ?? [] {
            let value = item.value ?? ""
            switch item.name.lowercased() {
            case "to": to += Recipients.split(value)
            case "cc": cc += Recipients.split(value)
            case "bcc": bcc += Recipients.split(value)
            case "subject": subject = value
            // Line breaks come as %0D%0A: the composer wants plain \n.
            case "body": body = value.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
            default: break
            }
        }
    }

    /// A reply (to the sender, or to everyone but the user), or a forward, of `message`. `ownAddresses` are the
    /// user's, left out of a reply to all.
    public static func answering(
        _ kind: Kind, to message: MessageDetail, bodyText: String?, ownAddresses: Set<String>
    ) -> Draft {
        var draft = Draft(accountId: message.accountId)
        let subject = message.subject ?? ""
        let own = Set(ownAddresses.map { $0.lowercased() })
        if kind != .new {
            draft.kind = kind
            draft.sourceId = message.id
        }
        switch kind {
        case .new:
            return draft
        case .reply, .replyAll:
            draft.subject = subject.startsCaseInsensitively(with: "Re:") ? subject : "Re: \(subject)"
            let senders = (message.replyTo.isEmpty ? message.from.map { [$0] } ?? [] : message.replyTo).map(\.email)
            draft.to = senders
            if kind == .replyAll {
                var seen = Set(senders.map { $0.lowercased() }).union(own)
                draft.cc = (message.to + message.cc).map(\.email).filter { seen.insert($0.lowercased()).inserted }
            }
            draft.inReplyTo = message.messageId
            draft.references = [message.references, message.messageId].compactMap { $0?.nilIfEmpty }
                .joined(separator: " ").nilIfEmpty
        case .forward:
            draft.subject = subject.startsCaseInsensitively(with: "Fwd:") || subject.startsCaseInsensitively(with: "Tr:") ? subject : "Tr: \(subject)"
        }
        if let bodyText = bodyText?.nilIfEmpty {
            draft.quotedBody = quote(bodyText, of: message, forward: kind == .forward)
        }
        draft.quoteHeader = quoteHeader(of: message, forward: kind == .forward)
        return draft
    }

    static func quote(_ text: String, of message: MessageDetail, forward: Bool) -> String {
        let header = quoteHeader(of: message, forward: forward)
        if forward { return (header + ["", text]).joined(separator: "\n") }
        let quoted = text.split(separator: "\n", omittingEmptySubsequences: false).map { "> \($0)" }
        return (header + quoted).joined(separator: "\n")
    }

    static func quoteHeader(of message: MessageDetail, forward: Bool) -> [String] {
        let sender = message.from.map { $0.name.isEmpty ? $0.email : "\($0.name) <\($0.email)>" } ?? ""
        let date = message.date.map { $0.formatted(date: .long, time: .shortened) } ?? ""
        if forward {
            let header = [
                String(localized: "---------- Message transféré ----------", bundle: .module),
                String(localized: "De : \(sender)", bundle: .module),
                date.isEmpty ? nil : String(localized: "Date : \(date)", bundle: .module),
                String(localized: "Objet : \(message.subject ?? "")", bundle: .module),
                String(localized: "À : \(message.to.map(\.email).joined(separator: ", "))", bundle: .module),
            ].compactMap { $0 }
            return header
        }
        return [date.isEmpty ? String(localized: "\(sender) a écrit :", bundle: .module) : String(localized: "Le \(date), \(sender) a écrit :", bundle: .module)]
    }

    /// The HTML of the quote, as the web builds it: the header, then the sanitized original (a reply puts it in a
    /// blockquote). `original` is the server's HTML, whose `cid:` images leave as `forwarded` parts.
    public static func quoteHtml(header: [String], original: String, forward: Bool) -> String {
        func escaped(_ text: String) -> String {
            text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
                .replacingOccurrences(of: ">", with: "&gt;")
        }
        if forward {
            return "<br><div>\(header.map(escaped).joined(separator: "<br>"))</div><br><div>\(original)</div>"
        }
        let head = escaped(header.joined(separator: " "))
        return "<br><div>\(head)</div><blockquote style=\"margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex\">\(original)</blockquote>"
    }
}

/// Addresses typed in a recipient field: separated by commas, semicolons, spaces or new lines.
public enum Recipients {
    public static func split(_ text: String) -> [String] {
        text.split(whereSeparator: { ",; \n\t".contains($0) }).map { String($0).trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
    }

    /// Something@something.tld, without spaces: what the composer accepts before the server checks.
    public static func isValid(_ address: String) -> Bool {
        let parts = address.split(separator: "@", omittingEmptySubsequences: false)
        guard parts.count == 2, !parts[0].isEmpty, !address.contains(where: \.isWhitespace) else { return false }
        let domain = parts[1].split(separator: ".", omittingEmptySubsequences: false)
        return domain.count >= 2 && domain.allSatisfy { !$0.isEmpty }
    }
}

extension String {
    /// Case-insensitive, after leading spaces.
    func startsCaseInsensitively(with prefix: String) -> Bool {
        drop(while: \.isWhitespace).lowercased().hasPrefix(prefix.lowercased())
    }
}

/// Where a search looks (`search.messages` takes an account, a folder of it, or neither): the folder open, every
/// folder of its account, or every account.
public enum SearchPlace: Sendable, Hashable {
    case folder(accountId: String, path: String)
    case account(String)
    case everywhere

    public var accountId: String? {
        switch self {
        case .folder(let id, _), .account(let id): id
        case .everywhere: nil
        }
    }

    public var mailboxPath: String? {
        if case .folder(_, let path) = self { return path }
        return nil
    }

    /// Every folder of the account on screen; every account from the unified list.
    public static func standard(accountId: String?) -> SearchPlace {
        accountId.map(SearchPlace.account) ?? .everywhere
    }
}
