import Foundation
import Testing

@testable import PlimailShare

/// A container of its own in the temporary folder, with one file of another app beside it.
struct Box {
    let base: URL
    let outbox: ShareOutbox

    init() throws {
        base = FileManager.default.temporaryDirectory.appendingPathComponent("share-" + UUID().uuidString)
        outbox = ShareOutbox(root: base.appendingPathComponent("group/Share"))
        try FileManager.default.createDirectory(at: base.appendingPathComponent("group"), withIntermediateDirectories: true)
    }

    func source(_ bytes: Int, _ name: String = "a.bin") throws -> URL {
        let url = base.appendingPathComponent(name)
        try Data(repeating: 65, count: bytes).write(to: url)
        return url
    }

    @discardableResult
    func add(
        _ files: [Int] = [], to destination: ShareJob.Destination = .conversation("c"), owner: String? = "o", note: String = "Bonjour",
        at date: Date = .now
    ) throws -> ShareJob {
        var job = ShareJob(createdAt: date, owner: owner, destination: destination, note: note)
        try outbox.stage(job.id)
        for (index, bytes) in files.enumerated() {
            let made = try outbox.stage(try source(bytes), as: index, of: job.id, limit: 1000)
            job.files.append(.init(name: "f\(index).bin", contentType: "a/b", size: made.size))
        }
        try outbox.commit(job)
        return job
    }

    func done() { try? FileManager.default.removeItem(at: base) }
}

@Suite struct Outbox {
    @Test func aShareIsSeenOnceComplete() throws {
        let box = try Box()
        defer { box.done() }
        let id = UUID()
        try box.outbox.stage(id)
        #expect(box.outbox.waiting().isEmpty && box.outbox.waitingCount == 0)
        let old = try box.add([3], at: .now.addingTimeInterval(-10))
        let new = try box.add()
        #expect(box.outbox.waiting().map(\.id) == [old.id, new.id])
    }

    @Test func oneClaimOnly() async throws {
        let box = try Box()
        defer { box.done() }
        let job = try box.add([3])
        let outbox = box.outbox
        let won = await withTaskGroup(of: Bool.self) { group in
            for _ in 0..<20 { group.addTask { outbox.claim(job.id) != nil } }
            return await group.reduce(0) { $0 + ($1 ? 1 : 0) }
        }
        #expect(won == 1)
        #expect(outbox.waiting().isEmpty && outbox.size(job.id, 0) == 3)
        #expect(!outbox.discard(job.id))
        outbox.release(job)
        #expect(outbox.discard(job.id))
        #expect(outbox.waitingCount == 0)
    }

    @Test func aDeadAppGivesItsClaimsBack() throws {
        let box = try Box()
        defer { box.done() }
        var job = try #require(box.outbox.claim(try box.add([3]).id))
        job.files[0].attachmentId = "a1"
        try box.outbox.update(job)
        box.outbox.recover()
        #expect(box.outbox.waiting() == [job])
    }

    @Test func whatIsNotAPlainFileIsRefused() throws {
        let box = try Box()
        defer { box.done() }
        let id = UUID()
        try box.outbox.stage(id)
        func refusal(_ url: URL, limit: Int = 10) -> ShareCopyError? {
            do { _ = try box.outbox.stage(url, as: 0, of: id, limit: limit); return nil } catch { return error as? ShareCopyError }
        }
        let file = try box.source(5)
        #expect(refusal(file) == nil)
        #expect(refusal(file, limit: 4) == .tooLarge(4))
        #expect(refusal(box.base) == .refused)
        #expect(refusal(box.base.appendingPathComponent("absent")) == .refused)
        #expect(refusal(URL(string: "https://example.org/a")!) == .refused)
        let link = box.base.appendingPathComponent("link")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: file)
        #expect(refusal(link) == .refused)
        // Plimail's own: the widgets' snapshot, in the same container.
        let own = box.base.appendingPathComponent("group/widget-snapshot.json")
        try Data("{}".utf8).write(to: own)
        #expect(refusal(own) == .refused)
        #expect(refusal(box.base.appendingPathComponent("x/../group/widget-snapshot.json")) == .refused)
    }

    @Test func aDayLaterItIsErased() throws {
        let box = try Box()
        defer { box.done() }
        try box.add([3], at: .now.addingTimeInterval(-25 * 3600))
        let open = try box.add(at: .now.addingTimeInterval(-24.5 * 3600))
        let kept = try box.add()
        // One the user has open is not taken from them.
        #expect(box.outbox.claim(open.id) != nil)
        #expect(box.outbox.clean(now: .now) == 1)
        #expect(box.outbox.waiting().map(\.id) == [kept.id] && box.outbox.waitingCount == 2)
        #expect(box.outbox.clean(now: .now.addingTimeInterval(3600)) == 1)
        #expect(box.outbox.waitingCount == 1)
        let staged = UUID()
        try box.outbox.stage(staged)
        box.outbox.clean(now: .now.addingTimeInterval(1800))
        #expect(FileManager.default.fileExists(atPath: box.outbox.stagedFile(staged, 0).deletingLastPathComponent().path))
        box.outbox.clean(now: .now.addingTimeInterval(7200))
        #expect(!FileManager.default.fileExists(atPath: box.outbox.stagedFile(staged, 0).deletingLastPathComponent().path))
    }

    @Test func whatCannotBeReadIsNotErasedAtOnce() throws {
        let box = try Box()
        defer { box.done() }
        let job = try box.add([3])
        let folder = box.outbox.root.appendingPathComponent("ready/" + job.id.uuidString)
        // As before the first unlock: the file is there and gives nothing.
        try Data().write(to: folder.appendingPathComponent("job.json"))
        #expect(box.outbox.claim(job.id) == nil && box.outbox.clean(now: .now.addingTimeInterval(7200)) == 0)
        try JSONEncoder().encode(job).write(to: folder.appendingPathComponent("job.json"))
        #expect(box.outbox.claim(job.id) == job)
    }

    @Test func theNextSignInTakesWhatHasNoOwner() throws {
        let box = try Box()
        defer { box.done() }
        let free = try box.add(to: .undecided, owner: nil)
        try box.add(owner: "somebody else")
        let mine = try box.add()
        box.outbox.adopt(owner: "o")
        #expect(Set(box.outbox.waiting().map(\.id)) == [free.id, mine.id])
        #expect(box.outbox.waiting().allSatisfy { $0.owner == "o" })
        #expect(box.outbox.choose(.person("u"), for: free.id))
        #expect(box.outbox.waiting().contains { $0.id == free.id && $0.destination == .person("u") })
        box.outbox.removeAll()
        #expect(box.outbox.waitingCount == 0)
    }

    @Test func theDirectory() throws {
        let box = try Box()
        defer { box.done() }
        #expect(box.outbox.directory() == nil)
        let place = ShareDirectory.Place(destination: .conversation("c"), name: "general", isPerson: false)
        let open = ShareDirectory(owner: "o", isLocked: false, hasChat: true, maxFileBytes: 5, places: [place])
        box.outbox.save(open)
        #expect(box.outbox.directory() == open)
        box.outbox.save(ShareDirectory(owner: "o", isLocked: true, hasChat: true, maxFileBytes: 5, places: [place]))
        #expect(box.outbox.directory()?.isLocked == true && box.outbox.directory()?.places.isEmpty == true)
        box.outbox.clearDirectory()
        #expect(box.outbox.directory() == nil)
    }
}
