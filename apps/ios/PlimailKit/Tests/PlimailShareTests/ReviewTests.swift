import Foundation
import Testing
@testable import PlimailShare

private actor OK: ShareServer {
    var posts = 0
    var seen: [ShareSeen] = []
    var lose = false
    let trims: Bool
    init(trims: Bool = false, lose: Bool = false) { self.trims = trims; self.lose = lose }
    func shareContext() async throws(ShareServerError) -> ShareContext { ShareContext(userId: "me", hasChat: true, maxFileBytes: 1000) }
    func shareOpenDirect(userId: String) async throws(ShareServerError) -> String { "d" }
    func shareNewestSeq(conversationId: String) async throws(ShareServerError) -> String { "0" }
    func shareUpload(conversationId: String, file: URL, name: String, contentType: String, progress: @escaping @Sendable (Double) -> Void) async throws(ShareServerError) -> String { "u" }
    func sharePost(conversationId: String, text: String, title: String?, attachmentIds: [String]) async throws(ShareServerError) {
        posts += 1
        var t = text
        // JavaScript's trimEnd takes U+FEFF.
        if trims { while t.unicodeScalars.last == "\u{FEFF}" { t.unicodeScalars.removeLast() } }
        seen.append(ShareSeen(authorId: "me", text: t, attachmentIds: attachmentIds))
        if lose { lose = false; throw .lost }
    }
    func shareMessages(conversationId: String, after seq: String) async throws(ShareServerError) -> [ShareSeen]? { seen }
}

@Suite(.serialized) struct Review {
    /// ShareInbox.pump/finished in small: the first due share is sent; `.notClaimed` pumps again at once.
    private func pumps(_ box: Box, owner: String, server: any ShareServer, most: Int = 50) async -> Int {
        var count = 0
        var schedule = ShareSchedule()
        while count < most {
            box.outbox.adopt(owner: owner)
            guard let next = schedule.next(schedule.waiting(box.outbox.waiting(), owner: owner), at: .now) else { break }
            count += 1
            let result = await ShareSender(outbox: box.outbox, server: server).send(next.id, owner: owner)
            schedule.record(result, of: next.id, at: .now)
        }
        return count
    }

    @Test func aShareMadeWithoutAnOwnerWhileTheAppRuns() async throws {
        let box = try Box(); defer { box.done() }
        box.outbox.adopt(owner: "o") // ShareInbox.start, once
        let job = try box.add(to: .undecided, owner: nil) // the extension, without directory.json
        box.outbox.choose(.conversation("c"), for: job.id) // the sheet in the app
        let server = OK()
        #expect(await pumps(box, owner: "o", server: server) < 50, "endless loop")
        #expect(await server.posts == 1)
    }

    /// The sender alone, without the schedule nor the adoption: it neither sends nor leaves another account's share.
    @Test func theSenderKnowsTheAccounts() async throws {
        let box = try Box(); defer { box.done() }
        let server = OK()
        let sender = ShareSender(outbox: box.outbox, server: server)
        #expect(await sender.send(try box.add(owner: "A").id, owner: "B") == .notClaimed)
        #expect(await server.posts == 0 && box.outbox.waitingCount == 0)
        #expect(await sender.send(try box.add(owner: nil).id, owner: "B") == .sent(conversationId: "c"))
    }

    @Test func aShareOfTheAccountBefore() async throws {
        let box = try Box(); defer { box.done() }
        box.outbox.adopt(owner: "B")
        try box.add(owner: "A")
        #expect(await pumps(box, owner: "B", server: OK()) < 50, "endless loop")
    }

    @Test func aDeadExtensionsShareAfterADay() throws {
        let box = try Box(); defer { box.done() }
        var job = ShareJob(createdAt: .now.addingTimeInterval(-3 * 86400), owner: "o", destination: .conversation("c"))
        try box.outbox.stage(job.id)
        let made = try box.outbox.stage(try box.source(5), as: 0, of: job.id, limit: 100)
        job.files = [.init(name: "a", contentType: "a/b", size: made.size)]
        do { let lease = try box.outbox.commitClaimed(job); #expect(lease != nil) }
        box.outbox.clean(now: .now) // the extension, opened again
        #expect(box.outbox.waitingCount == 0, "a claimed share is never cleaned")
    }

    @Test func aLostAnswerWhenTheServerTrimsMore() async throws {
        let box = try Box(); defer { box.done() }
        let job = try box.add(note: "Bonjour\u{FEFF}")
        let server = OK(trims: true, lose: true)
        _ = await ShareSender(outbox: box.outbox, server: server).send(job.id, owner: "o")
        _ = await ShareSender(outbox: box.outbox, server: server, now: { .now.addingTimeInterval(100) }).send(job.id, owner: "o")
        #expect(await server.posts == 1, "sent twice")
    }
}

/// Alone (`--filter FullDisk`): no write succeeds, renames do.
@Suite struct FullDisk {
    @Test func aFullDiskLoops() async throws {
        guard ProcessInfo.processInfo.environment["FULLDISK"] != nil else { return }
        let box = try Box()
        try box.add([4])
        signal(SIGXFSZ, SIG_IGN)
        // The first argument is a `__rlimit_resource_t` on Linux and an Int32 on macOS: RLIMIT_FSIZE is 1 on both.
        #if os(Linux)
        let fsize = __rlimit_resource_t(1)
        #else
        let fsize: Int32 = 1
        #endif
        var limit = rlimit(rlim_cur: 0, rlim_max: rlim_t(bitPattern: -1))
        getrlimit(fsize, &limit); let kept = limit
        limit.rlim_cur = 0
        setrlimit(fsize, &limit)
        var count = 0
        var last: ShareResult?
        var schedule = ShareSchedule()
        while count < 50, let next = schedule.next(schedule.waiting(box.outbox.waiting(), owner: "o"), at: .now) {
            count += 1
            let result = await ShareSender(outbox: box.outbox, server: OK()).send(next.id, owner: "o")
            schedule.record(result, of: next.id, at: .now)
            last = result
        }
        var back = kept
        setrlimit(fsize, &back)
        #expect(count < 50, "endless loop, last: \(String(describing: last))")
        box.done()
    }
}
