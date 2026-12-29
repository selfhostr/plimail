import Foundation
import Testing

@testable import PlimailKit

/// What a launch shows at its first frame, from the phone alone.
@Suite struct MailCacheOpening {
    private let server = URL(string: "https://mail.example.org")!

    private func cache(_ user: String = "u1", root: URL) -> MailCache { MailCache(root: root, serverURL: server, userId: user) }

    private func root() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("opening-\(UUID().uuidString)", isDirectory: true)
    }

    private func account(_ id: String) -> MailAccount {
        MailAccount(id: id, name: id, email: "\(id)@example.org", color: "#112233", hasError: false)
    }

    private func message(_ id: String, account: String, day: Int) -> MessageSummary {
        MessageSummary(
            id: id, accountId: account, subject: id, fromName: "Alex", fromEmail: "alex@example.org",
            date: Date(timeIntervalSince1970: Double(day) * 86400), snippet: "…", isRead: true)
    }

    /// Two accounts, their inboxes and one folder, as the server gave them.
    private func fill(_ cache: MailCache) async {
        await cache.save(accounts: [account("a"), account("b")])
        await cache.save(mailboxes: [Mailbox(id: "a-Sent", accountId: "a", path: "Sent", name: "Sent", role: .sent)], accountId: "a")
        for (id, path, day) in [("a", "INBOX", 1), ("b", "INBOX", 2), ("a", "Sent", 3)] {
            let source = MessageFeed.Source(accountId: id, path: path)
            var feed = MessageFeed(sources: [source])
            feed.add(MessagePage(messages: [message("\(id)-\(path)", account: id, day: day)], nextCursor: nil), from: source)
            await cache.save(feed)
        }
    }

    @Test func theViewTheUserLeftComesBackWithItsList() async {
        let root = root()
        defer { MailCache.purge(root: root) }
        let cache = cache(root: root)
        await fill(cache)
        let all = cache.opening(serverURL: server, userId: "u1", view: .all)
        #expect(all?.view == .all && all?.feed?.messages.map(\.id) == ["b-INBOX", "a-INBOX"])
        let one = cache.opening(serverURL: server, userId: "u1", view: .account("b"))
        #expect(one?.view == .account("b") && one?.feed?.messages.map(\.id) == ["b-INBOX"])
        let folder = cache.opening(serverURL: server, userId: "u1", view: .mailbox(accountId: "a", path: "Sent"))
        #expect(folder?.feed?.messages.map(\.id) == ["a-Sent"])
        guard case .mailbox(let box)? = folder?.view else { Issue.record("not the folder"); return }
        #expect(box.role == .sent && folder?.mailboxes["a"]?.count == 1)
    }

    @Test func aViewThatIsGoneFallsBackAsTheListDoes() async {
        let root = root()
        defer { MailCache.purge(root: root) }
        let cache = cache(root: root)
        await fill(cache)
        #expect(cache.opening(serverURL: server, userId: "u1", view: nil)?.view == .account("a"))
        #expect(cache.opening(serverURL: server, userId: "u1", view: .account("gone"))?.view == .account("a"))
        #expect(cache.opening(serverURL: server, userId: "u1", view: .mailbox(accountId: "a", path: "Gone"))?.view == .account("a"))
    }

    @Test func labelsAndTheShapeOfTheListComeWithIt() async {
        let root = root()
        defer { MailCache.purge(root: root) }
        let cache = cache(root: root)
        await fill(cache)
        #expect(cache.opening(serverURL: server, userId: "u1", view: .all)?.conversationsTogether == true)
        await cache.save(labels: [MailLabel(id: "l", name: "Lac", color: "#445566")])
        await cache.save(conversationsTogether: false)
        let read = OpeningRead(root: root, serverURL: server, userId: "u1", view: .all).value()
        #expect(read?.labels.map(\.name) == ["Lac"] && read?.conversationsTogether == false)
    }

    /// Nobody else's: another user of the phone, another server, or anything after the sign-out.
    @Test func nothingOfSomebodyElse() async {
        let root = root()
        defer { MailCache.purge(root: root) }
        await fill(cache(root: root))
        #expect(cache("u2", root: root).opening(serverURL: server, userId: "u2", view: .all) == nil)
        let other = URL(string: "https://other.example.org")!
        #expect(MailCache(root: root, serverURL: other, userId: "u1").opening(serverURL: other, userId: "u1", view: .all) == nil)
        MailCache.purge(root: root)
        #expect(OpeningRead(root: root, serverURL: server, userId: "u1", view: .all).value() == nil)
    }
}
