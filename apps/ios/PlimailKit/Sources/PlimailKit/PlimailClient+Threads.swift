public import Foundation
internal import OpenAPIRuntime

// Conversations (`mail.getThread`, `mail.archiveThreads`, `mail.trashThreads`) and the move to a folder of another
// account (`mail.bulkMoveToAccount`).

/// What a move to another account did, message by message.
public struct CrossMoveOutcome: Sendable, Hashable {
    public var moved: [String] = []
    /// Not moved, with the server's reason (`source_kept`, `not_verified`: a copy may exist in both accounts).
    public var failed: [String: String] = [:]
    /// Not sent, or sent without an answer, after a request failed: the server may or may not have moved them.
    public var stopped: [String] = []
}

extension PlimailClient {
    /// The server's cap on conversations per request.
    static let threadsPerRequest = 100
    /// Messages per request of a move between accounts: the server copies them one by one.
    static let crossMoveChunk = 5

    /// The mails of a conversation, the newest first. `unified`: across every account, as in the unified inbox.
    public func thread(id: String, unified: Bool = false) async throws -> [MessageSummary] {
        try await signedIn {
            let query = Operations.MailGetThread.Input.Query(id: id, unified: unified ? "true" : nil)
            let (output, signals) = try await withSignals { try await client.mailGetThread(query: query) }
            switch output {
            case .ok(let ok):
                return signals.marked(try ok.body.json.messages.map(MessageSummary.init)).sorted {
                    ($0.date ?? .distantPast) > ($1.date ?? .distantPast)
                }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Archives rows of a list: a conversation row takes every mail of the conversation in its folder, a plain row
    /// its message. Returns the ids of the rows that were archived; an account without an archive folder keeps them.
    public func archive(rows: [MessageSummary]) async throws -> [String] {
        try await removing(rows: rows, archive: true)
    }

    /// Moves conversation rows to the Trash (never an expunge). Returns the ids of the rows that moved.
    public func trash(conversations rows: [MessageSummary]) async throws -> [String] {
        try await removing(rows: rows.filter(\.isConversation), archive: false)
    }

    private func removing(rows: [MessageSummary], archive: Bool) async throws -> [String] {
        let conversations = rows.filter(\.isConversation)
        let plain = rows.filter { !$0.isConversation }
        var done: [String] = []
        var failure: (any Error)?
        if !plain.isEmpty {
            do { done += try await self.archive(messageIds: plain.map(\.id)) } catch { failure = error }
        }
        var start = 0
        while start < conversations.count {
            let chunk = Array(conversations[start..<min(start + Self.threadsPerRequest, conversations.count)])
            start += Self.threadsPerRequest
            let threads = chunk.map {
                Components.Schemas.MailThreadInFolder(
                    threadId: $0.threadId ?? "", folder: $0.folder ?? "", accountId: $0.accountId)
            }
            do {
                let moved: [Components.Schemas.MailThreadMoved] = try await signedIn {
                    if archive {
                        switch try await client.mailArchiveThreads(body: .json(.init(threads: threads))) {
                        case .ok(let ok): return try ok.body.json.threads
                        case .unauthorized: throw PlimailError.unauthorized(nil)
                        case let other: throw Self.rejection(other)
                        }
                    }
                    switch try await client.mailTrashThreads(body: .json(.init(threads: threads))) {
                    case .ok(let ok): return try ok.body.json.threads
                    case .unauthorized: throw PlimailError.unauthorized(nil)
                    case let other: throw Self.rejection(other)
                    }
                }
                // The answers come in the order of the request; a row is done when each of its mails moved.
                for (n, row) in chunk.enumerated() where moved.indices.contains(n) {
                    if moved[n].moved.count >= moved[n].ids.count { done.append(row.id) }
                }
            } catch { failure = error }
        }
        // Nothing done and an error: the caller shows it; otherwise it compares `done` with what it asked.
        if done.isEmpty, let failure { throw failure }
        return done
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

extension MessageSummary {
    init(_ row: Components.Schemas.ThreadMessage) {
        self.init(
            id: row.id, accountId: row.accountId, subject: row.subject, fromName: row.fromName, fromEmail: row.fromEmail,
            date: row.date, snippet: row.snippet, isRead: row.isRead, isStarred: row.isStarred,
            hasAttachments: row.hasAttachments, to: Self.addresses(row.toAddresses), threadId: row.threadId,
            folder: row.folder)
    }
}
