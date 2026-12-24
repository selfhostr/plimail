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

/// A server of two mailboxes that records what it was asked.
private final class FakeSource: OfflineSource, @unchecked Sendable {
    var rows: [MessageSummary]
    var bodies: [String: MessageBody] = [:]
    var answers: [String: PrefetchedBody] = [:]
    var attachmentData: [String: Data] = [:]
    var fetchedBodies: [String] = []
    /// The mails read again without `prefetch=1`, and what that read gives.
    var plainReads: [String] = []
    var plainBodies: [String: MessageBody] = [:]
    var fetchedAttachments: [String] = []
    var calls: [String] = []
    var onBody: (() async -> Void)?
    /// The calls that answer "session refused" (a `401` in JSON): `accounts`, `body`, `attachment`.
    var refuses: Set<String> = []
    private let lock = NSLock()

    init(_ rows: [MessageSummary]) { self.rows = rows }

    private func note(_ call: String) { lock.withLock { calls.append(call) } }

    func accounts() async throws -> [MailAccount] {
        if refuses.contains("accounts") { throw PlimailError.unauthorized(nil) }
        return [MailAccount(id: "a", name: "A", email: "me@example.org", color: "#000000")]
    }
    func mailboxes(accountId: String) async throws -> [Mailbox] {
        [Mailbox(id: "i", accountId: "a", path: "INBOX", name: "INBOX", role: .inbox),
         Mailbox(id: "t", accountId: "a", path: "Trash", name: "Trash", role: .trash)]
    }
    func messagePage(accountId: String, mailboxPath: String, limit: Int, cursor: String?) async throws -> MessagePage {
        note("page \(mailboxPath)")
        return MessagePage(messages: mailboxPath == "INBOX" ? rows : [], nextCursor: nil)
    }
    func message(id: String) async throws -> MessageDetail {
        note("message \(id)")
        let found = rows.first { $0.id == id }
        return MessageDetail(
            id: id, accountId: "a", accountEmail: "me@example.org", folder: "INBOX", subject: id,
            from: MailAddress(name: "Air", email: "air@example.org"), to: [], date: found?.date, isRead: found?.isRead ?? false)
    }
    func prefetchBody(messageId: String) async throws -> PrefetchedBody {
        note("body \(messageId)")
        lock.withLock { fetchedBodies.append(messageId) }
        await onBody?()
        if refuses.contains("body") { throw PlimailError.unauthorized(nil) }
        return answers[messageId] ?? .body(bodies[messageId] ?? MessageBody(html: "<p>\(messageId)</p>", text: messageId))
    }
    func body(messageId: String) async throws -> MessageBody {
        note("plain \(messageId)")
        lock.withLock { plainReads.append(messageId) }
        return plainBodies[messageId] ?? MessageBody(html: "<p>again</p>", text: messageId)
    }
    func attachment(messageId: String, part: String, maxBytes: Int) async throws -> Data {
        note("attachment \(messageId)/\(part)")
        lock.withLock { fetchedAttachments.append("\(messageId)/\(part)") }
        return attachmentData["\(messageId)/\(part)"] ?? Data(repeating: 7, count: 1000)
    }
}

private func keeper(_ source: FakeSource, _ cache: MailCache, policy: OfflinePolicy = OfflinePolicy()) -> OfflineKeeper {
    OfflineKeeper(source: source, cache: cache, policy: policy)
}

@Suite struct OfflineKeeping {
    // 1. A message never opened, with a PDF: kept, then read by a cache opened afresh (the app killed and launched).
    @Test func aMessageNeverOpenedAndItsPdfAreThereAfterARestart() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("m1", ago: 0.2, files: true)])
        source.bodies["m1"] = MessageBody(html: "<p>Gate 12</p>", text: "Gate 12", attachments: [pass()])
        source.attachmentData["m1/2"] = Data("%PDF-1.7 pass".utf8)
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        let report = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(report.keptMessages == 1 && report.keptAttachments == 1)

        let reopened = MailCache(root: dir, serverURL: server, userId: "u")
        let kept = await reopened.message(id: "m1")
        #expect(kept?.body.text == "Gate 12")
        #expect(await reopened.keptAttachment(messageId: "m1", part: "2") == Data("%PDF-1.7 pass".utf8))
    }

    // 3. Downloads leave the message unread: the keeper only reads, and what it kept still says unread.
    @Test func aDownloadNeverMarksAnythingRead() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("m1", ago: 1), row("m2", ago: 2)])
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        _ = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(source.calls.allSatisfy { $0.hasPrefix("page") || $0.hasPrefix("message") || $0.hasPrefix("body") || $0.hasPrefix("attachment") })
        #expect(await cache.message(id: "m1")?.detail.isRead == false)
    }

    @Test func onlyTheLastThirtyDaysAndTheStarredAreKept() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("new", ago: 2), row("edge", ago: 29), row("old", ago: 31), row("star", ago: 90, starred: true)])
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        _ = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(Set(source.fetchedBodies) == ["new", "edge", "star"])
    }

    @Test func junkAndTrashAreNotListed() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("m1", ago: 1)])
        _ = await keeper(source, MailCache(root: dir, serverURL: server, userId: "u")).run(conditions: OfflineConditions(), now: now)
        #expect(!source.calls.contains("page Trash"))
    }

    // 5. Limits.
    @Test func aLargeFileWaitsForAnUnmeteredNetwork() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("m1", ago: 1, files: true)])
        source.bodies["m1"] = MessageBody(html: "x", text: "x", attachments: [pass(12_000_000)])
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        _ = await keeper(source, cache).run(conditions: OfflineConditions(metered: true), now: now)
        #expect(source.fetchedAttachments.isEmpty)
        _ = await keeper(source, cache).run(conditions: OfflineConditions(metered: false), now: now)
        #expect(source.fetchedAttachments == ["m1/2"])
    }

    @Test func aFileOverTwentyFiveMegabytesIsNeverKept() {
        let body = MessageBody(html: nil, text: nil, attachments: [pass(26_000_000), pass(25_000_000)])
        #expect(OfflinePlan.attachments(of: body, OfflineConditions()).map(\.size) == [25_000_000])
        #expect(OfflinePlan.attachments(of: body, OfflineConditions(metered: true)).isEmpty)
    }

    @Test func pdfAndPassesComeFirst() {
        let body = MessageBody(html: nil, text: nil, attachments: [
            PlimailKit.Attachment(part: "2", filename: "photo.jpg", type: "image/jpeg", size: 10),
            PlimailKit.Attachment(part: "3", filename: "ticket.pkpass", type: "application/octet-stream", size: 10),
            PlimailKit.Attachment(part: "4", filename: "bill.pdf", type: "application/pdf", size: 10),
        ])
        #expect(OfflinePlan.attachments(of: body, OfflineConditions()).map(\.part) == ["3", "4", "2"])
    }

    @Test func dataSavingKeepsBodiesOnlyAndOnlyInTheForeground() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("m1", ago: 1, files: true)])
        source.bodies["m1"] = MessageBody(html: "x", text: "x", attachments: [pass()])
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        let background = await keeper(source, cache).run(conditions: OfflineConditions(saving: true, background: true), now: now)
        #expect(source.calls.isEmpty && background.keptMessages == 0)
        let foreground = await keeper(source, cache).run(conditions: OfflineConditions(saving: true), now: now)
        #expect(foreground.keptMessages == 1 && foreground.keptAttachments == 0)
    }

    @Test func lessThanOneGigabyteFreeKeepsNoNewAttachment() {
        let body = MessageBody(html: nil, text: nil, attachments: [pass()])
        #expect(OfflinePlan.attachments(of: body, OfflineConditions(freeBytes: 999_000_000)).isEmpty)
        #expect(OfflinePlan.attachments(of: body, OfflineConditions(freeBytes: 1_000_000_000)).count == 1)
    }

    @Test func laterStopsThePassForTheAccount() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("m1", ago: 1), row("m2", ago: 2), row("m3", ago: 3), row("m4", ago: 4)])
        source.answers["m1"] = .later
        source.answers["m2"] = .later
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        let report = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(report.stopped == .later)
        // The first two went together; nothing after them was asked (no loop, no retry).
        #expect(source.fetchedBodies.count == 2)
    }

    // "repair": the server wants the inline images taken again, which only a read without prefetch=1 does.
    @Test func aRepairIsReadAgainOnceWithoutPrefetchAndItsInlineImageIsKept() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("m1", ago: 0.2)])
        source.answers["m1"] = .repair
        let image = #"<img src="data:image/png;base64,iVBORw0KGgo=">"#
        source.plainBodies["m1"] = MessageBody(html: "<p>Code</p>\(image)", text: "Code")
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        let report = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(source.plainReads == ["m1"])
        #expect(report.keptMessages == 1 && report.repaired == 1)
        let reopened = MailCache(root: dir, serverURL: server, userId: "u")
        #expect(await reopened.message(id: "m1")?.body.html?.contains("data:image/png") == true)
        // Kept now: a second pass does not ask again.
        _ = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(source.plainReads == ["m1"] && source.fetchedBodies == ["m1"])
    }

    @Test func atMostTenRepairsAPass() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let rows = (1...14).map { row("m\($0)", ago: Double($0) / 10) }
        let source = FakeSource(rows)
        for item in rows { source.answers[item.id] = .repair }
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        let report = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(source.plainReads.count == 10 && report.repaired == 10 && report.keptMessages == 10)
        // The other four wait for the next pass, which takes them.
        _ = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(source.plainReads.count == 14)
    }

    @Test func busyStopsThePassToo() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("m1", ago: 1), row("m2", ago: 2), row("m3", ago: 3)])
        source.answers["m1"] = .busy
        source.answers["m2"] = .busy
        let report = await keeper(source, MailCache(root: dir, serverURL: server, userId: "u")).run(conditions: OfflineConditions(), now: now)
        #expect(report.stopped == .busy)
        #expect(source.fetchedBodies.count == 2)
    }

    @Test func atMostTwoRequestsAtATime() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource((1...8).map { row("m\($0)", ago: Double($0)) })
        let live = Counter()
        source.onBody = {
            await live.enter()
            try? await Task.sleep(for: .milliseconds(20))
            await live.leave()
        }
        _ = await keeper(source, MailCache(root: dir, serverURL: server, userId: "u")).run(conditions: OfflineConditions(), now: now)
        #expect(await live.peak == 2)
    }

    @Test func nothingIsAskedWhileTheUserWaits() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("m1", ago: 1)])
        let waiting = OfflineKeeper(
            source: source, cache: MailCache(root: dir, serverURL: server, userId: "u"), userWaiting: { true })
        let report = await waiting.run(conditions: OfflineConditions(), now: now)
        #expect(report.stopped == .waiting && source.fetchedBodies.isEmpty)
    }

    // 6. Sign-out during a download: nothing is written after the erase.
    @Test func nothingIsWrittenAfterTheErase() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("m1", ago: 1), row("m2", ago: 2), row("m3", ago: 3), row("m4", ago: 4)])
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        source.onBody = { MailCache.purge(root: dir) }
        let report = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(!FileManager.default.fileExists(atPath: dir.path))
        #expect(report.stopped == .closed)
        // And a late attachment of the same pass.
        await cache.keepAttachment(Data([1]), messageId: "m1", part: "2", date: nil)
        #expect(!FileManager.default.fileExists(atPath: dir.path))
    }

    // What disappears at a refresh.
    @Test func aMessageDeletedOrMovedGoesAtTheNextRefresh() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("m1", ago: 1, files: true), row("m2", ago: 2)])
        source.bodies["m1"] = MessageBody(html: "x", text: "x", attachments: [pass()])
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        _ = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(await cache.keptAttachment(messageId: "m1", part: "2") != nil)
        source.rows = [row("m2", ago: 2)]
        let report = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(report.dropped == 1)
        #expect(await cache.message(id: "m1") == nil)
        #expect(await cache.keptAttachment(messageId: "m1", part: "2") == nil)
        #expect(await cache.message(id: "m2") != nil)
    }

    @Test func everythingGoesWithThePurgeAttachmentsIncluded() async {
        let dir = root()
        let source = FakeSource([row("m1", ago: 1, files: true)])
        source.bodies["m1"] = MessageBody(html: "x", text: "x", attachments: [pass()])
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        _ = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        MailCache.purge(root: dir)
        #expect(!FileManager.default.fileExists(atPath: dir.path))
    }
}

private actor Counter {
    private var live = 0
    private(set) var peak = 0
    func enter() { live += 1; peak = max(peak, live) }
    func leave() { live -= 1 }
}

/// The server's answers to a body asked ahead, chosen by the test.
private final class BodyTransport: ClientTransport, @unchecked Sendable {
    let inner = FixtureTransport()
    var status: Int?
    var prefetchHeader: String?
    func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        if operationID == "mail_getBody", let status {
            var response = HTTPResponse(status: .init(code: status))
            if let prefetchHeader { response.headerFields[HTTPField.Name("X-Prefetch")!] = prefetchHeader }
            return (response, nil)
        }
        return try await inner.send(request, body: body, baseURL: baseURL, operationID: operationID)
    }
}

@Suite struct PrefetchRequests {
    private func client(_ transport: BodyTransport) async throws -> PlimailClient {
        let client = PlimailClient(serverURL: server, store: InMemoryCredentialStore(), transport: transport)
        _ = try await client.login(username: FixtureTransport.username, password: FixtureTransport.password)
        _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
        return client
    }

    @Test func theBodyIsAskedWithPrefetchAndNothingIsMarkedRead() async throws {
        let transport = BodyTransport()
        let client = try await client(transport)
        let id = "c1a20001-3b4c-4d5e-9f6a-7b8c9d0e1f2a"
        let answer = try await client.prefetchBody(messageId: id)
        guard case .body = answer else { Issue.record("expected a body, got \(answer)"); return }
        let asked = transport.inner.requests.filter { $0.path?.contains("/body") == true }
        #expect(asked.last?.path?.contains("prefetch=1") == true)
        #expect(!transport.inner.requests.contains { $0.path?.contains("/read") == true })
    }

    @Test func repairIsReadFromTheHeader() async throws {
        let transport = BodyTransport()
        let client = try await client(transport)
        transport.status = 204
        transport.prefetchHeader = "repair"
        #expect(try await client.prefetchBody(messageId: "c1a20001-3b4c-4d5e-9f6a-7b8c9d0e1f2a") == .repair)
    }

    @Test func laterIsReadFromTheHeader() async throws {
        let transport = BodyTransport()
        let client = try await client(transport)
        transport.status = 204
        transport.prefetchHeader = "later"
        #expect(try await client.prefetchBody(messageId: "c1a20001-3b4c-4d5e-9f6a-7b8c9d0e1f2a") == .later)
        transport.prefetchHeader = nil
        // A plain 204 is not a mail: nothing is kept from it.
        #expect(try await client.prefetchBody(messageId: "c1a20001-3b4c-4d5e-9f6a-7b8c9d0e1f2a") == .unusable)
    }

    @Test func tooManyRequestsAndUnavailableMeanBusy() async throws {
        let transport = BodyTransport()
        let client = try await client(transport)
        for status in [429, 503] {
            transport.status = status
            #expect(try await client.prefetchBody(messageId: "c1a20001-3b4c-4d5e-9f6a-7b8c9d0e1f2a") == .busy)
        }
    }
}

// MARK: Review of 2026-12-24

@Suite struct OfflineLimits {
    /// 500 MB, shrunk to 1 MB with 400 KB attachments: the cache fills at the third.
    private func small() -> OfflinePolicy {
        var policy = OfflinePolicy()
        policy.totalBytes = 1_000_000
        return policy
    }

    @Test func pastTheLimitWhatDoesNotFitIsDecidedBeforeAndNeverAskedAgain() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let rows = (1...5).map { row("m\($0)", ago: Double($0), files: true) }
        let source = FakeSource(rows)
        for item in rows {
            source.bodies[item.id] = MessageBody(html: "x", text: "x", attachments: [pass(400_000)])
            source.attachmentData["\(item.id)/2"] = Data(repeating: 1, count: 400_000)
        }
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        _ = await keeper(source, cache, policy: small()).run(conditions: OfflineConditions(), now: now)
        #expect(await cache.usage() <= 1_000_000)
        // Newest first: the newest are there, the oldest were left out without a download.
        let first = await cache.hasAttachment(messageId: "m1", part: "2")
        let second = await cache.hasAttachment(messageId: "m2", part: "2")
        #expect(first && second)
        #expect(!(await cache.hasAttachment(messageId: "m5", part: "2")))
        let asked = source.fetchedAttachments.count
        #expect(asked <= 3, "\(asked) downloaded: it decides before downloading")
        // The next passes (every five minutes) ask for nothing more: no download in a loop.
        for _ in 0..<3 { _ = await keeper(source, cache, policy: small()).run(conditions: OfflineConditions(), now: now) }
        #expect(source.fetchedAttachments.count == asked)
        #expect(await cache.usage() <= 1_000_000)
    }

    @Test func aNewerAttachmentTakesTheRoomOfAnOlderOneForGood() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("old1", ago: 5, files: true), row("old2", ago: 4, files: true)])
        for id in ["old1", "old2", "new"] {
            source.bodies[id] = MessageBody(html: "x", text: "x", attachments: [pass(450_000)])
            source.attachmentData["\(id)/2"] = Data(repeating: 1, count: 450_000)
        }
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        _ = await keeper(source, cache, policy: small()).run(conditions: OfflineConditions(), now: now)
        source.rows = [row("new", ago: 0.1, files: true), row("old1", ago: 5, files: true), row("old2", ago: 4, files: true)]
        _ = await keeper(source, cache, policy: small()).run(conditions: OfflineConditions(), now: now)
        #expect(await cache.hasAttachment(messageId: "new", part: "2"))
        #expect(!(await cache.hasAttachment(messageId: "old1", part: "2")))
        let asked = source.fetchedAttachments.count
        _ = await keeper(source, cache, policy: small()).run(conditions: OfflineConditions(), now: now)
        #expect(source.fetchedAttachments.count == asked, "the one that gave way is not downloaded again")
        #expect(await cache.usage() <= 1_000_000)
    }

    @Test func aNeverAnswerIsNotAskedAgainAndAnUnknownOneKeepsNothing() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("never", ago: 1), row("odd", ago: 2), row("fine", ago: 3)])
        source.answers["never"] = .never
        source.answers["odd"] = .unusable
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        _ = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        let never = await cache.message(id: "never")
        let odd = await cache.message(id: "odd")
        #expect(never == nil && odd == nil)
        #expect(await cache.message(id: "fine") != nil)
        _ = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(source.fetchedBodies.filter { $0 == "never" }.count == 1, "never is not asked again")
        #expect(source.fetchedBodies.filter { $0 == "odd" }.count == 2, "an unknown answer is tried at the next pass")
    }

    @Test func anAnswerTheClientDoesNotKnowIsNotAnEmptyMail() async throws {
        let transport = BodyTransport()
        let client = PlimailClient(serverURL: server, store: InMemoryCredentialStore(), transport: transport)
        _ = try await client.login(username: FixtureTransport.username, password: FixtureTransport.password)
        _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
        let id = "c1a20001-3b4c-4d5e-9f6a-7b8c9d0e1f2a"
        transport.status = 204
        transport.prefetchHeader = nil
        #expect(try await client.prefetchBody(messageId: id) == .unusable)
        transport.prefetchHeader = "something-new"
        #expect(try await client.prefetchBody(messageId: id) == .unusable)
        transport.prefetchHeader = "never"
        #expect(try await client.prefetchBody(messageId: id) == .never)
    }

    @Test func aMessageWithoutAttachmentsOrAlreadyDoneIsNotLookedAtAgain() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("plain", ago: 1), row("files", ago: 2, files: true)])
        source.bodies["files"] = MessageBody(html: "x", text: "x", attachments: [pass()])
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        _ = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(await cache.attachmentsDone(id: "files", metered: false))
        let before = source.calls.count
        _ = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(!source.calls.dropFirst(before).contains { !$0.hasPrefix("page") }, "nothing asked of a message already complete")
    }

    @Test func doneOnAMeteredNetworkDoesNotCountForAnUnmeteredOne() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("big", ago: 1, files: true)])
        source.bodies["big"] = MessageBody(html: "x", text: "x", attachments: [pass(10_000_000)])
        source.attachmentData["big/2"] = Data(repeating: 1, count: 10_000_000)
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        _ = await keeper(source, cache).run(conditions: OfflineConditions(metered: true), now: now)
        #expect(!(await cache.hasAttachment(messageId: "big", part: "2")))
        _ = await keeper(source, cache).run(conditions: OfflineConditions(metered: true), now: now)
        #expect(source.fetchedAttachments.isEmpty)
        _ = await keeper(source, cache).run(conditions: OfflineConditions(metered: false), now: now)
        #expect(await cache.hasAttachment(messageId: "big", part: "2"), "the 10 MB file comes on an unmetered network")
    }

    @Test func savingModeDoesNotMarkAMessageDone() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("m", ago: 1, files: true)])
        source.bodies["m"] = MessageBody(html: "x", text: "x", attachments: [pass()])
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        _ = await keeper(source, cache).run(conditions: OfflineConditions(saving: true), now: now)
        #expect(!(await cache.attachmentsDone(id: "m", metered: false)))
        _ = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(await cache.hasAttachment(messageId: "m", part: "2"))
    }
}

@Suite struct OfflineRefusedSession {
    @Test func aRefusedTokenInABackgroundPassErasesTheKeptMailAtOnce() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("m1", ago: 1), row("m2", ago: 2)])
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        _ = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(await cache.message(id: "m1") != nil)
        source.rows = [row("m3", ago: 1)]
        source.refuses = ["body"]
        let report = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(report.stopped == .refused)
        #expect(!FileManager.default.fileExists(atPath: dir.path), "nothing is left, without the app being opened")
    }

    @Test func aRefusedAccountListErasesToo() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("m1", ago: 1)])
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        _ = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        source.refuses = ["accounts"]
        let report = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(report.stopped == .refused)
        #expect(!FileManager.default.fileExists(atPath: dir.path))
    }

    @Test func aServerThatIsDownDoesNotEraseAnything() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let source = FakeSource([row("m1", ago: 1)])
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        _ = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        source.answers["m1"] = .busy
        source.rows = [row("m1", ago: 1), row("m2", ago: 2)]
        _ = await keeper(source, cache).run(conditions: OfflineConditions(), now: now)
        #expect(await cache.message(id: "m1") != nil)
    }
}

@Suite struct OfflineSearch {
    @Test func senderSubjectAndTextOfTheKeptMailAreSearchedWithoutAServer() async {
        let dir = root()
        defer { MailCache.purge(root: dir) }
        let cache = MailCache(root: dir, serverURL: server, userId: "u")
        func detail(_ id: String, subject: String, from: String, ago: Double) -> MessageDetail {
            MessageDetail(
                id: id, accountId: "a", accountEmail: "me@example.org", folder: "INBOX", subject: subject,
                from: MailAddress(name: from, email: "\(from.lowercased())@example.org"), to: [], date: day(ago), isRead: false)
        }
        await cache.keep(detail("a", subject: "Votre billet Zurich", from: "Swiss", ago: 1), body: MessageBody(html: nil, text: "Porte B12, siège 14C"), folder: "INBOX", starred: false)
        await cache.keep(detail("b", subject: "Facture", from: "Garage", ago: 2), body: MessageBody(html: "<p>Pneus d'hiver</p>", text: nil), folder: "INBOX", starred: false)
        await cache.keep(detail("c", subject: "Rappel", from: "Dentiste", ago: 3), body: MessageBody(html: nil, text: "rendez-vous mardi"), folder: "INBOX", starred: true)
        #expect(await cache.searchKept("zurich").map(\.id) == ["a"], "the subject")
        #expect(await cache.searchKept("garage").map(\.id) == ["b"], "the sender")
        #expect(await cache.searchKept("siège 14c").map(\.id) == ["a"], "the text, every word")
        #expect(await cache.searchKept("pneus").map(\.id) == ["b"], "the text of an HTML body")
        #expect(await cache.searchKept("example.org").count == 3, "the sender's address, newest first")
        #expect(await cache.searchKept("example.org").map(\.id) == ["a", "b", "c"])
        #expect(await cache.searchKept("introuvable").isEmpty)
        #expect(await cache.searchKept("zurich", accountId: "other").isEmpty)
        #expect(await cache.searchKept("zurich", folder: "Trash").isEmpty)
    }
}

@Suite struct TemporaryCopies {
    @Test func signingOutRemovesOnlyPlimailsCopies() throws {
        let dir = root()
        defer { try? FileManager.default.removeItem(at: dir) }
        let manager = FileManager.default
        for name in ["attachments/m/2", "chat-files/x", "decrypted/y"] {
            try manager.createDirectory(at: dir.appending(path: name), withIntermediateDirectories: true)
            try Data([1]).write(to: dir.appending(path: name + "/f.pdf"))
        }
        try Data([2]).write(to: dir.appending(path: "other-app-file.txt"))
        try manager.createDirectory(at: dir.appending(path: "voice"), withIntermediateDirectories: true)
        AttachmentFile.removeCopies(in: dir)
        #expect(!manager.fileExists(atPath: dir.appending(path: "attachments").path))
        #expect(!manager.fileExists(atPath: dir.appending(path: "chat-files").path))
        #expect(!manager.fileExists(atPath: dir.appending(path: "decrypted").path))
        #expect(manager.fileExists(atPath: dir.appending(path: "other-app-file.txt").path))
        #expect(manager.fileExists(atPath: dir.appending(path: "voice").path))
    }
}
