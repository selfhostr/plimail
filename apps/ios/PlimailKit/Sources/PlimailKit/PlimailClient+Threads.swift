public import Foundation
internal import OpenAPIRuntime

// A conversation's mails (`mail.getThread`) and the move to a folder of another account (`mail.bulkMoveToAccount`).

/// What a move to another account did, message by message.
public struct CrossMoveOutcome: Sendable, Hashable {
    public var moved: [String] = []
    /// Not moved, with the server's reason (`source_kept`, `not_verified`: a copy may exist in both accounts).
    public var failed: [String: String] = [:]
    /// Not sent, or sent without an answer, after a request failed: the server may or may not have moved them.
    public var stopped: [String] = []
}

extension PlimailClient {
    /// Messages per request of a move between accounts: the server copies them one by one.
    static let crossMoveChunk = 5

    /// The mails of a conversation in every folder, the newest first, as the reader shows them: a draft and a copy in
    /// the Trash are left out. `unified`: across every account, as in the unified inbox.
    public func conversation(id: String, unified: Bool = false) async throws -> [ConversationMail] {
        try await signedIn {
            let query = Operations.MailGetThread.Input.Query(id: id, unified: unified ? "true" : nil)
            let (output, signals) = try await withSignals { try await client.mailGetThread(query: query) }
            switch output {
            case .ok(let ok):
                let mails = try ok.body.json.messages.filter { !$0.isDraft && !$0.inTrash }.map {
                    ConversationMail(message: MessageSummary($0), folder: $0.folder)
                }
                let marked = signals.marked(mails.map(\.message))
                return zip(marked, mails).map { ConversationMail(message: $0, folder: $1.folder) }.sorted {
                    ($0.message.date ?? .distantPast) > ($1.message.date ?? .distantPast)
                }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Moves rows to `mailbox`: those already in its account by a plain move, the others to another account,
    /// where the server copies, checks the copy, then removes the original. Returns the ids that moved.
    public func move(rows: [MessageSummary], to mailbox: Mailbox) async throws -> [String] {
        let same = rows.filter { $0.accountId == mailbox.accountId }.map(\.id)
        let other = rows.filter { $0.accountId != mailbox.accountId }.map(\.id)
        var moved: [String] = []
        var failure: (any Error)?
        if !same.isEmpty {
            do { moved += try await move(messageIds: same, to: mailbox.path) } catch { failure = error }
        }
        if !other.isEmpty {
            do {
                moved += try await moveToAccount(messageIds: other, accountId: mailbox.accountId, path: mailbox.path)
                    .moved
            } catch { failure = error }
        }
        if moved.isEmpty, let failure { throw failure }
        return moved
    }

    /// Sends the ids in small requests, one after the other, and stops at the first that fails (the web does too).
    public func moveToAccount(messageIds: [String], accountId: String, path: String) async throws -> CrossMoveOutcome {
        var outcome = CrossMoveOutcome()
        var start = 0
        while start < messageIds.count {
            let chunk = Array(messageIds[start..<min(start + Self.crossMoveChunk, messageIds.count)])
            let answer: Components.Schemas.MailBulkMoveToAccountResult
            do {
                answer = try await signedIn {
                    switch try await client.mailBulkMoveToAccount(
                        body: .json(.init(ids: chunk, accountId: accountId, folder: path)))
                    {
                    case .ok(let ok): return try ok.body.json
                    case .unauthorized: throw PlimailError.unauthorized(nil)
                    case let other: throw Self.rejection(other)
                    }
                }
            } catch {
                if start == 0 { throw error }
                outcome.stopped += messageIds[start...]
                break
            }
            let moved = Set(answer.moved)
            let failed = Dictionary(answer.failed.map { ($0.id, $0.reason.rawValue) }, uniquingKeysWith: { first, _ in first })
            for id in chunk {
                if moved.contains(id) { outcome.moved.append(id) } else { outcome.failed[id] = failed[id] ?? "unanswered" }
            }
            start += Self.crossMoveChunk
        }
        return outcome
    }
}

/// A mail of a conversation and the IMAP path of the folder it sits in.
public struct ConversationMail: Sendable, Hashable {
    public var message: MessageSummary
    public var folder: String

    public init(message: MessageSummary, folder: String) {
        self.message = message
        self.folder = folder
    }
}

extension MessageSummary {
    init(_ row: Components.Schemas.ThreadMessage) {
        self.init(
            id: row.id, accountId: row.accountId, subject: row.subject, fromName: row.fromName, fromEmail: row.fromEmail,
            date: row.date, snippet: row.snippet, isRead: row.isRead, isStarred: row.isStarred,
            hasAttachments: row.hasAttachments, to: Self.addresses(row.toAddresses), senderVerified: row.senderVerified, folder: row.folder)
    }
}
