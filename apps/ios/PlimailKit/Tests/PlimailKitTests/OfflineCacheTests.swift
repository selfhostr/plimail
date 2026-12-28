import Foundation
import HTTPTypes
import OpenAPIRuntime
import PlimailKitTesting
import Testing

@testable import PlimailKit

private let server = URL(string: "https://mail.example.org")!
private let now = Date(timeIntervalSince1970: 1_800_000_000)

private func root() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("offline-\(UUID().uuidString)", isDirectory: true)
}

private func day(_ ago: Double) -> Date { now.addingTimeInterval(-ago * 86_400) }

private func row(_ id: String, ago: Double, starred: Bool = false, files: Bool = false) -> MessageSummary {
    MessageSummary(
        id: id, accountId: "a", subject: id, fromName: "Air", fromEmail: "air@example.org", date: day(ago), snippet: "",
        isRead: false, isStarred: starred, hasAttachments: files)
}

private func pass(_ size: Int = 4000) -> PlimailKit.Attachment {
    PlimailKit.Attachment(part: "2", filename: "boarding.pdf", type: "application/pdf", size: size)
}

@Suite struct OfflineKept {
    @Test func pastTheTotalTheAttachmentsOfTheOldestMessageGoFirstThenBodies() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        for (id, ago) in [("old", 20.0), ("mid", 10.0), ("new", 1.0)] {
            let detail = MessageDetail(
                id: id, accountId: "a", accountEmail: "me@example.org", folder: "INBOX", subject: id, from: nil, to: [],
                date: day(ago), isRead: false)
            await cache.keep(detail, body: MessageBody(html: "x", text: "x"), folder: "INBOX", starred: false)
            await cache.keepAttachment(Data(repeating: 1, count: 100_000), messageId: id, part: "2", date: day(ago))
        }
        let before = await cache.usage()
        // Room for two attachments and the bodies.
        await cache.trim(to: before - 150_000)
        #expect(await cache.keptAttachment(messageId: "old", part: "2") == nil)
        #expect(await cache.keptAttachment(messageId: "mid", part: "2") == nil)
        #expect(await cache.keptAttachment(messageId: "new", part: "2") != nil)
        #expect(await cache.message(id: "old") != nil)
        // Less than the bodies alone: the oldest body goes too.
        await cache.trim(to: await cache.usage() - 100_000 - 1)
        #expect(await cache.message(id: "old") == nil)
        #expect(await cache.message(id: "new") != nil)
    }

    @Test func mailPastThirtyDaysExpiresButStarredStays() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        for (id, ago, star) in [("old", 40.0, false), ("star", 40.0, true), ("new", 1.0, false)] {
            let detail = MessageDetail(
                id: id, accountId: "a", accountEmail: "me@example.org", folder: "INBOX", subject: id, from: nil, to: [],
                date: day(ago), isRead: false)
            await cache.keep(detail, body: MessageBody(html: "x", text: "x"), folder: "INBOX", starred: star)
        }
        await cache.expireKept(before: now.addingTimeInterval(-30 * 86_400))
        #expect(await cache.message(id: "old") == nil)
        #expect(await cache.message(id: "star") != nil)
        #expect(await cache.message(id: "new") != nil)
    }

    // 7. Upgrade: what 0.1.34 wrote (a session, an opened message, a list) reads as before.
    @Test func whatTheEarlierVersionKeptStillReads() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let old = MailCache(root: dir, serverURL: server, userId: "u")
        MailCache.saveSession(
            MailCache.Session(serverURL: server, user: User(id: "u", username: "a", displayName: "A"), lock: LockSettings(hasPin: true, minutes: 5)),
            root: dir)
        let detail = MessageDetail(
            id: "o1", accountId: "a", accountEmail: "me@example.org", folder: "INBOX", subject: "o1", from: nil, to: [], date: nil, isRead: true)
        await old.save(detail, body: MessageBody(html: "<p>o</p>", text: "o"))
        let inbox = MessageFeed.Source(accountId: "a", path: "INBOX")
        var feed = MessageFeed(sources: [inbox])
        feed.add(MessagePage(messages: [row("m1", ago: 1)], nextCursor: nil), from: inbox)
        await old.save(feed)
        // The new code opens the same folder.
        let upgraded = MailCache(root: dir, serverURL: server, userId: "u")
        #expect(MailCache.session(root: dir)?.user.id == "u")
        #expect(await upgraded.message(id: "o1")?.body.text == "o")
        #expect(await upgraded.feed(for: [inbox])?.messages.map(\.id) == ["m1"])
    }
}
