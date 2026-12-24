public import Foundation

/// What the phone keeps for reading without a network (specs/mobile-offline.md). No setting: these are the values.
public struct OfflinePolicy: Sendable {
    /// Mail of the last days of every inbox and sent folder, and the starred ones whatever their age.
    public var days = 30
    /// What the cache takes at most, in bytes.
    public var totalBytes = 500_000_000
    /// An attachment kept on any network, and on an unmetered one.
    public var attachmentBytes = 5_000_000
    public var unmeteredAttachmentBytes = 25_000_000
    /// Less than this free on the phone: no new attachment.
    public var minFreeBytes: Int64 = 1_000_000_000
    /// Requests at a time.
    public var concurrency = 2
    /// Pages of 100 read per folder per pass.
    public var pages = 8
    /// Mails whose inline images are taken again by an ordinary read, per pass.
    public var repairs = 10

    public init() {}
}

/// What the phone is doing now, which decides what may be downloaded.
public struct OfflineConditions: Sendable {
    /// The network is metered (cellular, hotspot).
    public var metered = false
    /// Low Data Mode, Data Saver, or a low battery: bodies only, in the foreground only.
    public var saving = false
    /// The app is not on screen.
    public var background = false
    public var freeBytes: Int64 = .max

    public init(metered: Bool = false, saving: Bool = false, background: Bool = false, freeBytes: Int64 = .max) {
        self.metered = metered
        self.saving = saving
        self.background = background
        self.freeBytes = freeBytes
    }
}

public enum OfflinePlan {
    /// The messages of a list worth keeping: those of the last `days`, and the starred ones, newest first.
    public static func wanted(_ rows: [MessageSummary], now: Date, policy: OfflinePolicy = OfflinePolicy()) -> [MessageSummary] {
        let cutoff = now.addingTimeInterval(-Double(policy.days) * 86_400)
        return rows.filter { $0.isStarred || ($0.date ?? .distantPast) >= cutoff }
            .sorted { ($0.date ?? .distantPast) > ($1.date ?? .distantPast) }
    }

    public static func cutoff(now: Date, policy: OfflinePolicy = OfflinePolicy()) -> Date {
        now.addingTimeInterval(-Double(policy.days) * 86_400)
    }

    /// The attachments of a message to keep: none when saving data or short of room, else those under the size the
    /// network allows, the PDF and Wallet passes first.
    public static func attachments(
        of body: MessageBody, _ conditions: OfflineConditions, policy: OfflinePolicy = OfflinePolicy()
    ) -> [Attachment] {
        guard !conditions.saving, conditions.freeBytes >= policy.minFreeBytes else { return [] }
        let limit = conditions.metered ? policy.attachmentBytes : policy.unmeteredAttachmentBytes
        let fits = body.attachments.filter { $0.size <= limit && $0.size > 0 }
        return fits.filter(Self.isFirst) + fits.filter { !Self.isFirst($0) }
    }

    static func isFirst(_ attachment: Attachment) -> Bool {
        let name = attachment.filename.lowercased()
        return attachment.type.lowercased() == "application/pdf" || name.hasSuffix(".pdf") || name.hasSuffix(".pkpass")
            || attachment.type.lowercased() == "application/vnd.apple.pkpass"
    }
}

/// How a prefetching body answered.
public enum PrefetchedBody: Sendable, Equatable {
    case body(MessageBody)
    /// `204` with `X-Prefetch: later`: the server is not ready; try at the next pass.
    case later
    /// `429` or `503`: the server asks for less.
    case busy
    /// `204` with `X-Prefetch: repair`: its inline images are to be taken again, which only a read without `prefetch=1`
    /// does. Asked once for the mail, and ten times at most in a pass.
    case repair
    /// `204` with `X-Prefetch: never`: not for downloading ahead; not asked again.
    case never
    /// A `204` that says nothing known (an empty answer, a header of a newer server): nothing is kept from it.
    case unusable
}

/// What the keeper asks of the server; `PlimailClient` is one.
public protocol OfflineSource: Sendable {
    func accounts() async throws -> [MailAccount]
    func mailboxes(accountId: String) async throws -> [Mailbox]
    func messagePage(accountId: String, mailboxPath: String, limit: Int, cursor: String?) async throws -> MessagePage
    func message(id: String) async throws -> MessageDetail
    func prefetchBody(messageId: String) async throws -> PrefetchedBody
    /// The body as the reader asks for it, without `prefetch=1`. It does not mark the message read (`setRead` is apart).
    func body(messageId: String) async throws -> MessageBody
    func attachment(messageId: String, part: String, maxBytes: Int) async throws -> Data
}

/// One pass of downloading ahead: lists the inbox and sent folders, forgets what was deleted or moved, then keeps
/// the bodies and the attachments of what is missing, two requests at a time. Never marks anything read (it only
/// reads), never loads a remote image, and stops for the account at a `later`, a `429` or a `503`.
public struct OfflineKeeper: Sendable {
    public struct Report: Sendable, Equatable {
        public var keptMessages = 0
        public var keptAttachments = 0
        public var dropped = 0
        /// Why it stopped before the end, if it did.
        public var stopped: Stop?

        public enum Stop: Sendable, Equatable { case later, busy, waiting, closed, space, refused }
        /// Ordinary reads made for a `repair`.
        public var repaired = 0
    }

    let source: any OfflineSource
    let cache: MailCache
    let policy: OfflinePolicy
    /// True while the user waits for something on screen: nothing is asked then.
    let userWaiting: @Sendable () async -> Bool

    public init(
        source: any OfflineSource, cache: MailCache, policy: OfflinePolicy = OfflinePolicy(),
        userWaiting: @escaping @Sendable () async -> Bool = { false }
    ) {
        self.source = source
        self.cache = cache
        self.policy = policy
        self.userWaiting = userWaiting
    }

    /// The server refused the session (a `401` in JSON): the mail kept ahead and opened goes at once, without waiting for
    /// the app to be opened.
    static func isRefused(_ error: any Error) -> Bool {
        if case PlimailError.unauthorized = error { return true }
        return false
    }

    private func refuse(_ report: inout Report) {
        report.stopped = .refused
        MailCache.purge(root: cache.root)
    }

    /// Counts the repairs of one pass, which several downloads share.
    private final class RepairBudget: @unchecked Sendable {
        private let lock = NSLock()
        private var left: Int
        private(set) var used = 0
        init(_ left: Int) { self.left = left }
        func take() -> Bool {
            lock.withLock {
                guard left > 0 else { return false }
                left -= 1
                used += 1
                return true
            }
        }
    }

    public func run(conditions: OfflineConditions, now: Date = .now) async -> Report {
        let budget = RepairBudget(policy.repairs)
        var report = Report()
        // Low Data Mode or a low battery: in the foreground only.
        guard !(conditions.saving && conditions.background) else { return report }
        let accounts: [MailAccount]
        do { accounts = try await source.accounts() } catch {
            if Self.isRefused(error) { refuse(&report) }
            return report
        }
        await cache.expireKept(before: OfflinePlan.cutoff(now: now, policy: policy))
        for account in accounts {
            guard cache.isOpen else { report.stopped = .closed; return report }
            guard !Task.isCancelled else { report.stopped = .waiting; return report }
            let boxes: [Mailbox]
            do { boxes = try await source.mailboxes(accountId: account.id) } catch {
                if Self.isRefused(error) { refuse(&report); return report }
                continue
            }
            var stop: Report.Stop?
            for box in boxes where box.role == .inbox || box.role == .sent {
                guard await !userWaiting() else { report.stopped = .waiting; return report }
                let rows: (messages: [MessageSummary], reached: Date)
                do {
                    guard let listed = try await list(account.id, box.path) else { continue }
                    rows = listed
                } catch {
                    if Self.isRefused(error) { refuse(&report) }
                    return report
                }
                report.dropped += await cache.dropGone(
                    accountId: account.id, folder: box.path, present: Set(rows.messages.map(\.id)), reached: rows.reached)
                stop = await keep(
                    OfflinePlan.wanted(rows.messages, now: now, policy: policy), folder: box.path, conditions, budget, &report)
                if stop != nil { break }
            }
            if let stop {
                report.stopped = stop
                if stop == .refused { refuse(&report) }
                // One account asking for less does not stop the others; nothing else goes on.
                if stop != .later && stop != .busy { return report }
            }
        }
        await cache.trim(to: policy.totalBytes)
        return report
    }

    /// The folder's newest messages, as far back as the days kept (or the pages allowed), and the oldest date reached.
    private func list(_ accountId: String, _ path: String) async throws -> (messages: [MessageSummary], reached: Date)? {
        var messages: [MessageSummary] = []
        var cursor: String?
        let cutoff = OfflinePlan.cutoff(now: .now, policy: policy)
        var reached = Date.distantFuture
        for _ in 0..<policy.pages {
            let page: MessagePage
            do { page = try await source.messagePage(accountId: accountId, mailboxPath: path, limit: 100, cursor: cursor) } catch {
                if Self.isRefused(error) { throw error }
                return messages.isEmpty ? nil : (messages, reached)
            }
            messages += page.messages
            if let oldest = page.messages.compactMap(\.date).min() { reached = min(reached, oldest) }
            guard let next = page.nextCursor, !page.messages.isEmpty, reached > cutoff else {
                // The end of the folder: everything older is gone from the list, and from the phone.
                if page.nextCursor == nil { reached = .distantPast }
                return (messages, reached)
            }
            cursor = next
        }
        return (messages, reached)
    }

    /// Keeps `rows` two at a time; the reason it stopped early, else nil.
    private func keep(
        _ rows: [MessageSummary], folder: String, _ conditions: OfflineConditions, _ budget: RepairBudget,
        _ report: inout Report
    ) async -> Report.Stop? {
        var pending = rows[...]
        while !pending.isEmpty {
            guard cache.isOpen else { return .closed }
            guard !Task.isCancelled, await !userWaiting() else { return .waiting }
            let batch = Array(pending.prefix(policy.concurrency))
            pending = pending.dropFirst(batch.count)
            let outcomes = await withTaskGroup(of: Outcome.self) { group in
                for row in batch { group.addTask { await one(row, folder: folder, conditions, budget) } }
                var all: [Outcome] = []
                for await outcome in group { all.append(outcome) }
                return all
            }
            report.repaired = budget.used
            for outcome in outcomes {
                report.keptMessages += outcome.messages
                report.keptAttachments += outcome.attachments
            }
            if let stop = outcomes.compactMap(\.stop).first { return stop }
        }
        return nil
    }

    private struct Outcome: Sendable {
        var messages = 0
        var attachments = 0
        var stop: Report.Stop?
    }

    private func one(
        _ row: MessageSummary, folder: String, _ conditions: OfflineConditions, _ budget: RepairBudget
    ) async -> Outcome {
        var outcome = Outcome()
        guard cache.isOpen else { outcome.stop = .closed; return outcome }
        if await cache.isMessageSkipped(id: row.id) { return outcome }
        var detail: MessageDetail
        var body: MessageBody
        let known = await cache.hasKept(id: row.id, accountId: row.accountId, folder: folder)
        if known {
            // Nothing to see to: no attachment (the row says so), or every one was already seen to on this kind of network.
            // The message is not read and decoded again at every pass.
            guard row.hasAttachments, await !cache.attachmentsDone(id: row.id, metered: conditions.metered) else { return outcome }
            guard let kept = await cache.message(id: row.id) else { return outcome }
            detail = kept.detail
            body = kept.body
        } else {
            let loaded: MessageDetail
            do { loaded = try await source.message(id: row.id) } catch {
                if Self.isRefused(error) { outcome.stop = .refused }
                return outcome
            }
            let fetched: PrefetchedBody
            do { fetched = try await source.prefetchBody(messageId: row.id) } catch {
                if Self.isRefused(error) { outcome.stop = .refused }
                return outcome
            }
            switch fetched {
            case .body(let found): body = found
            case .later: outcome.stop = .later; return outcome
            case .busy: outcome.stop = .busy; return outcome
            case .never:
                await cache.skipMessage(id: row.id, date: row.date)
                return outcome
            case .unusable: return outcome
            case .repair:
                // Its inline images are to be taken again: one ordinary read of this mail, which marks nothing read.
                // Ten a pass; past them the mail waits for the next one.
                guard budget.take(), let again = try? await source.body(messageId: row.id) else { return outcome }
                body = again
            }
            detail = loaded
            await cache.keep(detail, body: body, folder: folder, starred: row.isStarred)
            outcome.messages = 1
        }
        var complete = true
        let date = detail.date ?? row.date
        for attachment in OfflinePlan.attachments(of: body, conditions, policy: policy) {
            guard await !userWaiting() else { outcome.stop = .waiting; return outcome }
            guard cache.isOpen else { outcome.stop = .closed; return outcome }
            if await cache.hasAttachment(messageId: row.id, part: attachment.part) { continue }
            if await cache.isSkipped(messageId: row.id, part: attachment.part) { continue }
            // Decided before downloading: what does not fit (newest first, so the older ones give way) is left out for good.
            let room = await cache.makeRoom(for: max(attachment.size, 0), newerThan: date, limit: policy.totalBytes)
            guard room else {
                await cache.skipAttachment(messageId: row.id, part: attachment.part, date: date)
                continue
            }
            let limit = conditions.metered ? policy.attachmentBytes : policy.unmeteredAttachmentBytes
            let data: Data
            do { data = try await source.attachment(messageId: row.id, part: attachment.part, maxBytes: limit) } catch {
                if Self.isRefused(error) { outcome.stop = .refused; return outcome }
                complete = false
                continue
            }
            guard !data.isEmpty else { complete = false; continue }
            await cache.keepAttachment(data, messageId: row.id, part: attachment.part, date: date)
            outcome.attachments += 1
        }
        // Not when attachments were not wanted at all (saving mode, little room left): a later pass does them.
        let wanted = !conditions.saving && conditions.freeBytes >= policy.minFreeBytes
        if complete, wanted, cache.isOpen { await cache.markAttachmentsDone(id: row.id, metered: conditions.metered, date: date) }
        return outcome
    }
}

extension MailCache {
    /// False once the cache was purged (sign-out, refused session): it writes nothing more.
    public nonisolated var isOpen: Bool { Self.purges.count(root) == generation }
}
