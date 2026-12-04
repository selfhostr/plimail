public import Foundation

// What the app shows, mapped from the generated `Components.Schemas`: the screens do not depend on how the
// generator names things, and a field the contract adds does not ripple into the UI.

public struct User: Sendable, Hashable {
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

public struct MailAccount: Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var email: String
    /// `#rrggbb`, as the web app shows it.
    public var color: String
    /// The last sync failed (the red dot of the mailbox list).
    public var hasError: Bool

    /// Two letters for the account's chip: the start of the address (`hello@…` → `HE`).
    public var initials: String {
        let local = email.split(separator: "@").first.map(String.init) ?? name
        return String(local.filter { $0.isLetter || $0.isNumber }.prefix(2)).uppercased()
    }
}

public struct Mailbox: Sendable, Hashable, Identifiable {
    public enum Role: Sendable, Hashable {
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
}

public struct MessageSummary: Sendable, Hashable, Identifiable {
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

    public var sender: String { fromName?.nilIfEmpty ?? fromEmail ?? "" }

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
