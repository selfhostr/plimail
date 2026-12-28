import Foundation
import PlimailKitTesting
import Testing

@testable import PlimailKit

private func signedIn() async throws -> (PlimailClient, FixtureTransport) {
    let transport = FixtureTransport()
    let client = PlimailClient(
        serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore(), transport: transport)
    _ = try await client.login(username: FixtureTransport.username, password: FixtureTransport.password)
    _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
    return (client, transport)
}

private let personnel = "3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11"
private let travail = "7a1d9c34-2e5f-4b8a-a3c6-0f9e8d7c6b52"
private let draftId = "c1a20009-3b4c-4d5e-9f6a-7b8c9d0e1f2a"

private func message(_ id: String, day: Int) -> MessageSummary {
    MessageSummary(
        id: id, accountId: "a", subject: id, fromName: nil, fromEmail: nil,
        date: Date(timeIntervalSince1970: Double(day) * 86400), snippet: nil, isRead: true)
}

private func query(_ transport: FixtureTransport) -> [URLQueryItem] {
    URLComponents(string: transport.requests.last?.path ?? "")?.queryItems ?? []
}

@Suite struct Paging {
    @Test func pagesFollowTheCursorToTheEnd() async throws {
        let (client, transport) = try await signedIn()
        let first = try await client.messagePage(accountId: personnel, mailboxPath: "INBOX", limit: 4)
        #expect(first.messages.count == 4)
        #expect(first.nextCursor == "4")
        let second = try await client.messagePage(accountId: personnel, mailboxPath: "INBOX", limit: 4, cursor: "4")
        #expect(query(transport).contains(URLQueryItem(name: "cursor", value: "4")))
        #expect(second.messages.map(\.subject) == ["Re: Covoiturage lundi", "Votre vélo est prêt"])
        #expect(second.nextCursor == nil)
    }

    /// The list is flat unless conversations are asked for: a flat page has no conversation, one read with
    /// `conversations=true` keeps what the server says of each row.
    @Test func aFlatPageHasNoConversationAndAConversationPageKeepsIt() async throws {
        let (client, transport) = try await signedIn()
        let flat = try await client.messagePage(accountId: personnel, mailboxPath: "INBOX", limit: 4)
        #expect(!(query(transport).contains { $0.name == "conversations" }))
        #expect(flat.messages.allSatisfy { $0.conversation == nil })
        let together = try await client.messagePage(accountId: personnel, mailboxPath: "INBOX", limit: 4, conversations: true)
        #expect(query(transport).contains(URLQueryItem(name: "conversations", value: "true")))
        #expect(together.messages.first?.conversation?.count == 3)
        #expect(together.messages.first?.conversation?.role == .folder)
        #expect(together.messages.first?.conversation?.threadId == "thread-of-three")
        #expect(together.messages.last?.conversation == nil)
    }

    /// A label's list stays flat whatever the preference says.
    @Test func aLabelListIsNeverAskedForConversations() async throws {
        let (client, transport) = try await signedIn()
        _ = try? await client.messagePage(accountId: "", mailboxPath: MessageFeed.Source.label("l1").path, limit: 4, conversations: true)
        #expect(!(query(transport).contains { $0.name == "conversations" }))
    }

    @Test func oneSourceShowsWhatItLoaded() {
        let source = MessageFeed.Source(accountId: "a", path: "INBOX")
        var feed = MessageFeed(sources: [source])
        #expect(!feed.isLoaded)
        feed.add(MessagePage(messages: [message("m3", day: 3), message("m2", day: 2)], nextCursor: "2"), from: source)
        #expect(feed.isLoaded)
        #expect(feed.visible.map(\.id) == ["m3", "m2"])
        #expect(feed.sourcesToLoad == [source])
        #expect(feed.cursor(for: source) == "2")
        feed.add(MessagePage(messages: [message("m1", day: 1)], nextCursor: nil), from: source)
        #expect(feed.visible.map(\.id) == ["m3", "m2", "m1"])
        #expect(!feed.hasMore)
        #expect(feed.sourcesToLoad.isEmpty)
    }

    /// Account A's first page reaches day 8, B's reaches day 2: B's days 2 to 7 wait until A has shown it has
    /// nothing there, so that the list never puts an older message above a newer one still unloaded.
    @Test func theUnifiedListWaitsForTheSlowestSource() {
        let a = MessageFeed.Source(accountId: "a", path: "INBOX")
        let b = MessageFeed.Source(accountId: "b", path: "INBOX")
        var feed = MessageFeed(sources: [a, b])
        feed.add(MessagePage(messages: [message("a10", day: 10), message("a8", day: 8)], nextCursor: "a-next"), from: a)
        #expect(!feed.isLoaded)
        feed.add(
            MessagePage(messages: [message("b9", day: 9), message("b5", day: 5), message("b2", day: 2)], nextCursor: "b"),
            from: b)
        #expect(feed.visible.map(\.id) == ["a10", "b9", "a8"])
        #expect(feed.sourcesToLoad == [a])
        feed.add(MessagePage(messages: [message("a6", day: 6), message("a1", day: 1)], nextCursor: nil), from: a)
        #expect(feed.visible.map(\.id) == ["a10", "b9", "a8", "a6", "b5", "b2"])
        #expect(feed.sourcesToLoad == [b])
    }

    @Test func aRemovedMessageDoesNotMoveTheFrontier() {
        let source = MessageFeed.Source(accountId: "a", path: "INBOX")
        var feed = MessageFeed(sources: [source])
        feed.add(MessagePage(messages: [message("m3", day: 3), message("m2", day: 2)], nextCursor: "2"), from: source)
        feed.messages.removeAll { $0.id == "m2" }
        #expect(feed.frontier == Date(timeIntervalSince1970: 2 * 86400))
        feed.add(MessagePage(messages: [message("m3", day: 3)], nextCursor: "2"), from: source)
        #expect(feed.messages.map(\.id) == ["m3"], "a page that repeats a message does not add it twice")
    }
}

@Suite struct Searching {
    @Test func searchReachesOtherFoldersAndCarriesTheScope() async throws {
        let (client, transport) = try await signedIn()
        let found = try await client.search("vélo")
        #expect(Set(found.map(\.subject)) == ["Sortie vélo dimanche", "Votre vélo est prêt"])
        #expect(query(transport).contains(URLQueryItem(name: "q", value: "vélo")))
        _ = try await client.search("jeudi", accountId: travail, mailboxPath: "INBOX", limit: 20)
        let items = query(transport)
        #expect(items.contains(URLQueryItem(name: "accountId", value: travail)))
        #expect(items.contains(URLQueryItem(name: "folder", value: "INBOX")))
        #expect(items.contains(URLQueryItem(name: "limit", value: "20")))
    }
}

@Suite struct Drafts {
    private let from = SenderIdentity(accountId: "acc", aliasId: "al", name: "Alex", email: "hello@example.org")

    @Test func saveReplacesThePreviousCopy() async throws {
        let (client, transport) = try await signedIn()
        let message = OutgoingMessage(from: from, to: ["jonas@example.com"], subject: "Vélo", body: "Départ 9 h")
        let first = try #require(try await client.saveDraft(message, replacing: nil))
        #expect(first == DraftPointer(uid: 101, folder: "Drafts", accountId: "acc"))
        #expect(transport.lastBody?["existingUid"] == nil)
        #expect(transport.lastBody?["to"] as? [String] == ["jonas@example.com"])
        #expect(transport.lastBody?["editedSignature"] == nil)

        let second = try #require(try await client.saveDraft(message, replacing: first))
        #expect(second.uid == 102)
        #expect(transport.lastBody?["existingUid"] as? Int == 101)
        #expect(transport.lastBody?["existingFolder"] as? String == "Drafts")
        #expect(transport.lastBody?["existingAccountId"] as? String == "acc")

        try await client.deleteDraft(second)
        #expect(transport.requests.last?.method == .delete)
        #expect(transport.requests.last?.path?.hasPrefix("/api/mail/draft/102?") == true)
    }

    @Test func sendDeletesTheDraftAndKeepsTheSignatureOnce() async throws {
        let (client, transport) = try await signedIn()
        let message = OutgoingMessage(
            from: from, to: ["jonas@example.com"], subject: "Vélo", body: "Départ 9 h\n--\nAlex",
            draft: DraftPointer(uid: 31, folder: "Drafts", accountId: "acc"), bodyHasSignature: true)
        _ = try await client.send(message, key: "k")
        let draft = try #require(transport.lastBody?["draft"] as? [String: Any])
        #expect(draft["uid"] as? Int == 31)
        #expect(draft["folder"] as? String == "Drafts")
        #expect(transport.lastBody?["editedSignature"] as? String == "")
    }

    @Test func aDraftOpensAgainWithItsRecipientsAndUid() async throws {
        let (client, _) = try await signedIn()
        let detail = try await client.message(id: draftId)
        let body = try await client.body(messageId: draftId)
        let draft = try #require(Draft.resuming(detail, body: body))
        #expect(draft.to == ["jonas@example.com"])
        #expect(draft.bcc == ["lea.rossi@example.net"])
        #expect(draft.subject == "Sortie vélo dimanche")
        #expect(draft.body.hasPrefix("Salut Jonas,"))
        #expect(draft.saved == DraftPointer(uid: 31, folder: "Drafts", accountId: personnel))
        #expect(draft.accountId == personnel)
        #expect(draft.bodyHasSignature)
        #expect(draft.forwarded.isEmpty)
        var noUid = detail
        noUid.uid = ""
        #expect(Draft.resuming(noUid, body: body) == nil, "without a uid a save could not replace it")
    }

    @Test func aDraftKeepsItsFiles() async throws {
        let (client, transport) = try await signedIn()
        let detail = try await client.message(id: draftId)
        var body = try await client.body(messageId: draftId)
        body.attachments = [Attachment(part: "2", filename: "parcours.pdf", type: "application/pdf", size: 48213)]
        let draft = try #require(Draft.resuming(detail, body: body))
        #expect(draft.forwarded == [ForwardedPart(messageId: draftId, part: "2", filename: "parcours.pdf", size: 48213)])

        var message = OutgoingMessage(from: from, to: draft.to, subject: draft.subject, body: draft.body)
        message.forwarded = draft.forwarded
        func sent() -> [String]? {
            (transport.lastBody?["forwardedAttachments"] as? [[String: Any]])?.map { "\($0["messageId"] ?? "")/\($0["part"] ?? "")" }
        }
        _ = try await client.saveDraft(message, replacing: draft.saved)
        #expect(sent() == ["\(draftId)/2"], "saved again")
        _ = try await client.send(message, key: "k")
        #expect(sent() == ["\(draftId)/2"], "sent")
    }

    /// The iPhone writes plain text: a draft of the web with pictures in its text says it would lose them.
    @Test func aDraftSaysThatItWouldLoseItsPictures() async throws {
        let (client, _) = try await signedIn()
        let detail = try await client.message(id: draftId)
        #expect(Draft.resuming(detail, body: MessageBody(html: "<p>Salut</p>", text: nil))?.losesPictures == false)
        #expect(Draft.resuming(detail, body: MessageBody(html: "<p>Salut <IMG src=\"data:x\"></p>", text: "Salut"))?.losesPictures == true)
    }

    @Test func aMissedFileIsAskedAboutUntilItIsAttached() {
        var missed = MissedFiles()
        #expect(missed.isEmpty)
        missed.miss("devis.pdf")
        missed.attached("autre.pdf")
        #expect(missed.question == "« devis.pdf » n'a pas pu être joint. Envoyer le message sans ce fichier ?")
        missed.miss(nil)
        #expect(missed.question == "2 fichiers n'ont pas pu être joints. Envoyer le message sans eux ?")
        missed.attached("devis.pdf")
        #expect(missed.question == "Un fichier n'a pas pu être joint. Envoyer le message sans lui ?")
        missed.attached(nil)
        #expect(!missed.isEmpty, "another photo is not the missed one")
    }
}

@Suite struct ListNames {
    private let own: Set<String> = ["alex@example.org"]

    private func sent(to: [MailAddress]?) -> MessageSummary {
        MessageSummary(
            id: "s", accountId: "a", subject: nil, fromName: "Alex Martin", fromEmail: "Alex@Example.org ", date: nil,
            snippet: nil, isRead: true, to: to)
    }

    /// In Envoyés every row read the user's own name: mail the user sent names who it went to, as on the web.
    @Test func sentMailNamesWhoItWentTo() {
        let mathieu = MailAddress(name: "Mathieu", email: "m@x.test")
        #expect(sent(to: [mathieu]).listName(ownAddresses: own) == "Mathieu")
        #expect(sent(to: [mathieu, MailAddress(email: "s@x.test")]).listName(ownAddresses: own) == "Mathieu, s@x.test")
        let many = (1...4).map { MailAddress(name: "P\($0)", email: "p\($0)@x.test") }
        #expect(sent(to: many).listName(ownAddresses: own) == "P1, P2 +2")
        // a Sent box names recipients even from an address the app does not know
        let alias = MessageSummary(id: "a", accountId: "a", subject: nil, fromName: "Me", fromEmail: "other@x.test", date: nil, snippet: nil, isRead: true, to: [mathieu])
        #expect(alias.listName(ownAddresses: own) == "Me")
        #expect(alias.listName(ownAddresses: own, inSentBox: true) == "Mathieu")
        #expect(sent(to: [MailAddress(name: "Alex", email: "ALEX@example.org")]).listName(ownAddresses: own) == "Alex Martin")
        #expect(sent(to: nil).listName(ownAddresses: own) == "Alex Martin")
        let received = MessageSummary(
            id: "r", accountId: "a", subject: nil, fromName: "Mathieu", fromEmail: "m@x.test", date: nil, snippet: nil,
            isRead: true, to: [MailAddress(email: "alex@example.org")])
        #expect(received.listName(ownAddresses: own) == "Mathieu")
    }

    @Test func listRowsCarryTheirRecipients() async throws {
        let (client, _) = try await signedIn()
        let drafts = try await client.messagePage(accountId: personnel, mailboxPath: "Drafts")
        #expect(drafts.messages.first?.to == [MailAddress(name: "Jonas Weber", email: "jonas@example.com")])
        #expect(drafts.messages.first?.listName(ownAddresses: ["alex@example.org"]) == "Jonas Weber")
    }
}
