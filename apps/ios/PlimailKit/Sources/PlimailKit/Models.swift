public import Foundation

// What the app shows, mapped from the generated `Components.Schemas`: the screens do not depend on how the
// generator names things, and a field the contract adds does not ripple into the UI.

public struct User: Sendable, Hashable, Codable {
    public var id: String
    public var username: String
    public var displayName: String?

    public var name: String { displayName ?? username }

    public init(id: String, username: String, displayName: String?) {
        self.id = id
        self.username = username
        self.displayName = displayName
    }
}

public struct MailAccount: Sendable, Hashable, Codable, Identifiable {
    public var id: String
    public var name: String
    public var email: String
    /// `#rrggbb`, as the web app shows it.
    public var color: String
    /// The last sync failed (the red dot of the mailbox list).
    public var hasError: Bool
    /// The server's live view of the account's sync (`sync_status`); nil from a server that does not send it.
    public var syncStatus: AccountSyncStatus?
    /// The name on outgoing mail (`sender_name`), when the account has one.
    public var senderName: String?
    /// The other addresses the account sends from.
    public var aliases: [SenderAlias]
    /// The signature the account writes with (`signature_id`).
    public var signatureId: String?
    /// The HTML of that signature (`signature`), nil for none.
    public var signatureHtml: String?
    /// False when the account's signature is turned off (`signature_enabled`); nil, from an older copy, counts as on.
    public var signatureEnabled: Bool?

    public init(
        id: String, name: String, email: String, color: String, hasError: Bool = false, senderName: String? = nil,
        aliases: [SenderAlias] = [], signatureId: String? = nil, signatureHtml: String? = nil,
        signatureEnabled: Bool? = nil, syncStatus: AccountSyncStatus? = nil
    ) {
        self.syncStatus = syncStatus
        self.signatureHtml = signatureHtml
        self.signatureEnabled = signatureEnabled
        self.signatureId = signatureId
        self.id = id
        self.name = name
        self.email = email
        self.color = color
        self.hasError = hasError
        self.senderName = senderName
        self.aliases = aliases
    }

    /// The signature a message from this account (or one of its aliases) goes out with, as the server adds it:
    /// the alias's own, else the account's; nil when there is none or the account turned it off.
    public func signature(aliasId: String?) -> String? {
        if signatureEnabled == false { return nil }
        var html = signatureHtml
        if let aliasId, let own = aliases.first(where: { $0.id == aliasId })?.signature { html = own }
        guard let html, !html.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return html
    }

    /// Two letters for the account's chip: the start of the address (`hello@…` → `HE`).
    public var initials: String {
        let local = email.split(separator: "@").first.map(String.init) ?? name
        return String(local.filter { $0.isLetter || $0.isNumber }.prefix(2)).uppercased()
    }
}

public struct Mailbox: Sendable, Hashable, Codable, Identifiable {
    public enum Role: String, Sendable, Hashable, Codable {
        case inbox, sent, drafts, archive, junk, trash, other
    }

    public var id: String
    public var accountId: String
    /// The IMAP path, which the message list takes.
    public var path: String
    public var name: String
    public var role: Role
    /// The server's numbers; `nil` until the server has answered a STATUS for the folder.
    public var unreadCount: Int?
    public var totalCount: Int?
    /// Left out of sync by the user: listed under "Dossiers masqués".
    public var isHidden: Bool
    /// What separates the levels of `path` on the server (`/`, `.`); nil when it has no sub-folders.
    public var delimiter: String?

    public init(
        id: String, accountId: String, path: String, name: String, role: Role, unreadCount: Int? = nil,
        totalCount: Int? = nil, isHidden: Bool = false, delimiter: String? = "/"
    ) {
        self.delimiter = delimiter
        self.isHidden = isHidden
        self.id = id
        self.accountId = accountId
        self.path = path
        self.name = name
        self.role = role
        self.unreadCount = unreadCount
        self.totalCount = totalCount
    }
}

public struct MessageSummary: Sendable, Hashable, Codable, Identifiable {
    public var id: String
    public var accountId: String
    public var subject: String?
    public var fromName: String?
    public var fromEmail: String?
    public var date: Date?
    public var snippet: String?
    public var isRead: Bool
    public var isStarred: Bool
    public var hasAttachments: Bool
    /// Who it was sent to; nil in a list this phone kept before it knew them.
    public var to: [MailAddress]?
    /// The ids of its labels; nil in a list this phone kept before labels existed.
    public var labels: [String]?
    /// The conversation the row belongs to, from a list read with `conversations=true`; nil for a mail on its own and
    /// from a server that does not say.
    public var conversation: ConversationInfo?
    /// Replied, replied to all, forwarded; nil from a server that does not say (or a row kept before it did).
    public var replyMarks: ReplyMarks?
    /// Whether the server that received the mail vouches for its sender (`sender_verified`,
    /// specs/api/mail-sender-verified.md). Only `true` allows anything to be drawn for the sender; nil from a server
    /// that does not say, from a mail not looked at yet, and in a row kept before the field existed.
    public var senderVerified: Bool?
    /// The IMAP path of the folder it sits in: a search spans every folder, Junk too. Nil in a row kept before the field.
    public var folder: String?

    public init(
        id: String, accountId: String, subject: String?, fromName: String?, fromEmail: String?, date: Date?,
        snippet: String?, isRead: Bool, isStarred: Bool = false, hasAttachments: Bool = false, to: [MailAddress]? = nil,
        labels: [String]? = nil, conversation: ConversationInfo? = nil, replyMarks: ReplyMarks? = nil,
        senderVerified: Bool? = nil, folder: String? = nil
    ) {
        self.folder = folder
        self.senderVerified = senderVerified
        self.replyMarks = replyMarks
        self.to = to
        self.labels = labels
        self.conversation = conversation
        self.id = id
        self.accountId = accountId
        self.subject = subject
        self.fromName = fromName
        self.fromEmail = fromEmail
        self.date = date
        self.snippet = snippet
        self.isRead = isRead
        self.isStarred = isStarred
        self.hasAttachments = hasAttachments
    }

    public var sender: String { fromName?.nilIfEmpty ?? fromEmail ?? "" }

    /// The mail as a row on its own, whatever conversation it was read in: a list kept while conversations were kept
    /// together, shown after the user turned that off, goes through this.
    public var standalone: MessageSummary {
        var row = self
        row.conversation = nil
        return row
    }

    /// Who a list row names when the mail is the user's own: the recipients other than the user, or nil when the row
    /// names its sender. Mail from one of the user's addresses counts, and so does every row of a Sent or Drafts
    /// box (`inSentBox`), whatever address it was written from (an alias the app does not know). Mail sent only to
    /// the user's own addresses keeps the sender, except in a Sent or Drafts box where the recipients are shown
    /// as they are. `ownAddresses` are lower case.
    public func listRecipients(ownAddresses: Set<String>, inSentBox: Bool = false) -> [MailAddress]? {
        let from = fromEmail?.trimmingCharacters(in: .whitespaces).lowercased() ?? ""
        guard inSentBox || ownAddresses.contains(from) else { return nil }
        let all = to ?? []
        let others = all.filter { !ownAddresses.contains($0.email.trimmingCharacters(in: .whitespaces).lowercased()) }
        if !others.isEmpty { return others }
        return inSentBox && !all.isEmpty ? all : nil
    }

    /// The name a list row shows: the sender, or for mail the user sent, who it went to ("Mathieu, Sophie +2": two
    /// names, then how many more), as the web's list does: in Envoyés every row would otherwise read the user's own
    /// name.
    public func listName(ownAddresses: Set<String>, inSentBox: Bool = false) -> String {
        guard let recipients = listRecipients(ownAddresses: ownAddresses, inSentBox: inSentBox) else { return sender }
        let shown = recipients.prefix(2).map(\.label).joined(separator: ", ")
        return recipients.count > 2 ? "\(shown) +\(recipients.count - 2)" : shown
    }

    /// The address whose decoration the sender's avatar wears, or nil for none (`ChatDecorations.mailAddress`): only
    /// when the server vouches for the sender, and never in Junk, for a row that names its recipients (the user's own
    /// mail, a Sent or Drafts box) nor for the user's own reply shown as context.
    public func decorationAddress(inJunk: Bool, namesRecipients: Bool) -> String? {
        ChatDecorations.mailAddress(
            fromEmail, junk: inJunk || namesRecipients || isContext, authenticated: senderVerified)
    }

    /// The first letter of the sender, for the avatar.
    public var senderInitial: String { sender.first.map { String($0).uppercased() } ?? "?" }
}

public enum LoginResult: Sendable, Equatable {
    case signedIn(User)
    /// The password was right; the TOTP code is next (`verifyTOTP`).
    case totpRequired
    /// A second step the app does not offer yet (e-mail code, 2FA enrolment): the web app finishes it.
    case unsupportedChallenge(String)
}

public enum PlimailError: Error, Equatable, Sendable {
    case invalidServerAddress
    /// Wrong credentials, or the session has ended. Carries the server's message when it sent one.
    case unauthorized(String?)
    /// Any other answer the call does not expect: the generated case name (`tooManyRequests`...) and message.
    case rejected(String, message: String?)
}

extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
