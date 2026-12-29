import Foundation
internal import OpenAPIRuntime

/// Newsletters and Promotions. A server older than them answers 404: `promotions()` then says so with nil.
extension PlimailClient {
    public func newsletters() async throws -> NewsletterList {
        try await signedIn {
            switch try await client.mailNewsletters() {
            case .ok(let ok):
                let list = try ok.body.json
                return NewsletterList(senders: list.senders.map(NewsletterSender.init), truncated: list.truncated)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The old mails of a sender that can still go to the archive or the Trash, at most 500.
    public func newsletterMessageIds(of sender: NewsletterSender, toTrash: Bool) async throws -> [String] {
        try await signedIn {
            let query = Operations.MailNewsletterMessages.Input.Query(
                accountId: sender.accountId, address: sender.address, to: toTrash ? .trash : .archive)
            switch try await client.mailNewsletterMessages(query: query) {
            case .ok(let ok): return try ok.body.json.ids
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Moves mails to the Trash (`mail.bulkDelete`).
    public func trash(messageIds: [String]) async throws {
        try await signedIn {
            switch try await client.mailBulkDelete(body: .json(.init(ids: messageIds))) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// « C'est fait »: nothing is asked of anybody.
    public func unsubscribeDone(messageId: String) async throws {
        try await signedIn {
            switch try await client.mailUnsubscribeDone(path: .init(id: messageId)) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Puts a sender on the block list (`blockList.add`); already there counts as done.
    public func block(address: String) async throws {
        try await signedIn {
            let body = Components.Schemas.BlockListAddBody(emailAddress: try .init(unvalidatedValue: address))
            switch try await client.blockListAdd(body: .json(body)) {
            case .created: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Nil from a server without Promotions (and without Newsletters: they came together).
    public func promotions() async throws -> PromotionsState? {
        try await signedIn {
            switch try await client.promotionsState() {
            case .ok(let ok):
                let state = try ok.body.json
                return PromotionsState(accounts: state.accounts.map(PromotionsState.Account.init))
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .undocumented(404, _): return nil
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func setPromotions(accountId: String, on: Bool) async throws -> PromotionsState.Account {
        try await signedIn {
            switch try await client.promotionsSetMode(path: .init(accountId: accountId), body: .json(.init(mode: on ? .on : .off))) {
            case .ok(let ok): return PromotionsState.Account(try ok.body.json.account)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .conflict(let refused): throw PlimailError.rejected(try refused.body.json.code.rawValue, message: nil)
            case .badGateway: throw PlimailError.rejected("unreachable", message: nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// How many mails of the last 30 days would be filed.
    public func recentPromotions(accountId: String) async throws -> Int {
        try await signedIn {
            switch try await client.promotionsRecent(path: .init(accountId: accountId)) {
            case .ok(let ok): return Int(try ok.body.json.count)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Files the mails of the last 30 days, batch after batch until nothing more moves.
    public func fileRecentPromotions(accountId: String) async throws {
        var remaining = 1, progress = 1
        while remaining > 0 && progress > 0 {
            (remaining, progress) = try await signedIn {
                switch try await client.promotionsFileRecent(path: .init(accountId: accountId)) {
                case .ok(let ok):
                    let result = try ok.body.json
                    return (Int(result.remaining), Int(result.moved) + Int(result.kept))
                case .unauthorized: throw PlimailError.unauthorized(nil)
                case let other: throw Self.rejection(other)
                }
            }
        }
    }

    /// Puts back in the inbox what Plimail filed.
    public func putBackPromotions(accountId: String) async throws {
        var remaining = 1, moved = 1
        while remaining > 0 && moved > 0 {
            (remaining, moved) = try await signedIn {
                switch try await client.promotionsPutBack(path: .init(accountId: accountId)) {
                case .ok(let ok):
                    let result = try ok.body.json
                    return (Int(result.remaining), Int(result.moved))
                case .unauthorized: throw PlimailError.unauthorized(nil)
                case let other: throw Self.rejection(other)
                }
            }
        }
    }

    public func notPromotion(messageId: String) async throws -> PromotionCorrection {
        try await signedIn {
            switch try await client.promotionsNotPromotion(path: .init(id: messageId)) {
            case .ok(let ok):
                let result = try ok.body.json
                return PromotionCorrection(id: result.id, moved: result.moved)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func undoNotPromotion(messageId: String, refile: Bool) async throws {
        try await signedIn {
            switch try await client.promotionsUndoNotPromotion(path: .init(id: messageId), body: .json(.init(refile: refile))) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }
}

extension NewsletterSender {
    init(_ row: Components.Schemas.NewsletterSender) {
        let method: Method =
            switch row.method.rawValue {
            case "one-click": .oneClick
            case "page": .page
            case "mail": .mail
            default: .none
            }
        self.init(
            accountId: row.accountId, address: row.address, name: row.name, count: Int(row.count), read: Int(row.read),
            lastMessageId: row.lastMessageId, method: method, site: row.site, doubtful: row.doubtful,
            unchecked: row.unchecked, recipients: row.recipients, state: row.state.flatMap { State(rawValue: $0.rawValue) },
            stateAt: row.stateAt, writesAgain: row.writesAgain.map { Int($0) }, blocked: row.blocked)
    }
}

extension PromotionsState.Account {
    init(_ row: Components.Schemas.PromotionsAccountState) {
        let reason: Unavailable? =
            switch row.reason?.rawValue {
            case "gmail": .gmail
            case "jmap": .jmap
            case "read_only": .readOnly
            default: nil
            }
        self.init(
            id: row.accountId, mode: Mode(rawValue: row.mode.rawValue) ?? .off, available: row.available, reason: reason,
            folder: row.folder, folderMissing: row.folderMissing, filed: Int(row.filed),
            total: Int(row.total))
    }
}
