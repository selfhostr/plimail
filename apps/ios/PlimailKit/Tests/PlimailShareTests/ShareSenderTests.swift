import Foundation
import Testing

@testable import PlimailShare

/// A chat server that can lose its answers, before or after it did what was asked.
private actor FakeServer: ShareServer {
    enum Fault { case before(ShareServerError), after }
    var messages: [(seq: Int, seen: ShareSeen, title: String?)] = []
    var uploads: [String] = []
    var used: Set<String> = []
    var postFaults: [Fault] = []
    var uploadFaults: [ShareServerError] = []
    var context = ShareContext(userId: "ME", hasChat: true, maxFileBytes: 100, postsChannels: ["posts"])
    var contextError: ShareServerError?
    var readable = true

    func fail(posts: [Fault] = [], uploads: [ShareServerError] = [], context: ShareServerError? = nil) {
        postFaults = posts
        uploadFaults = uploads
        contextError = context
    }
    func write(_ seen: ShareSeen) { messages.append((messages.count + 1, seen, nil)) }
    func setContext(_ next: ShareContext) { context = next }
    func setReadable(_ value: Bool) { readable = value }

    func shareContext() async throws(ShareServerError) -> ShareContext {
        if let contextError { throw contextError }
        return context
    }
    func shareOpenDirect(userId: String) async throws(ShareServerError) -> String { "direct-" + userId }
    func shareNewestSeq(conversationId: String) async throws(ShareServerError) -> String { String(messages.last?.seq ?? 0) }
    func shareUpload(
        conversationId: String, file: URL, name: String, contentType: String, progress: @escaping @Sendable (Double) -> Void
    ) async throws(ShareServerError) -> String {
        if !uploadFaults.isEmpty { throw uploadFaults.removeFirst() }
        guard (try? Data(contentsOf: file)) != nil else { throw .status(400) }
        progress(1)
        uploads.append(name)
        return "up\(uploads.count)"
    }
    func sharePost(conversationId: String, text: String, title: String?, attachmentIds: [String]) async throws(ShareServerError) {
        let fault = postFaults.isEmpty ? nil : postFaults.removeFirst()
        if case .before(let error) = fault { throw error }
        guard used.isDisjoint(with: attachmentIds) else { throw .status(400) }
        used.formUnion(attachmentIds)
        messages.append((messages.count + 1, ShareSeen(authorId: "me", text: text, attachmentIds: attachmentIds), title))
        if fault != nil { throw .lost }
    }
    func shareMessages(conversationId: String, after seq: String) async throws(ShareServerError) -> [ShareSeen]? {
        readable ? messages.filter { $0.seq > Int(seq)! }.map(\.seen) : nil
    }
}

private final class Clock: @unchecked Sendable {
    private let lock = NSLock()
    private var value = Date.now
    var now: Date { lock.withLock { value } }
    func advance(_ seconds: TimeInterval) { lock.withLock { value += seconds } }
}

@Suite struct Sending {
    private let server = FakeServer()
    private let clock = Clock()
    private func sender(_ box: Box) -> ShareSender { ShareSender(outbox: box.outbox, server: server, now: { [clock] in clock.now }) }

    @Test func filesThenTheMessageThenNothingIsLeft() async throws {
        let box = try Box()
        defer { box.done() }
        let job = try box.add([3, 4], to: .person("u2"))
        #expect(await sender(box).send(job.id, owner: "o") == .sent(conversationId: "direct-u2"))
        #expect(await server.uploads == ["f0.bin", "f1.bin"])
        #expect(await server.messages.map(\.seen.attachmentIds) == [["up1", "up2"]])
        #expect(box.outbox.waitingCount == 0)
        #expect(await sender(box).send(job.id, owner: "o") == .notClaimed)
    }

    @Test func twoSendersOneMessage() async throws {
        let box = try Box()
        defer { box.done() }
        let job = try box.add([3])
        let one = sender(box)
        async let first = one.send(job.id, owner: "o")
        async let second = one.send(job.id, owner: "o")
        let results = await [first, second]
        #expect(results.filter { $0 == .sent(conversationId: "c") }.count == 1)
        #expect(await server.messages.count == 1)
    }

    @Test func aCutUploadGoesOnFromWhereItWas() async throws {
        let box = try Box()
        defer { box.done() }
        let job = try box.add([3, 4])
        await server.fail(uploads: [])
        await server.fail(posts: [.before(.offline)])
        #expect(await sender(box).send(job.id, owner: "o") == .kept(.offline))
        let kept = try #require(box.outbox.waiting().first)
        #expect(kept.attempt == nil && kept.failure == .offline && kept.tries == 1 && kept.nextTry == clock.now.addingTimeInterval(5))
        #expect(await sender(box).send(job.id, owner: "o") == .sent(conversationId: "c"))
        #expect(await server.uploads.count == 2)
    }

    @Test func aLostAnswerIsNotSentTwice() async throws {
        for files in [[], [3]] {
            let box = try Box()
            defer { box.done() }
            let job = try box.add(files)
            let before = await server.messages.count
            await server.fail(posts: [.after])
            #expect(await sender(box).send(job.id, owner: "o") == .kept(.unconfirmed))
            // The app may die here.
            box.outbox.recover()
            #expect(await sender(box).send(job.id, owner: "o") == .sent(conversationId: "c"))
            #expect(await server.messages.count == before + 1)
            #expect(box.outbox.waitingCount == 0)
        }
    }

    @Test func aLostRequestIsSentAgainOnceSettled() async throws {
        let box = try Box()
        defer { box.done() }
        let job = try box.add([3])
        await server.fail(posts: [.before(.lost)])
        #expect(await sender(box).send(job.id, owner: "o") == .kept(.unconfirmed))
        #expect(box.outbox.waiting()[0].nextTry == clock.now.addingTimeInterval(ShareDelivery.settle))
        #expect(await sender(box).send(job.id, owner: "o") == .kept(.unconfirmed))
        #expect(await server.messages.isEmpty)
        clock.advance(91)
        #expect(await sender(box).send(job.id, owner: "o") == .sent(conversationId: "c"))
        #expect(await server.messages.count == 1)
    }

    @Test func inDoubtTheUserSays() async throws {
        let box = try Box()
        defer { box.done() }
        let job = try box.add([3])
        await server.fail(posts: [.before(.status(502))])
        #expect(await sender(box).send(job.id, owner: "o") == .kept(.unconfirmed))
        await server.setReadable(false)
        clock.advance(100)
        #expect(await sender(box).send(job.id, owner: "o") == .kept(.unsure))
        #expect(!ShareRetry.isDue(box.outbox.waiting()[0], at: clock.now.addingTimeInterval(1000), nudged: true))
        // Not to another conversation while it may be in this one.
        box.outbox.choose(.conversation("d"), for: job.id)
        #expect(box.outbox.waiting()[0].destination == .conversation("c"))
        #expect(box.outbox.retry(job.id))
        #expect(await sender(box).send(job.id, owner: "o") == .sent(conversationId: "c"))
        #expect(await server.uploads.count == 2)
    }

    @Test func theVerdict() {
        let text = ShareJob.Attempt(conversationId: "c", lastSeq: "1", startedAt: .now, text: "Oui", attachmentIds: [])
        let mine = { (words: String, changed: Bool) in ShareSeen(authorId: "ME", text: words, isChanged: changed) }
        #expect(ShareDelivery.verdict(text, userId: "me", messages: [mine("Oui", false)]) == .stored)
        #expect(ShareDelivery.verdict(text, userId: "me", messages: [ShareSeen(authorId: "u2", text: "Oui")]) == .absent)
        #expect(ShareDelivery.verdict(text, userId: "me", messages: [ShareSeen(authorId: nil, text: "Oui")]) == .absent)
        #expect(ShareDelivery.verdict(text, userId: "me", messages: [mine("", true)]) == .unsure)
        #expect(ShareDelivery.verdict(text, userId: "me", messages: nil) == .unsure)
    }

    @Test func theServersLimitBeforeAnyUpload() async throws {
        let box = try Box()
        defer { box.done() }
        let job = try box.add([3, 101])
        guard case .kept(.problem(let text)) = await sender(box).send(job.id, owner: "o") else { Issue.record("sent"); return }
        #expect(text.contains("f1.bin"))
        #expect(await server.uploads.isEmpty)
    }

    @Test func aRefusalWaitsForTheUserAndUploadsAgain() async throws {
        let box = try Box()
        defer { box.done() }
        let job = try box.add([3])
        await server.fail(posts: [.before(.status(400))])
        #expect(await sender(box).send(job.id, owner: "o") == .kept(.refused))
        #expect(!ShareRetry.isDue(box.outbox.waiting()[0], at: .distantFuture, nudged: true))
        box.outbox.retry(job.id)
        #expect(await sender(box).send(job.id, owner: "o") == .sent(conversationId: "c"))
        #expect(await server.uploads.count == 2)
    }

    @Test func notWithoutItsAccountNorItsChat() async throws {
        let box = try Box()
        defer { box.done() }
        let job = try box.add()
        #expect(await sender(box).send(job.id, owner: "other") == .notClaimed)
        await server.fail(context: .signedOut)
        #expect(await sender(box).send(job.id, owner: "o") == .kept(.signedOut))
        await server.fail()
        await server.setContext(ShareContext(userId: "me", hasChat: false, maxFileBytes: 0))
        #expect(await sender(box).send(job.id, owner: "o") == .kept(.noChat))
        let mail = try box.add(to: .mail)
        #expect(await sender(box).send(mail.id, owner: "o") == .notClaimed)
        #expect(box.outbox.waitingCount == 2)
    }

    @Test func aPostGetsATitle() async throws {
        let box = try Box()
        defer { box.done() }
        let job = try box.add(to: .conversation("posts"), note: "Plan de la salle\nvoir le détail")
        #expect(await sender(box).send(job.id, owner: "o") == .sent(conversationId: "posts"))
        #expect(await server.messages.last?.title == "Plan de la salle")
    }

    @Test func aConvertedFileIsMeasuredAgain() async throws {
        let box = try Box()
        defer { box.done() }
        let job = try box.add([3])
        let outbox = box.outbox
        let result = await sender(box).send(job.id, owner: "o", prepare: { job in
            try? outbox.replace(Data(repeating: 1, count: 101), at: 0, of: &job, name: "f.jpg", contentType: "image/jpeg")
        })
        guard case .kept(.problem(let text)) = result else { Issue.record("sent"); return }
        #expect(text.contains("f.jpg"))
    }
}
