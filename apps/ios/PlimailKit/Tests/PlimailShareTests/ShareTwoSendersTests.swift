import Foundation
import Testing

@testable import PlimailShare

/// A chat server slow enough for two senders to meet, which does not stop a file from being sent twice: only the claims do.
private actor SlowServer: ShareServer {
    var posted: [String] = []
    private var files: [[String]] = []
    var uploads = 0
    /// Waits in `sharePost`, once the message is stored, until released: the sender can die there.
    var holdsAnswers = false
    private var held: [CheckedContinuation<Void, Never>] = []

    func hold(_ value: Bool) {
        holdsAnswers = value
        if !value {
            held.forEach { $0.resume() }
            held = []
        }
    }

    func shareContext() async throws(ShareServerError) -> ShareContext {
        try? await Task.sleep(for: .milliseconds(2))
        return ShareContext(userId: "me", hasChat: true, maxFileBytes: 100)
    }
    func shareOpenDirect(userId: String) async throws(ShareServerError) -> String { "d" }
    func shareNewestSeq(conversationId: String) async throws(ShareServerError) -> String { String(posted.count) }
    func shareUpload(
        conversationId: String, file: URL, name: String, contentType: String, progress: @escaping @Sendable (Double) -> Void
    ) async throws(ShareServerError) -> String {
        try? await Task.sleep(for: .milliseconds(2))
        uploads += 1
        return "up\(uploads)"
    }
    func sharePost(conversationId: String, text: String, title: String?, attachmentIds: [String]) async throws(ShareServerError) {
        posted.append(text)
        files.append(attachmentIds)
        if holdsAnswers {
            await withCheckedContinuation { held.append($0) }
            throw .lost
        }
    }
    func shareMessages(conversationId: String, after seq: String) async throws(ShareServerError) -> [ShareSeen]? {
        zip(posted, files).dropFirst(Int(seq)!).map { ShareSeen(authorId: "me", text: $0, attachmentIds: $1) }
    }
}

@Suite struct TwoSenders {
    private func staged(_ box: Box, _ files: Int = 1) throws -> ShareJob {
        var job = ShareJob(createdAt: .now, owner: "o", destination: .conversation("c"), note: "Bonjour")
        try box.outbox.stage(job.id)
        for index in 0..<files {
            let made = try box.outbox.stage(try box.source(3), as: index, of: job.id, limit: 10)
            job.files.append(.init(name: "f", contentType: "a/b", size: made.size))
        }
        return job
    }

    @Test func theAppAndTheExtensionAtTheSameMoment() async throws {
        for _ in 0..<40 {
            let box = try Box()
            defer { box.done() }
            let server = SlowServer()
            let job = try staged(box)
            let sender = ShareSender(outbox: box.outbox, server: server)
            // The app keeps looking, taking over and sending while the extension commits and sends.
            let app = Task {
                var sent = 0
                while !Task.isCancelled {
                    box.outbox.takeOver()
                    if case .sent = await sender.send(job.id, owner: "o") { sent += 1 }
                    await Task.yield()
                }
                return sent
            }
            let lease = try #require(try box.outbox.commitClaimed(job))
            #expect(await sender.send(job, lease: lease) == .sent(conversationId: "c"))
            app.cancel()
            #expect(await app.value == 0)
            #expect(await server.posted.count == 1)
            #expect(await server.uploads == 1)
            #expect(box.outbox.waitingCount == 0)
        }
    }

    @Test func aLivingExtensionKeepsItsShare() async throws {
        let box = try Box()
        defer { box.done() }
        let job = try staged(box)
        var lease = try box.outbox.commitClaimed(job)
        #expect(lease != nil && box.outbox.waiting().isEmpty && box.outbox.claim(job.id) == nil)
        #expect(box.outbox.takeOver())
        box.outbox.recover()
        #expect(box.outbox.waiting().isEmpty)
        // It dies: its lock goes with it.
        lease = nil
        #expect(!box.outbox.takeOver())
        #expect(box.outbox.waiting().map(\.id) == [job.id])
        // The app's own claim is never taken from it.
        #expect(box.outbox.claim(job.id) != nil)
        #expect(!box.outbox.takeOver() && box.outbox.waiting().isEmpty)
    }

    @Test func killedAfterTheMessageWasStored() async throws {
        let box = try Box()
        defer { box.done() }
        let server = SlowServer()
        await server.hold(true)
        let job = try staged(box)
        let sender = ShareSender(outbox: box.outbox, server: server)
        let sending = Task {
            guard let lease = try? box.outbox.commitClaimed(job) else { return ShareResult.notClaimed }
            return await sender.send(job, lease: lease)
        }
        while await server.posted.isEmpty { await Task.yield() }
        // What a kill leaves: the folder as it is, and a lock nobody holds.
        let claimed = box.outbox.file(job.id, 0).deletingLastPathComponent()
        let lock = claimed.appendingPathComponent(ShareLease.fileName)
        try FileManager.default.removeItem(at: lock)
        try Data().write(to: lock)
        box.outbox.takeOver()
        #expect(box.outbox.waiting().first?.attempt != nil)
        #expect(await sender.send(job.id, owner: "o") == .sent(conversationId: "c"))
        #expect(await server.posted.count == 1)
        #expect(box.outbox.waitingCount == 0)
        await server.hold(false)
        _ = await sending.value
        #expect(box.outbox.waitingCount == 0)
    }

    @Test func whatTheExtensionCouldNotSendIsTheApps() async throws {
        let box = try Box()
        defer { box.done() }
        let server = SlowServer()
        let job = try staged(box, 2)
        let sender = ShareSender(outbox: box.outbox, server: server)
        let sending = Task {
            // Cancelled before it starts, as by « Continuer dans Plimail ».
            while !Task.isCancelled { await Task.yield() }
            guard let lease = try? box.outbox.commitClaimed(job) else { return ShareResult.notClaimed }
            return await sender.send(job, lease: lease)
        }
        sending.cancel()
        #expect(await sending.value == .kept(.server))
        let kept = try #require(box.outbox.waiting().first)
        #expect(kept.attempt == nil && kept.files.allSatisfy { $0.attachmentId != nil })
        #expect(!box.outbox.takeOver())
        #expect(await sender.send(job.id, owner: "o") == .sent(conversationId: "c"))
        #expect(await server.uploads == 2)
        #expect(await server.posted.count == 1)
    }

    @Test func signedOutWhileItSends() async throws {
        let box = try Box()
        defer { box.done() }
        let server = SlowServer()
        let job = try staged(box, 0)
        let lease = try #require(try box.outbox.commitClaimed(job))
        box.outbox.removeAll()
        #expect(await ShareSender(outbox: box.outbox, server: server).send(job, lease: lease) == .kept(.storage))
        #expect(await server.posted.isEmpty)
        #expect(box.outbox.waitingCount == 0)
    }

    @Test func aFailedClaimLeavesNoLockBehind() throws {
        let box = try Box()
        defer { box.done() }
        let job = try staged(box)
        try Data().write(to: box.outbox.stagedFile(job.id, 0).deletingLastPathComponent().appendingPathComponent(ShareLease.fileName))
        try box.outbox.commit(job)
        #expect(box.outbox.claim(job.id) != nil)
        #expect(!box.outbox.takeOver() && box.outbox.waiting().isEmpty)
    }
}
