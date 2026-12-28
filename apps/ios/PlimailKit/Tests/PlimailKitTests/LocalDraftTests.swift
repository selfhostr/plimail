import Foundation
import HTTPTypes
import OpenAPIRuntime
import PlimailKitTesting
import Testing

@testable import PlimailKit

@Suite struct LocalDraftStoreTests {
    private let root = FileManager.default.temporaryDirectory.appendingPathComponent("LocalDrafts-\(UUID().uuidString)")
    private let server = URL(string: "https://mail.example.org")!

    private func store(user: String = "u1", _ change: (inout LocalDraftStore.Limits) -> Void = { _ in }) -> LocalDraftStore {
        var limits = LocalDraftStore.Limits()
        change(&limits)
        return LocalDraftStore(root: root, serverURL: server, userId: user, limits: limits)
    }

    private func put(_ store: LocalDraftStore, _ draft: LocalDraft, _ files: [OutgoingMessage.File] = [], mustReplace: Bool = false) async -> LocalDraftStore.Kept {
        await withCheckedContinuation { continuation in
            store.put(draft, files: files, mustReplace: mustReplace) { continuation.resume(returning: $0) }
        }
    }

    private func new(_ body: String, at: Date = .now) -> LocalDraft {
        LocalDraft(id: UUID().uuidString, at: at, draft: Draft(to: ["bob@example.org"], subject: "S", body: body))
    }

    private func file(_ name: String, _ bytes: Int) -> OutgoingMessage.File {
        OutgoingMessage.File(filename: name, contentType: "text/plain", data: Data(repeating: 7, count: bytes))
    }

    /// What a killed app left is there for the next one: the text, what was being typed, the options, the files.
    @Test func aMessageComesBackWholeWithItsFiles() async throws {
        var draft = new("Bonjour")
        draft.typed = ["le", "", ""]
        draft.draft.priority = .high
        draft.draft.kind = .forward
        draft.draft.saved = DraftPointer(uid: 4, folder: "Drafts", accountId: "a")
        draft.missed.miss("perdu.pdf")
        let files = [file("a.txt", 10), file("b.txt", 20)]
        #expect(await put(store(), draft, files) == .whole)

        let after = store()
        let kept = try #require(await after.all().first)
        #expect(kept.id == draft.id && kept.draft == draft.draft && kept.typed == draft.typed && kept.doubt == nil)
        let back = await after.files(of: kept)
        #expect(back.files == files && back.missed == draft.missed && back.lost == nil)
        #expect(await store(user: "u2").all().isEmpty, "another user of the phone")
    }

    @Test func aRemovedFileLeavesThePhone() async throws {
        let store = store()
        let draft = new("a")
        let files = [file("a.txt", 10), file("b.txt", 20)]
        _ = await put(store, draft, files)
        _ = await put(store, draft, [files[1]])
        let names = try FileManager.default.contentsOfDirectory(atPath: store.directory.appendingPathComponent(draft.id).path)
        #expect(Set(names) == ["message.json", "\(files[1].id.uuidString).bin"])
    }

    /// Killed while the message was on its way: the same message once more has the same key, another one is asked about.
    @Test func theKeyAndTheDoubtSurvive() async throws {
        let message = { (body: String) in
            var message = OutgoingMessage(from: SenderIdentity(accountId: "a", name: "", email: "a@example.org"), to: ["bob@example.org"], subject: "S", body: body)
            message.files = [file("a.txt", 10)]
            return message
        }
        var draft = new("a")
        let key = draft.sendKey.key(for: message("a"))
        _ = await put(store(), draft, message("a").files)

        var kept = try #require(await store().all().first)
        #expect(kept.sendKey.mayHaveLeft && kept.doubt == HeldSend.unknown.text)
        #expect(kept.sendKey.question(before: message("a")) == nil)
        #expect(kept.sendKey.question(before: message("b")) == .sendToo(wasLater: false))
        #expect(kept.sendKey.key(for: message("a")) == key)
        var other = message("a")
        other.files = [file("a.txt", 11)]
        #expect(kept.sendKey.question(before: other) != nil, "the bytes of a file count")

        kept.sendKey.failed(SendFailure(status: 500, json: ["error": "x", "code": "not_sent"]))
        #expect(!kept.sendKey.mayHaveLeft && kept.doubt == nil)
        _ = kept.sendKey.key(for: message("a"), at: .now)
        #expect(kept.doubt == HeldSend.unknownScheduled.text)
    }

    /// The bytes of a file are never in the text, nor in the key.
    @Test func aLargeFileDoesNotSwellTheText() async throws {
        var draft = new("a")
        var message = OutgoingMessage(from: SenderIdentity(accountId: "a", name: "", email: "a@example.org"), to: [], subject: "", body: "")
        message.files = [file("a.bin", 200_000)]
        _ = draft.sendKey.key(for: message)
        #expect(try JSONEncoder().encode(draft).count < 5_000)
    }

    // Root (the Linux job's container) writes through permissions.
    @Test(.disabled(if: getuid() == 0, "root writes through permissions"))
    func aWriteThatFailsLeavesTheCopyOfBefore() async throws {
        let store = store()
        var draft = new("avant")
        _ = await put(store, draft)
        let folder = store.directory.appendingPathComponent(draft.id).path
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: folder)
        draft.draft.body = "après"
        #expect(await put(store, draft, [file("a.txt", 5)]) == .nothing)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder)
        #expect(await store.all().first?.draft.body == "avant")
    }

    private func doubt(_ draft: LocalDraft) -> LocalDraft {
        var next = draft
        _ = next.sendKey.key(for: OutgoingMessage(from: SenderIdentity(accountId: "a", name: "", email: ""), to: [], subject: "", body: ""))
        return next
    }

    /// In the server's drafts, whole.
    private func saved(_ draft: LocalDraft) -> LocalDraft {
        var next = draft
        next.isSaved = true
        next.draft.saved = DraftPointer(uid: 4, folder: "Drafts", accountId: "a")
        return next
    }

    private func day(_ days: Double) -> Date { .now.addingTimeInterval(days * 86_400) }

    /// Past the limit the message being written is kept all the same, and nothing else is deleted: it is said.
    @Test func nothingIsDeletedInSilence() async throws {
        let store = store { $0.messages = 3 }
        _ = await put(store, doubt(saved(new("doute", at: day(-3)))))
        _ = await put(store, new("texte", at: day(-2)))
        #expect(await put(store, saved(new("fichier", at: day(-1))), [file("a.txt", 10)]) == .whole)
        let written = new("nouveau")
        #expect(await put(store, written) == .crowded)
        #expect(await store.all().map(\.draft.body) == ["nouveau", "fichier", "texte", "doute"])
        let taken = new("repris")
        #expect(await withCheckedContinuation { c in store.put(taken, files: [], onlyWithRoom: true) { c.resume(returning: $0) } } == .full)
        #expect(await store.draft(taken.id) == nil, "nobody writes it")
        // One is thrown away: there is room again.
        store.drop(try #require(await store.all().last).id)
        #expect(await put(store, written) == .whole)
    }

    /// Only what the server's drafts hold whole goes, the oldest first.
    @Test func theOldestTheServerHasWholeGoes() async throws {
        let store = store { $0.messages = 4 }
        _ = await put(store, doubt(new("doute", at: day(-4))))
        _ = await put(store, saved(new("enregistré 1", at: day(-3))))
        _ = await put(store, saved(new("enregistré 2", at: day(-2))))
        var typing = saved(new("adresse en cours", at: day(-5)))
        typing.typed = ["lea@", "", ""]
        _ = await put(store, typing)
        #expect(await put(store, new("nouveau")) == .whole)
        #expect(await store.all().map(\.draft.body) == ["nouveau", "enregistré 2", "doute", "adresse en cours"])
    }

    @Test func theSizeIsALimitToo() async throws {
        let store = store { $0.totalBytes = 8_000 }
        _ = await put(store, new("gros"), [file("a.bin", 6_000)])
        #expect(await put(store, new("nouveau"), [file("b.bin", 6_000)]) == .crowded)
        let kept = await store.all()
        #expect(kept.count == 2 && kept.allSatisfy { $0.files.count == 1 && $0.unkept.isEmpty })
    }

    @Test func anOldMessageStaysUnlessTheServerHasIt() async throws {
        let store = store()
        _ = await put(store, new("texte", at: day(-31)))
        _ = await put(store, doubt(saved(new("doute", at: day(-40)))))
        _ = await put(store, saved(new("enregistré", at: day(-31))))
        #expect(await store.all().map(\.draft.body) == ["texte", "doute"])
    }

    /// A file that cannot be written is said to be missing: the message does not go without it in silence.
    // Root (the Linux job's container) writes through permissions.
    @Test(.disabled(if: getuid() == 0, "root writes through permissions"))
    func aFileThatIsNotWrittenIsSaid() async throws {
        let store = store()
        let draft = new("a")
        let files = [file("petit.txt", 100), file("gros.bin", 200)]
        _ = await put(store, draft)
        let folder = store.directory.appendingPathComponent(draft.id)
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: folder.path)
        #expect(await put(store, draft, files) == .nothing, "the copy of before stays")
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder.path)
        #expect(await put(store, draft, files) == .whole)
        try FileManager.default.removeItem(at: folder.appendingPathComponent("\(files[1].id.uuidString).bin"))
        let kept = try #require(await store.all().first)
        let back = await store.files(of: kept)
        #expect(back.files.map(\.filename) == ["petit.txt"] && !back.missed.isEmpty && back.lost?.contains("gros.bin") == true)
    }

    /// A quote too large is left out and fetched again, without the file the user had removed.
    @Test func aQuoteTooLargeIsFetchedAgain() async throws {
        let store = store { $0.textBytes = 3_000 }
        var draft = new("a")
        draft.draft.kind = .forward
        draft.draft.sourceId = "m1"
        draft.draft.quoteResolved = true
        draft.draft.quotedBodyHtml = String(repeating: "x", count: 9_000)
        draft.draft.forwarded = [ForwardedPart(messageId: "m1", part: "2", filename: "a.pdf"), ForwardedPart(messageId: "m1", part: "3", contentId: "c")]
        #expect(await put(store, draft) == .whole)
        let kept = try #require(await store.all().first).draft
        #expect(kept.body == "a" && kept.quotedBodyHtml == nil && !kept.quoteResolved && kept.onlyParts == ["m1/2"])
        draft.draft.body = String(repeating: "x", count: 9_000)
        #expect(await put(store, draft) == .nothing)
    }

    @Test func whatIsOverDoesNotComeBack() async throws {
        let store = store()
        let sent = new("envoyé")
        _ = await put(store, sent)
        store.drop(sent.id)
        #expect(await put(store, sent) == .nothing, "a late write")
        let open = new("ouvert")
        _ = await put(store, open)
        store.erase(open.id)
        #expect(await store.all().isEmpty)
        #expect(await put(store, open) == .whole, "its composer goes on")
        store.update(open.id) { $0.isAside = true }
        store.update(sent.id) { $0.isAside = true }
        #expect(await store.all().map(\.isAside) == [true])
    }

    /// Known by the next run of the app, and forgotten with the rest.
    @Test func theMailsTakenBackAreRemembered() async {
        let first = store()
        first.setTakenBack("s1", true)
        first.setTakenBack("s2", true)
        first.setTakenBack("s2", false)
        #expect(await first.takenBack() == ["s1"])
        #expect(await store().takenBack() == ["s1"])
        #expect(await store().all().isEmpty, "not a message")
        LocalDraftStore.purge(root: root)
        #expect(await store().takenBack().isEmpty)
    }

    /// Signed out: nothing stays, and nothing is written after.
    @Test func aSignOutErasesEverything() async throws {
        let store = store()
        _ = await put(store, new("a"), [file("a.txt", 10)])
        LocalDraftStore.purge(root: root)
        #expect(!FileManager.default.fileExists(atPath: root.path))
        #expect(await put(store, new("b")) == .nothing)
        #expect(!FileManager.default.fileExists(atPath: root.path))
        #expect(await put(self.store(), new("c")) == .whole, "the next one signed in")
    }

    /// Kept by a version that lacked a field, or had one more.
    @Test func anotherVersionsCopyIsRead() async throws {
        let data = try JSONEncoder().encode(new("a"))
        var json = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        var draft = try #require(json["draft"] as? [String: Any])
        draft["signatureOff"] = nil
        json["unkept"] = nil
        json["later"] = "x"
        json["draft"] = draft
        #expect(LocalDraftStore.decoded(try JSONSerialization.data(withJSONObject: json))?.draft.body == "a")
    }
}

/// The phone's copy against the server's draft.
@Suite struct LocalDraftStandingTests {
    private final class Server: ClientTransport, @unchecked Sendable {
        /// The drafts of the folder, and whether it has more pages.
        var uids: [Int] = []
        var hasMore = false
        /// The draft that answers the message.
        var reply: (uid: Int, date: String, text: String)?

        func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
            let lists = try FixtureTransport.fixture("messages") as? [String: [String: Any]] ?? [:]
            var row = (lists.values.first?["messages"] as? [[String: Any]])?.first ?? [:]
            let json: Any
            switch operationID {
            case "mailSend_getReplyDraft":
                json = ["draft": reply.map { ["id": "d1", "folder": "Drafts", "account_id": "a", "uid": String($0.uid)] as Any } ?? NSNull()]
            case let list where list.lowercased().contains("listmessages"):
                json = [
                    "messages": uids.map { uid in row.merging(["uid": String(uid)]) { $1 } }, "total": uids.count,
                    "nextCursor": hasMore ? "c" as Any : NSNull(),
                ]
            case let body where body.lowercased().contains("getbody"):
                let bodies = try FixtureTransport.fixture("bodies") as? [String: [String: Any]] ?? [:]
                var found = bodies.values.first ?? [:]
                found["html"] = NSNull()
                found["pgp"] = NSNull()
                found["text"] = reply?.text ?? ""
                json = found
            default:
                row["uid"] = String(reply?.uid ?? 0)
                row["folder"] = "Drafts"
                row["account_id"] = "a"
                row["date"] = reply?.date
                row["subject"] = "Re: S"
                row["unsubscribed_at"] = NSNull()
                json = row
            }
            var fields = HTTPFields()
            fields[.contentType] = "application/json"
            return (HTTPResponse(status: .ok, headerFields: fields), HTTPBody(try JSONSerialization.data(withJSONObject: json)))
        }
    }

    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private let ref = DraftPointer(uid: 4, folder: "Drafts", accountId: "a")

    /// Kept an hour ago.
    private func kept(_ saved: DraftPointer?, isSaved: Bool = false, reply: Bool = false, doubt: Bool = false) -> LocalDraft {
        var draft = LocalDraft(id: "x", at: now.addingTimeInterval(-3_600), draft: Draft(subject: "Re: S", body: "Bonjour\n", saved: saved), isSaved: isSaved)
        if reply {
            draft.draft.kind = .reply
            draft.draft.sourceId = "m1"
        }
        if doubt {
            _ = draft.sendKey.key(for: OutgoingMessage(from: SenderIdentity(accountId: "a", name: "", email: ""), to: [], subject: "", body: ""))
        }
        return draft
    }

    private func standing(_ kept: LocalDraft, _ change: (Server) -> Void = { _ in }) async throws -> LocalDraftStanding {
        let server = Server()
        change(server)
        let client = PlimailClient(serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore(), transport: server)
        return try await client.standing(of: kept, now: now)
    }

    @Test func aDraftStillThereIsReplaced() async throws {
        #expect(try await standing(kept(ref)) { $0.uids = [9, 4] } == .phone(ref, isElsewhere: false))
        #expect(try await standing(kept(nil)) == .phone(nil, isElsewhere: false))
        #expect(try await standing(kept(ref, isSaved: true)) { $0.uids = [9]; $0.hasMore = true } == .phone(ref, isElsewhere: false), "the page does not tell")
    }

    /// Sent or deleted on another device.
    @Test func aDraftGoneElsewhere() async throws {
        #expect(try await standing(kept(ref, isSaved: true)) == .over, "the server had all of it")
        #expect(try await standing(kept(ref)) == .phone(nil, isElsewhere: true), "not what was written since")
        #expect(try await standing(kept(ref, isSaved: true, doubt: true)) == .phone(nil, isElsewhere: false), "only the user can tell")
        var fresh = kept(ref, isSaved: true)
        fresh.at = now.addingTimeInterval(-5)
        #expect(try await standing(fresh) == .phone(ref, isElsewhere: false), "not in the list yet")
    }

    @Test func aReplyWrittenElsewhereToo() async throws {
        let later = "2027-01-15T08:30:00.000Z", before = "2027-01-15T06:00:00.000Z"
        // Another text, newer than the phone's.
        guard case .newer(let draft) = try await standing(kept(nil, reply: true), { $0.reply = (7, later, "Autre") }) else {
            Issue.record("the newer one")
            return
        }
        #expect(draft.body == "Autre" && draft.saved == DraftPointer(uid: 7, folder: "Drafts", accountId: "a"))
        #expect(try await standing(kept(nil, reply: true)) { $0.reply = (7, before, "Autre") } == .phone(nil, isElsewhere: false), "older")
        #expect(
            try await standing(kept(nil, reply: true)) { $0.reply = (7, before, "Bonjour\n\nSignature") }
                == .phone(DraftPointer(uid: 7, folder: "Drafts", accountId: "a"), isElsewhere: false), "its own save, whose answer was lost")
        #expect(try await standing(kept(ref, isSaved: true, reply: true)) == .over)
    }
}
