public import Foundation

/// One sender of mailing-list mail, on one account (`mail.newsletters`).
public struct NewsletterSender: Sendable, Hashable, Codable, Identifiable {
    public enum Method: String, Sendable, Hashable, Codable {
        /// The server can unsubscribe on its own (RFC 8058).
        case oneClick
        /// The sender's page, to finish there.
        case page
        /// A mail to write.
        case mail
        /// Nothing to unsubscribe with: it can only be blocked.
        case none
    }

    public enum State: String, Sendable, Hashable, Codable {
        case done, page, mail, failed
    }

    public var accountId: String
    public var address: String
    public var name: String
    /// Mails of the last 90 days, and how many of them were read.
    public var count: Int
    public var read: Int
    /// The mail an unsubscription is asked about; nil when none is left.
    public var lastMessageId: String?
    public var method: Method
    /// The host of the sender's page.
    public var site: String?
    public var doubtful: Bool
    /// The server could neither confirm nor refute the sender.
    public var unchecked: Bool
    /// To, Cc and delivery addresses of the last mail: who receives it.
    public var recipients: [String]
    public var state: State?
    public var stateAt: Date?
    /// Days between the person's « done » and a mail received after it.
    public var writesAgain: Int?
    public var blocked: Bool

    public var id: String { "\(accountId) \(address)" }

    public init(
        accountId: String, address: String, name: String, count: Int = 0, read: Int = 0, lastMessageId: String? = nil,
        method: Method = .oneClick, site: String? = nil, doubtful: Bool = false, unchecked: Bool = false,
        recipients: [String] = [], state: State? = nil, stateAt: Date? = nil, writesAgain: Int? = nil,
        blocked: Bool = false
    ) {
        self.accountId = accountId
        self.address = address
        self.name = name
        self.count = count
        self.read = read
        self.lastMessageId = lastMessageId
        self.method = method
        self.site = site
        self.doubtful = doubtful
        self.unchecked = unchecked
        self.recipients = recipients
        self.state = state
        self.stateAt = stateAt
        self.writesAgain = writesAgain
        self.blocked = blocked
    }

    /// Where the page lists it, as the web does.
    public enum Section: Sendable, Hashable, CaseIterable {
        case watch, subscriptions, left
    }

    public var section: Section {
        if blocked { return .left }
        if writesAgain != nil { return .watch }
        if state == .done { return .left }
        if state != nil || doubtful { return .watch }
        return .subscriptions
    }

    /// How often it writes, over the 90 days the server counts.
    public enum Rate: Sendable, Hashable {
        case perDay(Int), perWeek(Int), perMonth(Int)
    }

    public var rate: Rate {
        let days = 90.0
        if count >= 60 { return .perDay(max(1, Int((Double(count) / days).rounded()))) }
        let weeks = days / 7
        if Double(count) >= weeks { return .perWeek(Int((Double(count) / weeks).rounded())) }
        return .perMonth(max(1, Int((Double(count) * 30 / days).rounded())))
    }
}

/// The list of the Newsletters page; `truncated` when the server holds more senders.
public struct NewsletterList: Sendable, Hashable, Codable {
    public var senders: [NewsletterSender]
    public var truncated: Bool

    public init(senders: [NewsletterSender], truncated: Bool = false) {
        self.senders = senders
        self.truncated = truncated
    }
}

extension SenderIdentity {
    /// The address that receives a mail of `accountId`: an alias among its recipients, else the account's own.
    /// A list, a Bcc or a forward leaves no trace of it.
    public static func receiving(accountId: String, recipients: [String], in identities: [SenderIdentity]) -> SenderIdentity? {
        let addressed = Set(recipients.map { $0.trimmingCharacters(in: .whitespaces).lowercased() })
        let mine = identities.filter { $0.accountId == accountId }
        return mine.first { $0.aliasId != nil && addressed.contains($0.email.lowercased()) }
            ?? mine.first { $0.aliasId == nil }
    }
}

extension Draft {
    /// The mail a sender asks for to unsubscribe: its address, subject and text, nothing else of the link, from the
    /// address that receives the newsletter. Nil when the link names no one.
    public static func unsubscribing(
        mailto: String, accountId: String, recipients: [String], identities: [SenderIdentity]
    ) -> Draft? {
        let link = mailto.lowercased().hasPrefix("mailto:") ? mailto : "mailto:\(mailto)"
        guard let url = URL(string: link), let parsed = Draft(mailto: url), let to = parsed.to.first else { return nil }
        let from = SenderIdentity.receiving(accountId: accountId, recipients: recipients, in: identities)
        return Draft(to: [to], subject: parsed.subject, body: parsed.body, accountId: accountId, aliasId: from?.aliasId)
    }
}
