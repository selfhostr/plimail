public import Foundation

/// What sending a share asks of the server (ShareHTTPServer, or a fake in the tests).
public protocol ShareServer: Sendable {
    func shareContext() async throws(ShareServerError) -> ShareContext
    /// The direct message with a person, created the first time.
    func shareOpenDirect(userId: String) async throws(ShareServerError) -> String
    /// The `seq` of the newest message, "0" in an empty conversation.
    func shareNewestSeq(conversationId: String) async throws(ShareServerError) -> String
    func shareUpload(
        conversationId: String, file: URL, name: String, contentType: String, progress: @escaping @Sendable (Double) -> Void
    ) async throws(ShareServerError) -> String
    func sharePost(conversationId: String, text: String, title: String?, attachmentIds: [String]) async throws(ShareServerError)
    /// The messages after `seq`, all of them, or nil when there are too many to read.
    func shareMessages(conversationId: String, after seq: String) async throws(ShareServerError) -> [ShareSeen]?
}

public enum ShareServerError: Error, Equatable, Sendable {
    /// The request did not leave the phone.
    case offline
    /// It may have reached the server: no answer came back.
    case lost
    case status(Int)
    case signedOut
}

public struct ShareContext: Equatable, Sendable {
    public var userId: String
    public var hasChat: Bool
    public var maxFileBytes: Int
    public var postsChannels: Set<String>

    public init(userId: String, hasChat: Bool, maxFileBytes: Int, postsChannels: Set<String> = []) {
        self.userId = userId
        self.hasChat = hasChat
        self.maxFileBytes = maxFileBytes
        self.postsChannels = postsChannels
    }
}

/// A message of the conversation, for what the check after a lost answer compares.
public struct ShareSeen: Equatable, Sendable {
    /// Nil when a bot or a webhook wrote it.
    public var authorId: String?
    public var text: String
    public var attachmentIds: [String]
    /// Edited or deleted since: what it was cannot be read any more.
    public var isChanged: Bool

    public init(authorId: String?, text: String, attachmentIds: [String] = [], isChanged: Bool = false) {
        self.authorId = authorId
        self.text = text
        self.attachmentIds = attachmentIds
        self.isChanged = isChanged
    }
}

public enum ShareDelivery {
    public enum Verdict: Equatable, Sendable { case stored, absent, unsure }

    /// A lost request can still reach the server: a message that is not there is sent again only this long after.
    public static let settle: TimeInterval = 90

    /// Whether the message of `attempt` is among those written after it. The server takes an uploaded file in one message
    /// only: its id settles it. A text is the user's own with the same words; one of theirs changed since leaves a doubt.
    public static func verdict(_ attempt: ShareJob.Attempt, userId: String, messages: [ShareSeen]?) -> Verdict {
        guard let messages else { return .unsure }
        let mine = messages.filter { $0.authorId?.lowercased() == userId.lowercased() }
        let files = Set(attempt.attachmentIds)
        let words = ShareText.clean(attempt.text)
        if mine.contains(where: { files.isEmpty ? ShareText.clean($0.text) == words : !files.isDisjoint(with: $0.attachmentIds) }) {
            return .stored
        }
        return mine.contains(where: \.isChanged) ? .unsure : .absent
    }
}

public enum ShareResult: Equatable, Sendable {
    case sent(conversationId: String)
    /// Kept, with the reason in its `failure`.
    case kept(ShareFailure)
    /// Somebody else has it, or it is gone.
    case notClaimed
}

/// Sends one share to its conversation, never twice. The share is claimed first; each file's id is written down as it is
/// uploaded; the message is written down before it is asked (`ShareJob.Attempt`). Whatever stops it in between (the
/// network, the app killed), the next try goes on from there, and reads the conversation when the message may be in it.
public struct ShareSender: Sendable {
    let outbox: ShareOutbox
    let server: any ShareServer
    let now: @Sendable () -> Date

    public init(outbox: ShareOutbox, server: any ShareServer, now: @escaping @Sendable () -> Date = { Date() }) {
        self.outbox = outbox
        self.server = server
        self.now = now
    }

    /// `prepare` runs on the claimed share before its first upload (a HEIC photo made a JPEG).
    public func send(
        _ id: UUID, owner: String, prepare: @Sendable (inout ShareJob) -> Void = { _ in },
        progress: @escaping @Sendable (Double) -> Void = { _ in }
    ) async -> ShareResult {
        guard var job = outbox.claim(id) else { return .notClaimed }
        // Made while nobody was signed in: whoever is now has it. Another account's is nobody's here.
        if job.owner == nil { job.owner = owner }
        guard job.owner == owner else {
            outbox.finish(id)
            return .notClaimed
        }
        guard job.destination.isChat, !job.isExpired(at: now()) else {
            outbox.release(job)
            return .notClaimed
        }
        return await run(&job, prepare: prepare, progress: progress) { outbox.release($0) }
    }

    /// Sends, from the extension, the share it holds. Whatever stops it, the share is the app's when this returns.
    public func send(
        _ claimed: ShareJob, lease: ShareLease, prepare: @Sendable (inout ShareJob) -> Void = { _ in },
        progress: @escaping @Sendable (Double) -> Void = { _ in }
    ) async -> ShareResult {
        var job = claimed
        // The lock is held to the end: `release` gives it back last, and a sent share is erased under it.
        let result = await run(&job, prepare: prepare, progress: progress) { outbox.release($0, lease) }
        withExtendedLifetime(lease) {}
        return result
    }

    private func run(
        _ job: inout ShareJob, prepare: @Sendable (inout ShareJob) -> Void, progress: @escaping @Sendable (Double) -> Void,
        release: (ShareJob) -> Void
    ) async -> ShareResult {
        do {
            let conversationId = try await deliver(&job, prepare: prepare, progress: progress)
            outbox.finish(job.id)
            return .sent(conversationId: conversationId)
        } catch {
            job.failure = error
            job.tries += 1
            // An answer lost a moment ago is not looked for before it had the time to land.
            let settled = job.attempt.map { $0.startedAt.addingTimeInterval(ShareDelivery.settle) } ?? .distantPast
            job.nextTry = max(now().addingTimeInterval(ShareRetry.delay(after: job.tries)), error == .unconfirmed ? settled : .distantPast)
            release(job)
            return .kept(error)
        }
    }

    private func deliver(
        _ job: inout ShareJob, prepare: @Sendable (inout ShareJob) -> Void, progress: @escaping @Sendable (Double) -> Void
    ) async throws(ShareFailure) -> String {
        let context = try await ask { () async throws(ShareServerError) in try await server.shareContext() }
        guard context.hasChat else { throw .noChat }

        if let attempt = job.attempt {
            let messages = try await ask { () async throws(ShareServerError) in
                try await server.shareMessages(conversationId: attempt.conversationId, after: attempt.lastSeq)
            }
            switch ShareDelivery.verdict(attempt, userId: context.userId, messages: messages) {
            case .stored: return attempt.conversationId
            case .unsure: throw .unsure
            case .absent:
                guard now().timeIntervalSince(attempt.startedAt) >= ShareDelivery.settle else { throw .unconfirmed }
                job.attempt = nil
                try save(job)
            }
        }

        prepare(&job)
        for index in job.files.indices {
            guard let size = outbox.size(job.id, index) else { throw .storage }
            job.files[index].size = size
        }
        if let problem = job.problem(to: job.destination, chatFileBytes: context.maxFileBytes) { throw .problem(problem.text) }

        let conversationId: String
        switch job.destination {
        case .conversation(let id): conversationId = id
        case .person(let userId):
            conversationId = try await ask { () async throws(ShareServerError) in try await server.shareOpenDirect(userId: userId) }
        case .mail, .undecided: throw .refused
        }
        if job.uploadedTo != conversationId {
            for index in job.files.indices { job.files[index].attachmentId = nil }
            job.uploadedTo = conversationId
            try save(job)
        }

        let total = Double(max(1, job.files.reduce(0) { $0 + $1.size }))
        var done = 0.0
        for index in job.files.indices {
            let file = job.files[index]
            if file.attachmentId == nil {
                let before = done
                let url = outbox.file(job.id, index)
                job.files[index].attachmentId = try await ask { () async throws(ShareServerError) in
                    try await server.shareUpload(
                        conversationId: conversationId, file: url, name: file.name, contentType: file.contentType,
                        progress: { share in progress(min(1, (before + share * Double(file.size)) / total)) })
                }
                try save(job)
            }
            done += Double(file.size)
        }

        // Stopped (the extension is closing): better before the message is asked than in doubt after.
        if Task.isCancelled { throw .server }
        let lastSeq = try await ask { () async throws(ShareServerError) in
            try await server.shareNewestSeq(conversationId: conversationId)
        }
        let attempt = ShareJob.Attempt(
            conversationId: conversationId, lastSeq: lastSeq, startedAt: now(), text: job.text,
            attachmentIds: job.files.compactMap(\.attachmentId))
        job.attempt = attempt
        // Not written down, not sent: a retry would not know.
        do { try save(job) } catch {
            job.attempt = nil
            throw error
        }
        do {
            try await server.sharePost(
                conversationId: conversationId, text: attempt.text,
                title: context.postsChannels.contains(conversationId) ? job.postTitle : nil, attachmentIds: attempt.attachmentIds)
            return conversationId
        } catch {
            switch error {
            // The server may have it.
            case .lost, .status(408), .status(500...): throw .unconfirmed
            case .status(let code) where code != 429:
                // Refused: the files may be what is wrong (dropped by the server since), a next try uploads them again.
                job.uploadedTo = nil
            default: break
            }
            job.attempt = nil
            throw Self.failure(error)
        }
    }

    private func save(_ job: ShareJob) throws(ShareFailure) {
        do { try outbox.update(job) } catch { throw .storage }
    }

    private func ask<T>(_ call: () async throws(ShareServerError) -> T) async throws(ShareFailure) -> T {
        do { return try await call() } catch { throw Self.failure(error) }
    }

    static func failure(_ error: ShareServerError) -> ShareFailure {
        switch error {
        case .offline: .offline
        case .lost, .status(300..<400), .status(408), .status(429), .status(500...): .server
        case .signedOut, .status(401): .signedOut
        case .status(413): .problem(String(localized: "Le serveur refuse un fichier : il est trop volumineux.", bundle: .module))
        case .status: .refused
        }
    }
}
