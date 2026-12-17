import Foundation
import HTTPTypes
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

private let camille = "c1a20001-3b4c-4d5e-9f6a-7b8c9d0e1f2a"
private let jonas = "c1a20003-3b4c-4d5e-9f6a-7b8c9d0e1f2a"

private var utc: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    return calendar
}

@Suite struct Reading {
    @Test func messageHeadersKeepTheSenderAddress() async throws {
        let (client, _) = try await signedIn()
        let message = try await client.message(id: camille)
        #expect(message.subject == "Dîner samedi ?")
        #expect(message.from == MailAddress(name: "Camille Durand", email: "camille@example.net"))
        #expect(message.to == [MailAddress(name: "Alex Martin", email: "alex@example.org")])
        #expect(message.messageId == "<m1@example.net>")
        #expect(message.folder == "INBOX")
        #expect(message.accountEmail == "alex@example.org")
    }

    @Test func bodyWithBlockedImagesAndAttachments() async throws {
        let (client, transport) = try await signedIn()
        let body = try await client.body(messageId: camille)
        #expect(body.html?.contains("Bonjour Alex") == true)
        #expect(body.remoteImagesBlocked)

        let withImages = try await client.body(messageId: camille, remoteImages: true)
        #expect(withImages.html != nil)
        let path = try #require(transport.requests.last?.path)
        #expect(URLComponents(string: path)?.queryItems?.contains(URLQueryItem(name: "remoteImages", value: "1")) == true)

        let attached = try await client.body(messageId: jonas)
        #expect(attached.attachments == [
            Attachment(part: "2", filename: "Parcours-Moléson.pdf", type: "application/pdf", size: 188416)
        ])
        #expect(attached.attachments[0].badge == "PDF")
        #expect(try await client.attachment(messageId: jonas, part: "2") == FixtureTransport.pixel)
    }

    @Test func aMessageWithoutStoredHTMLReadsAsText() async throws {
        let (client, _) = try await signedIn()
        let body = try await client.body(messageId: "c1a20002-3b4c-4d5e-9f6a-7b8c9d0e1f2a")
        #expect(body.html == nil)
        #expect(body.text?.isEmpty == false)
        #expect(!body.remoteImagesBlocked)
    }

    /// One mail per row: a row that was read as a conversation (a list kept before the user turned grouping off)
    /// still archives, trashes and moves that one message by its id, never the thread.
    @Test func aFlattenedConversationRowActsOnItsOwnMessageOnly() async throws {
        let (client, transport) = try await signedIn()
        let row = MessageSummary(
            id: camille, accountId: "a1", subject: "Dîner", fromName: nil, fromEmail: nil, date: nil, snippet: nil,
            isRead: true, threadId: "thread-of-three", messageCount: 3, folder: "INBOX")
        #expect(row.isConversation)
        #expect(!row.flattened.isConversation)
        #expect(row.flattened.id == camille)
        #expect(try await client.archive(rows: [row.flattened]) == [camille])
        #expect(transport.requests.last?.path?.hasSuffix("/api/mail/messages/bulk-archive") == true)
        #expect(transport.lastBody?["ids"] as? [String] == [camille])
        #expect(transport.lastBody?["threads"] == nil)
        #expect(try await client.trash(conversations: [row.flattened]).isEmpty, "a lone mail is never trashed as a thread")
        #expect(try await client.move(rows: [row.flattened], to: Mailbox(
            id: "a1/Voyages", accountId: "a1", path: "Voyages", name: "Voyages", role: .other)) == [camille])
        #expect(transport.requests.last?.path?.hasSuffix("/api/mail/messages/bulk-move") == true)
        #expect(transport.lastBody?["ids"] as? [String] == [camille])
    }

    @Test func actionsSendTheMessageIds() async throws {
        let (client, transport) = try await signedIn()
        try await client.setRead(messageId: camille, true)
        #expect(transport.lastBody?["read"] as? Bool == true)
        try await client.setStarred(messageId: camille, true)
        #expect(transport.lastBody?["starred"] as? Bool == true)
        #expect(try await client.archive(messageIds: [camille]) == [camille])
        #expect(try await client.setRead(messageIds: [camille], false) == [camille])
        #expect(transport.lastBody?["read"] as? Bool == false)
        #expect(transport.lastBody?["ids"] as? [String] == [camille])
        try await client.markAllRead(accountId: "a1", folder: "INBOX")
        #expect(transport.lastBody?["folder"] as? String == "INBOX")
        #expect(try await client.move(messageIds: [camille], to: "Voyages") == [camille])
        #expect(transport.lastBody?["folder"] as? String == "Voyages")
        try await client.delete(messageId: camille)
        #expect(transport.requests.last?.method == .delete)
        try await client.syncNow()
        await #expect(throws: PlimailError.rejected("notFound", message: nil)) {
            try await client.message(id: "00000000-0000-4000-8000-000000000000")
        }
    }

    @Test func proxiedImageTakesTheReference() async throws {
        let (client, transport) = try await signedIn()
        let data = try await client.proxiedImage(messageId: camille, reference: "https://example.net/a.png")
        #expect(data == FixtureTransport.pixel)
        let path = try #require(transport.requests.last?.path)
        #expect(URLComponents(string: path)?.queryItems?.first?.value == "https://example.net/a.png")
    }

    /// The query of a proxy URL goes out as the server wrote it, signature included, with the app's credential.
    @Test func proxiedImageKeepsTheSignatureAndTheCredential() async throws {
        let (client, transport) = try await signedIn()
        let query = [
            URLQueryItem(name: "u", value: "https://example.net/a b.png?x=1&y=2+3"),
            URLQueryItem(name: "w", value: "320"), URLQueryItem(name: "s", value: "ab_-12"),
        ]
        let data = try await client.proxiedImage(messageId: camille, query: query)
        #expect(data == FixtureTransport.pixel)
        let request = try #require(transport.requests.last)
        let items = try #require(URLComponents(string: request.path ?? "")?.queryItems)
        #expect(items.map(\.name) == ["u", "w", "s"])
        #expect(items[0].value == "https://example.net/a b.png?x=1&y=2+3")
        #expect(items[2].value == "ab_-12")
        #expect(request.headerFields[.cookie]?.hasPrefix("connect.sid=") == true)
    }
}

@Suite struct EventEditing {
    @Test func updateAndDeleteHitTheEventRoutes() async throws {
        let (client, transport) = try await signedIn()
        let event = NewEvent(
            calendarId: "c1", summary: "Dîner", location: "", allDay: false, start: Date(timeIntervalSince1970: 0),
            end: Date(timeIntervalSince1970: 3600))
        // The fixture server does not know the routes: what matters is the request that goes out.
        _ = try? await client.update(eventId: "e1", event)
        #expect(transport.requests.last?.method == .patch)
        #expect(transport.requests.last?.path == "/api/calendar/events/e1")
        #expect(transport.lastBody?["summary"] as? String == "Dîner")
        _ = try? await client.deleteEvent(eventId: "e1")
        #expect(transport.requests.last?.method == .delete)
        #expect(transport.requests.last?.path?.hasPrefix("/api/calendar/events/e1") == true)
    }
}

@Suite struct SignatureText {
    @Test func plainTextOfHTML() {
        let signature = MailSignature(id: "s", name: "Pro", html: "<div>Alex &amp; Co</div><div><br></div><div>+41 79</div>")
        #expect(signature.plainText == "Alex & Co\n\n+41 79")
        #expect(signature.isSimple)
    }

    @Test func richOrImageSignaturesAreNotEditedAsText() {
        #expect(!MailSignature(id: "s", name: "", html: "<div><img src=\"x\"></div>").isSimple)
        #expect(!MailSignature(id: "s", name: "", html: "<div style=\"color:red\">a</div>").isSimple)
        #expect(!MailSignature(id: "s", name: "", html: "<a href=\"https://e.org\">a</a>").isSimple)
    }

    @Test func typedTextBecomesBlocks() {
        #expect(MailSignature.html(fromPlain: "A <b>\n\nB") == "<div>A &lt;b&gt;</div><div><br></div><div>B</div>")
    }

    /// The composer shows the signature's images where they stand, as the web does: an upload, a raster
    /// `data:` picture and an `https:` one; any other image (a relative path, SVG) is left out.
    @Test func partsKeepTheImagesThePreviewMayDraw() throws {
        let id = "0b5c7a3e-1f2d-4c6b-9a8e-7d6c5b4a3f21"
        let png = FixtureTransport.pixel.base64EncodedString()
        let html = "<div>Noé Martin</div><div><img src=\"/api/signature-images/\(id.uppercased())\" alt=\"Logo\" "
            + "width=\"120px\"></div><div>+41 79 &amp; co</div><p><img src='data:image/png;base64,\(png)' height=40>"
            + "<img src=\"https://example.org/a.png?x=1&amp;y=2\"><img src=\"/x.png\">"
            + "<img src=\"data:image/svg+xml;base64,PHN2Zz4=\"></p>"
        let parts = MailSignature(id: "s", name: "", html: html).parts
        #expect(parts.count == 5)
        #expect(parts.first == .text("Noé Martin"))
        #expect(parts[1] == .image(.uploaded(id: id), alt: "Logo", width: 120, height: nil))
        #expect(parts[2] == .text("+41 79 & co"))
        #expect(parts[3] == .image(.data(FixtureTransport.pixel), alt: "", width: nil, height: 40))
        let remote = try #require(URL(string: "https://example.org/a.png?x=1&y=2"))
        #expect(parts[4] == .image(.remote(remote), alt: "", width: nil, height: nil))
    }

    @Test func aSignatureWithoutImagesIsItsText() {
        let parts = MailSignature(id: "s", name: "", html: "<div>Alex</div><div><br></div><div>+41 79</div>").parts
        #expect(parts == [.text("Alex\n\n+41 79")])
        #expect(MailSignature(id: "s", name: "", html: "<img src=\"http://e.org/a.png\">").parts.isEmpty)
    }

    @Test func imageSourcesAreCheckedLikeTheWeb() {
        #expect(SignatureImageSource(src: "/api/signature-images/not-a-uuid") == nil)
        #expect(SignatureImageSource(src: "/api/signature-images/0b5c7a3e-1f2d-4c6b-9a8e-7d6c5b4a3f21/x") == nil)
        #expect(SignatureImageSource(src: "//cdn.example.org/a.png") == nil)
        #expect(SignatureImageSource(src: "javascript:alert(1)") == nil)
        #expect(SignatureImageSource(src: "data:text/html;base64,PGI+") == nil)
    }

    /// An uploaded image is fetched with the app's credential, at its own path.
    @Test func signatureImageIsFetchedWithTheCredential() async throws {
        let (client, transport) = try await signedIn()
        let data = try await client.signatureImage(id: "0B5C7A3E-1F2D-4C6B-9A8E-7D6C5B4A3F21")
        #expect(data == FixtureTransport.pixel)
        let request = try #require(transport.requests.last)
        #expect(request.method == .get)
        #expect(request.path == "/api/signature-images/0b5c7a3e-1f2d-4c6b-9a8e-7d6c5b4a3f21")
        #expect(request.headerFields[.cookie]?.hasPrefix("connect.sid=") == true)
        await #expect(throws: PlimailError.self) { try await client.signatureImage(id: "../mail/messages") }
    }
}

@Suite struct Writing {
    private let detail = MessageDetail(
        id: "m", accountId: "acc", accountEmail: "alex@example.org", folder: "INBOX", messageId: "<m1@example.net>",
        references: "<m0@example.net>", subject: "Dîner samedi ?",
        from: MailAddress(name: "Camille Durand", email: "camille@example.net"),
        to: [MailAddress(name: "Alex", email: "alex@example.org"), MailAddress(email: "lea@example.net")],
        cc: [MailAddress(email: "Camille@example.net"), MailAddress(email: "jonas@example.com")],
        date: Date(timeIntervalSince1970: 0), isRead: true)

    @Test func replyGoesToTheSenderInTheThread() {
        let draft = Draft.answering(.reply, to: detail, bodyText: "Salut\nÀ samedi", ownAddresses: ["alex@example.org"])
        #expect(draft.to == ["camille@example.net"])
        #expect(draft.cc.isEmpty)
        #expect(draft.subject == "Re: Dîner samedi ?")
        #expect(draft.inReplyTo == "<m1@example.net>")
        #expect(draft.references == "<m0@example.net> <m1@example.net>")
        #expect(draft.accountId == "acc")
        #expect(draft.quotedBody?.hasSuffix("> Salut\n> À samedi") == true)
    }

    @Test func replyToAllLeavesOutTheUserAndTheSender() {
        let draft = Draft.answering(.replyAll, to: detail, bodyText: nil, ownAddresses: ["ALEX@example.org"])
        #expect(draft.to == ["camille@example.net"])
        #expect(draft.cc == ["lea@example.net", "jonas@example.com"])
        #expect(draft.quotedBody == nil)
    }

    @Test func replyToHeaderWinsAndRePrefixIsNotDoubled() {
        var message = detail
        message.replyTo = [MailAddress(email: "list@example.net")]
        message.subject = "RE: Dîner"
        let draft = Draft.answering(.reply, to: message, bodyText: nil, ownAddresses: [])
        #expect(draft.to == ["list@example.net"])
        #expect(draft.subject == "RE: Dîner")
    }

    @Test func forwardHasNoRecipientAndCarriesTheHeaders() {
        let draft = Draft.answering(.forward, to: detail, bodyText: "Texte", ownAddresses: [])
        #expect(draft.to.isEmpty)
        #expect(draft.subject == "Tr: Dîner samedi ?")
        #expect(draft.inReplyTo == nil)
        #expect(draft.quotedBody?.contains("De : Camille Durand <camille@example.net>") == true)
        #expect(draft.quotedBody?.hasSuffix("\n\nTexte") == true)
    }

    @Test func anAnswerRemembersItsOriginalToFetchItsQuote() {
        let draft = Draft.answering(.forward, to: detail, bodyText: "Texte", ownAddresses: [])
        #expect(draft.kind == .forward)
        #expect(draft.sourceId == detail.id)
        #expect(draft.quoteHeader.first == "---------- Message transféré ----------")
        #expect(draft.quoteResolved == false)
    }

    @Test func theHTMLQuoteEscapesItsHeaderAndKeepsTheOriginal() {
        let reply = Draft.quoteHtml(header: ["A <a@b.c> a écrit :"], original: "<p>Salut</p>", forward: false)
        #expect(reply.contains("A &lt;a@b.c&gt; a écrit :"))
        #expect(reply.contains("<blockquote"))
        #expect(reply.hasSuffix("<p>Salut</p></blockquote>"))
        let forward = Draft.quoteHtml(header: ["De : x", "Objet : y"], original: "<p>Salut</p>", forward: true)
        #expect(forward.contains("De : x<br>Objet : y"))
        #expect(!forward.contains("<blockquote"))
    }

    @Test func aTemplateBecomesPlainText() {
        let template = MailTemplate(id: "1", name: "Merci", html: "<p>Bonjour,</p><p>Merci&nbsp;!</p>")
        #expect(template.text == "Bonjour,\nMerci !")
    }

    @Test func quotedTextComesFromTheHTMLWhenThereIsNoText() {
        let body = MessageBody(
            html: "<style>\np{color:red}\n</style><p>Bonjour&nbsp;Alex,</p><p>A &lt; B &amp; C<br>fin</p>\n\n\n<div></div>",
            text: nil)
        #expect(body.plainText == "Bonjour Alex,\nA < B & C\nfin")
        #expect(MessageBody(html: "<p>x</p>", text: "Texte").plainText == "Texte")
        #expect(MessageBody(html: nil, text: nil).plainText == nil)
    }

    @Test func mailtoLinkFillsTheDraft() throws {
        let url = try #require(URL(string: "mailto:camille@example.net,lea@example.net?subject=D%C3%AEner&cc=jonas@example.com&body=Salut"))
        let draft = try #require(Draft(mailto: url))
        #expect(draft.to == ["camille@example.net", "lea@example.net"])
        #expect(draft.cc == ["jonas@example.com"])
        #expect(draft.subject == "Dîner")
        #expect(draft.body == "Salut")
        #expect(Draft(mailto: try #require(URL(string: "https://example.net"))) == nil)
    }

    @Test func recipientsSplitAndValidate() {
        #expect(Recipients.split("a@b.ch, c@d.org;e@f.net\ng@h.io ") == ["a@b.ch", "c@d.org", "e@f.net", "g@h.io"])
        #expect(Recipients.isValid("camille@example.net"))
        #expect(!Recipients.isValid("camille@example"))
        #expect(!Recipients.isValid("@example.net"))
        #expect(!Recipients.isValid("a b@example.net"))
        #expect(!Recipients.isValid("a@@example.net"))
    }

    @Test func identitiesListAccountsThenAliases() {
        let accounts = [
            MailAccount(
                id: "a", name: "Personnel", email: "alex@example.org", color: "#7da9ff", senderName: "Alex Martin",
                aliases: [SenderAlias(id: "x", name: "Alex", email: "hello@example.org")]),
            MailAccount(id: "b", name: "Travail", email: "alex@corp.example", color: "#2fd17c"),
        ]
        let identities = SenderIdentity.all(accounts)
        #expect(identities.map(\.email) == ["alex@example.org", "hello@example.org", "alex@corp.example"])
        #expect(identities.map(\.name) == ["Alex Martin", "Alex", "Travail"])
        #expect(identities[1].aliasId == "x")
        #expect(Set(identities.map(\.id)).count == 3)
    }

    @Test func sendCarriesTheFieldsTheServerReads() async throws {
        let (client, transport) = try await signedIn()
        let from = SenderIdentity(accountId: "acc", aliasId: "al", name: "Alex", email: "hello@example.org")
        let file = OutgoingMessage.File(filename: "a.txt", contentType: "text/plain", data: Data("hi".utf8))
        let outcome = try await client.send(
            OutgoingMessage(
                from: from, to: ["camille@example.net"], cc: ["lea@example.net"], subject: "Re: Dîner", body: "Oui",
                quotedBody: "> Salut", inReplyTo: "<m1@example.net>", references: "<m1@example.net>",
                priority: .high, files: [file]))
        #expect(outcome == .sent(rejected: []))
        let body = try #require(transport.lastBody)
        #expect(body["accountId"] as? String == "acc")
        #expect(body["aliasId"] as? String == "al")
        #expect(body["to"] as? [String] == ["camille@example.net"])
        #expect(body["cc"] as? [String] == ["lea@example.net"])
        #expect(body["bcc"] == nil)
        #expect(body["bodyIsHtml"] as? Bool == false)
        #expect(body["quotedBody"] as? String == "> Salut")
        #expect(body["inReplyTo"] as? String == "<m1@example.net>")
        #expect(body["priority"] as? String == "high")
        let attachments = try #require(body["attachments"] as? [[String: Any]])
        #expect(attachments.first?["content"] as? String == "aGk=")
        #expect(attachments.first?["encoding"] as? String == "base64")
    }

    @Test func aHeldSendCanBeCancelled() async throws {
        let (client, transport) = try await signedIn()
        let from = SenderIdentity(accountId: "acc", name: "Alex", email: "alex@example.org")
        let outcome = try await client.send(
            OutgoingMessage(from: from, to: ["camille@example.net"], subject: "A", body: "B", undoSeconds: 6))
        #expect(transport.lastBody?["undoSeconds"] as? Int == 6)
        guard case .held(let pendingId, let sendAt) = outcome else {
            Issue.record("not held")
            return
        }
        #expect(pendingId == "held-1")
        #expect(sendAt != nil)
        #expect(try await client.cancelSend(pendingId: pendingId))
    }

    @Test func snoozeSendsTheTimeAndUnsnoozeBringsItBack() async throws {
        let (client, transport) = try await signedIn()
        let until = Date(timeIntervalSinceNow: 3600)
        try await client.snooze(messageId: "m-1", until: until)
        #expect(transport.requests.last?.path == "/api/mail/messages/m-1/snooze")
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let untilText = try #require(transport.lastBody?["until"] as? String)
        let sent = try #require(iso.date(from: untilText))
        #expect(abs(sent.timeIntervalSince(until)) < 1)
        try await client.unsnooze(messageId: "m-1")
        #expect(transport.requests.last?.path == "/api/mail/messages/m-1/unsnooze")
    }

    @Test func aMessageWithoutMessageIdCannotBeSnoozed() async throws {
        let (client, _) = try await signedIn()
        await #expect(
            throws: PlimailError.rejected("badRequest", message: "Message has no Message-ID header — cannot snooze")
        ) {
            try await client.snooze(messageId: "m-nomid", until: Date(timeIntervalSinceNow: 3600))
        }
    }

    @Test func folderCallsCarryTheirFieldsAndAnswerThePath() async throws {
        let (client, transport) = try await signedIn()
        let created = try await client.createFolder(accountId: "acc", name: "2027", parentPath: "Projets")
        #expect(created == "Projets/2027")
        #expect(transport.lastBody?["parentPath"] as? String == "Projets")
        let renamed = try await client.renameFolder(accountId: "acc", path: "Projets/2027", newName: "2028")
        #expect(renamed == "Projets/2028")
        #expect(transport.lastBody?["oldPath"] as? String == "Projets/2027")
        let moved = try await client.moveFolder(accountId: "acc", path: "Projets/2028", parentPath: nil)
        #expect(moved == "2028")
        #expect(transport.requests.last?.path == "/api/mail/folders/move")
        try await client.deleteFolder(accountId: "acc", path: "2028")
        #expect(transport.requests.last?.path == "/api/mail/folders/delete")
        #expect(transport.lastBody?["path"] as? String == "2028")
    }

    @Test func aRefusedMoveCarriesTheServerCode() async throws {
        let (client, _) = try await signedIn()
        await #expect(throws: PlimailError.rejected("protected", message: "Special folders cannot be moved.")) {
            _ = try await client.moveFolder(accountId: "acc", path: "Sent", parentPath: "Projets")
        }
    }

    @Test func aScheduledSendCarriesTheTimeAndTheKey() async throws {
        let (client, transport) = try await signedIn()
        let from = SenderIdentity(accountId: "acc", name: "Alex", email: "alex@example.org")
        let message = OutgoingMessage(
            from: from, to: ["camille@example.net"], subject: "Plus tard", body: "Bonjour",
            draft: DraftPointer(uid: 7, folder: "Drafts", accountId: "acc"))
        let at = Date(timeIntervalSinceNow: 3600)
        try await client.schedule(message, at: at, timeZone: "Europe/Zurich", clientKey: "5f0f4b2a-1b7e-4c3d-8a55-0c9d6a1e7b10")
        let body = try #require(transport.lastBody)
        #expect(transport.requests.last?.path == "/api/mail/scheduled")
        #expect(body["clientKey"] as? String == "5f0f4b2a-1b7e-4c3d-8a55-0c9d6a1e7b10")
        #expect(body["timeZone"] as? String == "Europe/Zurich")
        #expect(body["to"] as? [String] == ["camille@example.net"])
        #expect(body["undoSeconds"] == nil)
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let sendAt = try #require(body["sendAt"] as? String)
        let sent = try #require(iso.date(from: sendAt))
        #expect(abs(sent.timeIntervalSince(at)) < 1)
        let draft = try #require(body["draft"] as? [String: Any])
        #expect(draft["uid"] as? Int == 7)
    }

    @Test func aScheduledSendTooSoonIsRefusedWithItsCode() async throws {
        let (client, _) = try await signedIn()
        let from = SenderIdentity(accountId: "acc", name: "Alex", email: "alex@example.org")
        await #expect(
            throws: PlimailError.rejected("too_soon", message: "The scheduled time must be at least a minute from now.")
        ) {
            try await client.schedule(
                OutgoingMessage(from: from, to: ["camille@example.net"], subject: "A", body: "B"), at: .now,
                timeZone: "Europe/Zurich", clientKey: "5f0f4b2a-1b7e-4c3d-8a55-0c9d6a1e7b10")
        }
    }

    @Test func sendWithoutRecipientIsRefusedWithTheServerMessage() async throws {
        let (client, _) = try await signedIn()
        let from = SenderIdentity(accountId: "acc", name: "Alex", email: "alex@example.org")
        await #expect(throws: PlimailError.rejected("badRequest", message: "At least one recipient is required")) {
            try await client.send(OutgoingMessage(from: from, to: [], subject: "", body: ""))
        }
    }
}

@Suite struct Agenda {
    @Test func calendarsLeaveOutIgnoredOnes() async throws {
        let (client, _) = try await signedIn()
        let calendars = try await client.calendars()
        #expect(calendars.map(\.name) == ["Travail", "Réunions", "Sport"])
        #expect(calendars[0].color == "#7da9ff")
    }

    @Test func eventsParseTimedAndAllDayDates() async throws {
        let (client, transport) = try await signedIn()
        let start = Date(timeIntervalSince1970: 1_764_720_000)  // 2025-12-03, any range: the fixture ignores it
        let events = try await client.events(
            from: start, to: start.addingTimeInterval(7 * 86400), timeZone: TimeZone(identifier: "Europe/Zurich")!)
        #expect(events.count == 6)
        #expect(events.first?.allDay == true)
        #expect(events.first?.summary == "Anniversaire de Léa")
        let day = try #require(utc.date(from: DateComponents(year: 2026, month: 12, day: 3)))
        let today = events.filter { $0.occurs(on: day, in: utc) }
        #expect(today.map(\.summary) == ["Point hebdo", "Réunion de jeudi (déplacée)", "Sport"])
        #expect(today.map(\.awaitsAnswer) == [false, true, false])
        #expect(today[0].timeLabel(in: utc, format: .twentyFourHour) == "08:00 – 08:30 · Visio")
        let twelve = today[0].timeLabel(in: utc, format: .twelveHour, locale: Locale(identifier: "fr_CH"))
        #expect(twelve.hasPrefix("8:00") && twelve.hasSuffix(" · Visio") && !twelve.contains("08:00"))
        let items = URLComponents(string: try #require(transport.requests.last?.path))?.queryItems ?? []
        #expect(items.contains(URLQueryItem(name: "tz", value: "Europe/Zurich")))
        #expect(items.contains { $0.name == "from" && $0.value?.hasPrefix("2025-12-03T") == true })
    }

    @Test func allDayEventCoversItsDaysOnly() throws {
        let start = try #require(CalendarEvent.parseDate("2026-12-06", allDay: true, calendar: utc))
        let end = try #require(CalendarEvent.parseDate("2026-12-07", allDay: true, calendar: utc))
        let event = CalendarEvent(id: "e", eventId: "e", calendarId: "c", summary: "A", allDay: true, start: start, end: end)
        #expect(event.occurs(on: start, in: utc))
        #expect(!event.occurs(on: end, in: utc))
        #expect(event.timeLabel(in: utc) == "Toute la journée")
    }

    @Test func newAllDayEventEndsTheNextDay() throws {
        let day = try #require(utc.date(from: DateComponents(year: 2026, month: 12, day: 31, hour: 15)))
        let event = NewEvent(calendarId: "c", summary: "Fête", allDay: true, start: day, end: day)
        let dates = event.apiDates(in: utc)
        #expect(dates.start == "2026-12-31")
        #expect(dates.end == "2027-01-01")
        let timed = NewEvent(calendarId: "c", summary: "A", allDay: false, start: day, end: day.addingTimeInterval(3600))
        #expect(timed.apiDates(in: utc).start == "2026-12-31T15:00:00.000Z")
    }

    @Test func weekStartsOnMonday() throws {
        let thursday = try #require(utc.date(from: DateComponents(year: 2026, month: 12, day: 3, hour: 12)))
        let days = Week.days(around: thursday, calendar: utc)
        #expect(days.count == 7)
        #expect(days.map { utc.component(.day, from: $0) } == [30, 1, 2, 3, 4, 5, 6])
    }

    @Test func answerAndCreateAndSync() async throws {
        let (client, transport) = try await signedIn()
        try await client.answer(eventId: "ce000002", .accepted)
        #expect(transport.lastBody?["status"] as? String == "ACCEPTED")
        let start = Date(timeIntervalSince1970: 1_796_000_000)
        try await client.create(NewEvent(calendarId: "cal", summary: "Sport", allDay: false, start: start, end: start))
        #expect(transport.lastBody?["calendarId"] as? String == "cal")
        #expect(transport.lastBody?["allDay"] as? Bool == false)
        try await client.syncCalendars()
        #expect(transport.requests.last?.path?.hasSuffix("/sync") == true)
    }
}

@Suite struct People {
    @Test func contactsAndTheirFilters() async throws {
        let (client, transport) = try await signedIn()
        let all = try await client.contacts()
        #expect(all.total == 7)
        #expect(all.contacts.first { $0.id.hasSuffix("2") }?.name == "Claire Dubois")
        let collected = try await client.contacts(collected: true)
        #expect(collected.contacts.map(\.name) == ["Jonas Weber", "Équipe support"])
        let items = URLComponents(string: try #require(transport.requests.last?.path))?.queryItems ?? []
        #expect(items.contains(URLQueryItem(name: "is_auto", value: "true")))
        #expect(try await client.contacts(query: "léa").contacts.map(\.email) == ["lea.rossi@example.net"])
    }

    @Test func groupedByLetterWithoutAccents() {
        let contacts = ["Émile", "camille", "Claire", "Zoé", "42", "Éva"].enumerated().map {
            Contact(id: "\($0.offset)", name: $0.element, email: nil)
        }
        let groups = Contact.grouped(contacts)
        #expect(groups.map(\.letter) == ["C", "E", "Z", "#"])
        #expect(groups[0].contacts.map(\.name) == ["camille", "Claire"])
        #expect(groups[1].contacts.map(\.name) == ["Émile", "Éva"])
    }

    @Test func createdContactComesBack() async throws {
        let (client, transport) = try await signedIn()
        let contact = try await client.create(NewContact(name: " Zoé ", email: "zoe@example.net"))
        #expect(contact.name == "Zoé")
        #expect(contact.email == "zoe@example.net")
        #expect(transport.lastBody?["displayName"] as? String == "Zoé")
        #expect(transport.lastBody?["phones"] == nil)
    }

    @Test func editedContactSendsOnlyWhatChanged() async throws {
        let (client, transport) = try await signedIn()
        let original = try #require(try await client.contacts().contacts.first { $0.name == "Camille Durand" })
        #expect(original.kinds["email:camille@example.net"] == "home")
        #expect(original.kinds["phone:+41 79 123 45 67"] == "cell")
        let contact = try await client.update(
            original,
            to: NewContact(
                name: original.name, email: original.email ?? "", phone: original.phones[0], organization: " Atelier "))
        #expect(contact.organization == "Atelier")
        #expect(transport.requests.last?.method == .patch)
        let body = try #require(transport.lastBody)
        #expect(body["organization"] as? String == "Atelier")
        #expect(body["emails"] == nil, "an untouched list is not sent: the server keeps it with its kinds")
        #expect(body["phones"] == nil)
        #expect(body["displayName"] == nil)
    }

    @Test func editedListKeepsTheKindsAndTheOtherValues() async throws {
        let (client, transport) = try await signedIn()
        let original = Contact(
            id: "c0000000-0000-4000-8000-000000000001", name: "Camille Durand", email: "camille@example.net",
            otherEmails: ["c.durand@example.org"], phones: ["+41 79 123 45 67", "+41 21 555 00 00"],
            kinds: ["email:c.durand@example.org": "work", "phone:+41 21 555 00 00": "work"])
        _ = try await client.update(
            original,
            to: NewContact(name: "Camille Durand", email: "camille@example.net", phone: "+41 79 000 00 00"))
        let body = try #require(transport.lastBody)
        #expect(body["emails"] == nil)
        let phones = try #require(body["phones"] as? [[String: Any]])
        #expect(phones.map { $0["value"] as? String } == ["+41 79 000 00 00", "+41 21 555 00 00"])
        #expect(phones.map { $0["type"] as? String } == [nil, "work"])

        _ = try await client.update(
            original, to: NewContact(name: "Camille Durand", email: "camille@example.com", phone: "+41 79 123 45 67"))
        let emails = try #require(transport.lastBody?["emails"] as? [[String: Any]])
        #expect(emails.map { $0["value"] as? String } == ["camille@example.com", "c.durand@example.org"])
        #expect(emails.map { $0["type"] as? String } == [nil, "work"])
        #expect(transport.lastBody?["phones"] == nil)
    }

    @Test func deletedContactIsDeletedOnTheServer() async throws {
        let (client, transport) = try await signedIn()
        try await client.deleteContact(id: "c0000000-0000-4000-8000-000000000001")
        #expect(transport.requests.last?.method == .delete)
        #expect(transport.requests.last?.path == "/api/contacts/c0000000-0000-4000-8000-000000000001")
    }

    @Test func sessionsNameTheirDevice() async throws {
        let (client, _) = try await signedIn()
        let sessions = try await client.sessions()
        #expect(sessions.map(\.isCurrent) == [true, false, false])
        #expect(sessions.map(\.label) == ["Plimail · iPhone", "Firefox · Linux", "Safari · macOS"])
        #expect(sessions[0].lastSeen != nil)
    }
}
