import Foundation
import HTTPTypes
import OpenAPIRuntime
import Testing

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

@testable import PlimailKit

private let server = URL(string: "https://mail.example.org")!

private func temporaryRoot() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("mailcache-\(UUID().uuidString)", isDirectory: true)
}

private func message(_ id: String, account: String = "a", day: Int) -> MessageSummary {
    MessageSummary(
        id: id, accountId: account, subject: id, fromName: "Alex", fromEmail: "alex@example.org",
        date: Date(timeIntervalSince1970: Double(day) * 86400), snippet: "…", isRead: day.isMultiple(of: 2))
}

/// A feed as the server answered it: one first page per source.
private func served(_ pages: [(MessageFeed.Source, [MessageSummary])]) -> MessageFeed {
    var feed = MessageFeed(sources: pages.map(\.0))
    for (source, messages) in pages { feed.add(MessagePage(messages: messages, nextCursor: "next"), from: source) }
    return feed
}

private func opened(_ id: String) -> (MessageDetail, MessageBody) {
    (
        MessageDetail(
            id: id, accountId: "a", accountEmail: "me@example.org", folder: "INBOX", subject: id,
            from: MailAddress(name: "Alex", email: "alex@example.org"), to: [], date: nil, isRead: true),
        MessageBody(html: "<p>\(id)</p>", text: id, attachments: [Attachment(part: "2", filename: "a.pdf", type: "application/pdf", size: 3)])
    )
}

private let alex = MailCache.Session(
    serverURL: server, user: User(id: "u1", username: "alex", displayName: "Alex"),
    lock: LockSettings(hasPin: true, minutes: 5))

/// A cache for user `userId`, with Alex's session kept.
private func signedInCache(
    _ root: URL, userId: String = "u1", serverURL: URL = server, limits: MailCache.Limits = .init()
) -> MailCache {
    MailCache.saveSession(alex, root: root)
    return MailCache(root: root, serverURL: serverURL, userId: userId, limits: limits)
}

@Suite struct OfflineCache {
    let inbox = MessageFeed.Source(accountId: "a", path: "INBOX")

    @Test func aListComesBackAsTheServerSentIt() async {
        let root = temporaryRoot()
        defer { MailCache.purge(root: root) }
        let cache = signedInCache(root)
        let feed = served([(inbox, [message("m2", day: 2), message("m1", day: 1)])])
        await cache.save(feed)
        let kept = await cache.feed(for: [inbox])
        #expect(kept?.messages == feed.messages)
        // Nothing to page through: every kept message shows.
        #expect(kept?.visible.map(\.id) == ["m2", "m1"])
        #expect(kept?.hasMore == false)
    }

    @Test func theServersNextAnswerReplacesTheList() async {
        let root = temporaryRoot()
        defer { MailCache.purge(root: root) }
        let cache = signedInCache(root)
        await cache.save(served([(inbox, [message("m2", day: 2), message("m1", day: 1)])]))
        // m1 was deleted elsewhere, m3 arrived.
        await cache.save(served([(inbox, [message("m3", day: 3), message("m2", day: 2)])]))
        #expect(await cache.feed(for: [inbox])?.messages.map(\.id) == ["m3", "m2"])
    }

    @Test func aFeedReadFromTheCacheIsNotWrittenBack() async {
        let root = temporaryRoot()
        defer { MailCache.purge(root: root) }
        let cache = signedInCache(root)
        await cache.save(served([(inbox, [message("m1", day: 1)])]))
        var stale = MessageFeed(sources: [inbox])
        stale.messages = []
        await cache.save(stale)
        #expect(await cache.feed(for: [inbox])?.messages.map(\.id) == ["m1"])
    }

    @Test func eachMailboxKeepsItsNewestMessagesUpToTheLimit() async {
        let root = temporaryRoot()
        defer { MailCache.purge(root: root) }
        let cache = signedInCache(root, limits: .init(messagesPerMailbox: 3, bodies: 2))
        await cache.save(served([(inbox, (1...5).reversed().map { message("m\($0)", day: $0) })]))
        #expect(await cache.feed(for: [inbox])?.messages.map(\.id) == ["m5", "m4", "m3"])
    }

    @Test func theUnifiedInboxKeepsEachAccountApart() async {
        let root = temporaryRoot()
        defer { MailCache.purge(root: root) }
        let cache = signedInCache(root)
        let other = MessageFeed.Source(accountId: "b", path: "INBOX")
        await cache.save(served([(inbox, [message("a1", day: 1)]), (other, [message("b2", account: "b", day: 2)])]))
        #expect(await cache.feed(for: [inbox, other])?.messages.map(\.id) == ["b2", "a1"])
        #expect(await cache.feed(for: [other])?.messages.map(\.id) == ["b2"])
        let folder = MessageFeed.Source(accountId: "a", path: "Projets/2026 été")
        #expect(await cache.feed(for: [folder]) == nil)
        await cache.save(served([(folder, [message("f1", day: 4)])]))
        #expect(await cache.feed(for: [folder])?.messages.map(\.id) == ["f1"])
        #expect(await cache.feed(for: [inbox])?.messages.map(\.id) == ["a1"])
    }

    @Test func onlyTheLatestOpenedBodiesStay() async {
        let root = temporaryRoot()
        defer { MailCache.purge(root: root) }
        let cache = signedInCache(root, limits: .init(messagesPerMailbox: 10, bodies: 2))
        for id in ["x", "y"] {
            let (detail, body) = opened(id)
            await cache.save(detail, body: body)
        }
        // Opening x again makes y the oldest: z pushes y out.
        let (x, xBody) = opened("x")
        await cache.save(x, body: xBody)
        let (z, zBody) = opened("z")
        await cache.save(z, body: zBody)
        #expect(await cache.message(id: "y") == nil)
        #expect(await cache.message(id: "x") == MailCache.OpenedMessage(detail: x, body: xBody))
        #expect(await cache.message(id: "z")?.body.attachments.first?.filename == "a.pdf")
    }

    @Test func aBodyTooLargeIsNotKept() async {
        let root = temporaryRoot()
        defer { MailCache.purge(root: root) }
        let cache = signedInCache(root, limits: .init(messagesPerMailbox: 10, bodies: 5, bodyBytes: 4_000))
        let (small, smallBody) = opened("s")
        await cache.save(small, body: smallBody)
        let (big, bigBody) = opened("b")
        await cache.save(big, body: bigBody)
        #expect(await cache.message(id: "b") != nil)
        // Opened again with its images inline: the copy kept before goes too, the other message stays.
        let inline = MessageBody(html: "<img src=\"data:image/png;base64,\(String(repeating: "A", count: 8_000))\">", text: nil)
        await cache.save(big, body: inline)
        #expect(await cache.message(id: "b") == nil)
        #expect(await cache.message(id: "s") == MailCache.OpenedMessage(detail: small, body: smallBody))
    }

    @Test func accountsAndMailboxesComeBack() async {
        let root = temporaryRoot()
        defer { MailCache.purge(root: root) }
        let cache = signedInCache(root)
        let accounts = [MailAccount(id: "a", name: "Perso", email: "me@example.org", color: "#336699")]
        let boxes = [
            Mailbox(id: "1", accountId: "a", path: "INBOX", name: "INBOX", role: .inbox, unreadCount: 2),
            Mailbox(id: "2", accountId: "a", path: "Archives/2026", name: "2026", role: .other, isHidden: true),
        ]
        await cache.save(accounts: accounts)
        await cache.save(mailboxes: boxes, accountId: "a")
        #expect(await cache.accounts() == accounts)
        #expect(await cache.mailboxes(accountId: "a") == boxes)
        #expect(await cache.mailboxes(accountId: "b") == nil)
    }

    @Test func anotherUserSeesNoneOfIt() async {
        let root = temporaryRoot()
        defer { MailCache.purge(root: root) }
        await signedInCache(root).save(served([(inbox, [message("m1", day: 1)])]))
        #expect(await signedInCache(root, userId: "u2").feed(for: [inbox]) == nil)
        let elsewhere = URL(string: "https://other.example.org")!
        #expect(await signedInCache(root, serverURL: elsewhere).feed(for: [inbox]) == nil)
    }

    @Test func thePurgeForgetsTheSessionAndTheMail() async {
        let root = temporaryRoot()
        defer { MailCache.purge(root: root) }
        let cache = signedInCache(root)
        #expect(MailCache.session(root: root) == alex)
        await cache.save(served([(inbox, [message("m1", day: 1)])]))
        let (detail, body) = opened("m1")
        await cache.save(detail, body: body)
        MailCache.purge(root: root)
        #expect(MailCache.session(root: root) == nil)
        #expect(await cache.feed(for: [inbox]) == nil)
        #expect(await cache.message(id: "m1") == nil)
        #expect(!FileManager.default.fileExists(atPath: root.path))
        // A list that comes back from the server after the sign-out is not kept.
        await cache.save(served([(inbox, [message("m2", day: 2)])]))
        #expect(await cache.feed(for: [inbox]) == nil)
        #expect(!FileManager.default.fileExists(atPath: root.path))
    }

    @Test func aDamagedFileIsMissing() async throws {
        let root = temporaryRoot()
        defer { MailCache.purge(root: root) }
        MailCache.saveSession(alex, root: root)
        try Data("{".utf8).write(to: root.appendingPathComponent("session.json"))
        #expect(MailCache.session(root: root) == nil)
    }
}

/// A phone without a network: every request fails as URLSession fails then.
private struct NoNetwork: ClientTransport {
    func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws
        -> (HTTPResponse, HTTPBody?)
    {
        throw URLError(.notConnectedToInternet)
    }
}

@Suite struct NetworkErrors {
    /// The app tells "offline" from "refused" by the URLError, which the generated client wraps.
    @Test func theURLErrorBehindAFailedCallIsFound() async {
        let client = PlimailClient(serverURL: server, store: InMemoryCredentialStore(), transport: NoNetwork())
        do {
            _ = try await client.accounts()
            Issue.record("no network, no accounts")
        } catch {
            #expect(PlimailClient.networkError(error)?.code == .notConnectedToInternet)
        }
        #expect(PlimailClient.networkError(PlimailError.unauthorized(nil)) == nil)
    }
}
