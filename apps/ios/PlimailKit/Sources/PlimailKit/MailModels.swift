public import Foundation

// The reading and writing side of mail: one message, its body, and what the composer sends.

public struct MailAddress: Sendable, Hashable {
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
public struct SenderAlias: Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var email: String

    public init(id: String, name: String, email: String) {
        self.id = id
        self.name = name
        self.email = email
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

/// The headers of one message (`MessageDetail`).
public struct MessageDetail: Sendable, Hashable, Identifiable {
    public var id: String
    public var accountId: String
    public var accountEmail: String
    /// The IMAP path of the folder that holds it.
    public var folder: String
    /// The RFC 5322 `Message-ID`, for a reply's `In-Reply-To`.
    public var messageId: String?
    public var references: String?
    public var subject: String?
    public var from: MailAddress?
    public var to: [MailAddress]
    public var cc: [MailAddress]
    public var replyTo: [MailAddress]
    public var date: Date?
    public var isRead: Bool
    public var isStarred: Bool

    public init(
        id: String, accountId: String, accountEmail: String, folder: String, messageId: String? = nil,
        references: String? = nil, subject: String?, from: MailAddress?, to: [MailAddress], cc: [MailAddress] = [],
        replyTo: [MailAddress] = [], date: Date?, isRead: Bool, isStarred: Bool = false
    ) {
        self.id = id
        self.accountId = accountId
        self.accountEmail = accountEmail
        self.folder = folder
        self.messageId = messageId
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

public struct Attachment: Sendable, Hashable, Identifiable {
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
public struct MessageBody: Sendable, Hashable {
    public var html: String?
    public var text: String?
    /// The email's own dark-scheme CSS, split out of the HTML.
    public var darkCss: String?
    /// The email declares itself light only: it is drawn on a light ground.
    public var lightOnly: Bool
    public var attachments: [Attachment]
    /// Remote images were removed from this answer (the "Images masquées" banner).
    public var remoteImagesBlocked: Bool

    public init(
        html: String?, text: String?, darkCss: String? = nil, lightOnly: Bool = false, attachments: [Attachment] = [],
        remoteImagesBlocked: Bool = false
    ) {
        self.html = html
        self.text = text
        self.darkCss = darkCss
        self.lightOnly = lightOnly
        self.attachments = attachments
        self.remoteImagesBlocked = remoteImagesBlocked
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
    public enum Priority: String, Sendable, Hashable, CaseIterable {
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

    public init(
        from: SenderIdentity, to: [String], cc: [String] = [], bcc: [String] = [], subject: String, body: String,
        quotedBody: String? = nil, inReplyTo: String? = nil, references: String? = nil, priority: Priority = .normal,
        readReceipt: Bool = false, files: [File] = []
    ) {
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

public enum SendOutcome: Sendable, Equatable {
    /// Handed to SMTP. `rejected` lists the recipients the server refused.
    case sent(rejected: [String])
    /// Held by the user's undo delay: it leaves at `sendAt` unless cancelled with `pendingId`.
    case held(pendingId: String, sendAt: Date?)
}

/// What a reply or a forward starts with.
public struct Draft: Sendable, Hashable {
    public enum Kind: Sendable, Hashable {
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

    public init(
        to: [String] = [], cc: [String] = [], bcc: [String] = [], subject: String = "", body: String = "",
        quotedBody: String? = nil, inReplyTo: String? = nil, references: String? = nil, accountId: String? = nil,
        aliasId: String? = nil
    ) {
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
            case "subject": subject = value
            case "body": body = value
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
        return draft
    }

    static func quote(_ text: String, of message: MessageDetail, forward: Bool) -> String {
        let sender = message.from.map { $0.name.isEmpty ? $0.email : "\($0.name) <\($0.email)>" } ?? ""
        let date = message.date.map { $0.formatted(date: .long, time: .shortened) } ?? ""
        if forward {
            let header = [
                "---------- Message transféré ----------",
                "De : \(sender)",
                date.isEmpty ? nil : "Date : \(date)",
                "Objet : \(message.subject ?? "")",
                "À : \(message.to.map(\.email).joined(separator: ", "))",
            ].compactMap { $0 }
            return (header + ["", text]).joined(separator: "\n")
        }
        let intro = date.isEmpty ? "\(sender) a écrit :" : "Le \(date), \(sender) a écrit :"
        let quoted = text.split(separator: "\n", omittingEmptySubsequences: false).map { "> \($0)" }
        return ([intro] + quoted).joined(separator: "\n")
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
