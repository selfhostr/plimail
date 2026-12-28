import Foundation
import Testing

@testable import PlimailKit

@Suite struct ChatPostEditTests {
    private func detail(
        text: String, title: String? = nil, heading: String? = "Titre", bodyStart: Int? = 0, files: Bool = false,
        author: String? = "u1", webhook: Bool = false
    ) -> ChatPostDetail {
        let post = ChatMessage(
            id: "p", seq: "1", conversationId: "c", authorId: author, authorName: "A", webhook: webhook, text: text,
            createdAt: Date(timeIntervalSince1970: 0),
            attachments: files
                ? [ChatAttachment(id: "f", filename: "a.png", contentType: "image/png", size: 1, inline: true, url: "/f")] : [],
            title: title)
        return ChatPostDetail(post: post, replies: [], heading: heading, bodyStart: bodyStart)
    }

    private func viewer(_ id: String? = "u2", admin: Bool = false, external: Bool = false) -> ChatEditViewer {
        ChatEditViewer(userId: id, orgAdmin: admin, external: external)
    }

    // The cases of the contract's `mayEditChatMessage`.
    @Test func theAuthorEditsTheirOwnMessageAnywhere() {
        let m = detail(text: "x").post
        for posts in [false, true] {
            #expect(ChatPostEdit.mayEdit(m, viewer: viewer("u1"), inPostsChannel: posts))
            // An external person too, and the author's id is compared without regard to case.
            #expect(ChatPostEdit.mayEdit(m, viewer: viewer("U1", external: true), inPostsChannel: posts))
        }
        #expect(!ChatPostEdit.mayEdit(m, viewer: viewer(nil), inPostsChannel: false))
    }

    @Test func outsideAPostsChannelOnlyTheAuthorEdits() {
        let m = detail(text: "x").post
        #expect(!ChatPostEdit.mayEdit(m, viewer: viewer("u2"), inPostsChannel: false))
        #expect(!ChatPostEdit.mayEdit(m, viewer: viewer("u2", admin: true), inPostsChannel: false))
    }

    @Test func inAPostsChannelEveryMemberEditsAnyPost() {
        var m = detail(text: "x").post
        #expect(ChatPostEdit.mayEdit(m, viewer: viewer("u2"), inPostsChannel: true))
        m.webhook = true
        m.authorId = nil
        #expect(ChatPostEdit.mayEdit(m, viewer: viewer("u2"), inPostsChannel: true))
        // A webhook's message is never its "author's", whatever id it carries.
        m.authorId = "u2"
        #expect(ChatPostEdit.mayEdit(m, viewer: viewer("u2"), inPostsChannel: true))
        m.webhook = false
        m.authorId = nil
        m.botId = "b"
        #expect(ChatPostEdit.mayEdit(m, viewer: viewer("u2"), inPostsChannel: true))
    }

    @Test func anExternalPersonEditsOnlyTheirOwnPost() {
        let m = detail(text: "x").post
        #expect(!ChatPostEdit.mayEdit(m, viewer: viewer("u2", external: true), inPostsChannel: true))
        #expect(!ChatPostEdit.mayEdit(m, viewer: viewer("u2", admin: true, external: true), inPostsChannel: true))
    }

    @Test func aReplyIsEditedByItsAuthorAndTheAdministrators() {
        var reply = detail(text: "x").post
        reply.parentId = "p"
        #expect(ChatPostEdit.mayEdit(reply, viewer: viewer("u1"), inPostsChannel: true))
        #expect(!ChatPostEdit.mayEdit(reply, viewer: viewer("u2"), inPostsChannel: true))
        #expect(ChatPostEdit.mayEdit(reply, viewer: viewer("u2", admin: true), inPostsChannel: true))
        #expect(!ChatPostEdit.mayEdit(reply, viewer: viewer("u2", admin: true, external: true), inPostsChannel: true))
    }

    @Test func aDeletedMessageIsEditedByNobody() {
        var m = detail(text: "x").post
        m.deletedAt = Date()
        #expect(!ChatPostEdit.mayEdit(m, viewer: viewer("u1"), inPostsChannel: true))
    }

    @Test func aRowOfTheListFollowsTheSameRule() {
        var row = ChatPostSummary(id: "p", authorId: "u1", authorName: "A", createdAt: Date(), lastActivityAt: Date())
        #expect(ChatPostEdit.mayEdit(row, viewer: viewer("u1"), inPostsChannel: true))
        #expect(ChatPostEdit.mayEdit(row, viewer: viewer("boss"), inPostsChannel: true))
        #expect(!ChatPostEdit.mayEdit(row, viewer: viewer("boss", external: true), inPostsChannel: true))
        row.webhookId = "w"
        #expect(ChatPostEdit.mayEdit(row, viewer: viewer("boss"), inPostsChannel: true))
        row.deleted = true
        #expect(!ChatPostEdit.mayEdit(row, viewer: viewer("u1"), inPostsChannel: true))
    }

    @Test func theViewerComesFromChatMe() throws {
        let json = #"{"org":{"id":"o","name":"O"},"role":"admin","userId":"u9","createChannels":false}"#
        let me = try ChatCoding.decoder().decode(ChatMe.self, from: Data(json.utf8))
        #expect(me.editViewer == ChatEditViewer(userId: "u9", orgAdmin: true, external: true))
        let plain = try ChatCoding.decoder().decode(ChatMe.self, from: Data(#"{"role":"member","userId":"u8"}"#.utf8))
        #expect(plain.editViewer == ChatEditViewer(userId: "u8", orgAdmin: false, external: false))
    }

    @Test func editedByAndTheOpenedStampAreRead() throws {
        let json = """
            {"id":"m","seq":"1","conversationId":"c","authorId":"u1","authorName":"A","text":"x","createdAt":"2026-12-23T10:00:00.000Z",
             "editedAt":"2026-12-23T11:00:00.123Z","editedBy":{"id":"u2","name":"Bea"}}
            """
        let m = try ChatCoding.decoder().decode(ChatMessage.self, from: Data(json.utf8))
        #expect(m.isEdited && m.editedLabel == "(modifié par Bea)")
        #expect(ChatPostEdit.opened(m) == .at("2026-12-23T11:00:00.123Z"))
        var author = m
        author.editedBy = nil
        #expect(author.editedLabel == "(modifié)")
        #expect(ChatPostEdit.opened(detail(text: "x").post) == .never)
        #expect(ChatPostEdit.draft(for: ChatPostDetail(post: m, replies: [], heading: "T", bodyStart: 0)).opened == .at("2026-12-23T11:00:00.123Z"))
        // A malformed editedBy is no error.
        let bad = json.replacingOccurrences(of: #"{"id":"u2","name":"Bea"}"#, with: "7")
        #expect(try ChatCoding.decoder().decode(ChatMessage.self, from: Data(bad.utf8)).editedBy == nil)
    }

    @Test func aConflictIsRecognised() {
        #expect(ChatPostEdit.isConflict(ChatAPIError(status: 409, code: "chat_edit_conflict")))
        #expect(!ChatPostEdit.isConflict(ChatAPIError(status: 409, code: "chat_message_deleted")))
    }

    @Test func theTitleIsOfferedOnlyWhenTheServerNamesThePost() {
        #expect(ChatPostEdit.canEditTitle(detail(text: "x", heading: "Titre")))
        #expect(!ChatPostEdit.canEditTitle(detail(text: "x", heading: nil)))
        let older = ChatPostEdit.draft(for: detail(text: "Corps", title: "Écrit", heading: nil))
        #expect(!older.canEditTitle && older.title == "" && older.text == "Corps")
        // Without a title field, only the text goes, and an empty title is no problem.
        var d = older
        d.text = "Autre"
        #expect(ChatPostEdit.outcome(d) == .send(text: "Autre", title: nil))
    }

    @Test func aWrittenTitleStartsAsTheTitleAndTheTextAsTheText() {
        let d = ChatPostEdit.draft(for: detail(text: "Le corps\nsuite", title: "Titre", heading: "Titre", bodyStart: 0))
        #expect(d.title == "Titre" && d.text == "Le corps\nsuite" && d.lead == "")
        #expect(ChatPostEdit.outcome(d) == .unchanged)
    }

    @Test func aTitleChangeSendsTheTitleAndKeepsTheText() {
        var d = ChatPostEdit.draft(for: detail(text: "Corps", title: "Titre", heading: "Titre"))
        d.title = "  Nouveau titre "
        #expect(ChatPostEdit.outcome(d) == .send(text: "Corps", title: "Nouveau titre"))
        d.text = "Corps modifié"
        #expect(ChatPostEdit.outcome(d) == .send(text: "Corps modifié", title: "Nouveau titre"))
    }

    @Test func aTextChangeAloneSendsNoTitle() {
        var d = ChatPostEdit.draft(for: detail(text: "Corps", title: "Titre", heading: "Titre"))
        d.text = "Corps\n\n"
        #expect(ChatPostEdit.outcome(d) == .unchanged)
        d.text = "Autre corps  \n"
        #expect(ChatPostEdit.outcome(d) == .send(text: "Autre corps", title: nil))
    }

    // A post whose name is the first line of its text (a webhook's, an old client's, a body without a title).
    @Test func aHeadingTakenFromTheTextStaysInTheTextWhileUnchanged() {
        let text = "Déploiement terminé\n\nTout va bien"
        let d = ChatPostEdit.draft(for: detail(text: text, heading: "Déploiement terminé", bodyStart: 19))
        #expect(d.title == "Déploiement terminé" && d.lead == "Déploiement terminé\n\n" && d.text == "Tout va bien")
        var edited = d
        edited.text = "Tout va très bien"
        #expect(ChatPostEdit.outcome(edited) == .send(text: "Déploiement terminé\n\nTout va très bien", title: nil))
        #expect(ChatPostEdit.outcome(d) == .unchanged)
    }

    @Test func renamingThatPostTakesTheFirstLineOutOfTheText() {
        var d = ChatPostEdit.draft(for: detail(text: "Ancien nom\n\nLe corps", heading: "Ancien nom", bodyStart: 10))
        d.title = "Nouveau nom"
        #expect(ChatPostEdit.outcome(d) == .send(text: "Le corps", title: "Nouveau nom"))
    }

    @Test func anEmojiThatOpensTheTitleStaysInIt() {
        let d = ChatPostEdit.draft(for: detail(text: "🎉 Version 2\nnotes", heading: "🎉 Version 2", bodyStart: 13))
        #expect(d.title == "🎉 Version 2" && d.lead == "🎉 Version 2\n" && d.text == "notes")
        #expect(ChatPostEdit.outcome(d) == .unchanged)
    }

    @Test func theFieldsAreCheckedLikeTheWebsSave() {
        var d = ChatPostEdit.draft(for: detail(text: "Corps", title: "Titre", heading: "Titre"))
        d.title = "   "
        #expect(ChatPostEdit.outcome(d) == .problem("Donnez un titre au post."))
        d.title = "Titre"
        d.text = " \n "
        #expect(ChatPostEdit.outcome(d) == .problem("Écrivez le texte du post."))
        // Files keep an empty text allowed.
        var files = ChatPostEdit.draft(for: detail(text: "Corps", title: "Titre", heading: "Titre", files: true))
        files.text = ""
        #expect(ChatPostEdit.outcome(files) == .send(text: "", title: nil))
        d.text = String(repeating: "a", count: 4001)
        #expect(ChatPostEdit.outcome(d) == .problem("Le message dépasse 4000 caractères."))
        d.text = String(repeating: "a", count: 4000)
        #expect(ChatPostEdit.outcome(d) != .problem("Le message dépasse 4000 caractères."))
    }

    @Test func aTitleIsCutAtTwoHundred() {
        var d = ChatPostEdit.draft(for: detail(text: "Corps", title: "Titre", heading: "Titre"))
        d.title = String(repeating: "t", count: 260)
        guard case .send(_, let title?) = ChatPostEdit.outcome(d) else {
            Issue.record("a send with a title expected")
            return
        }
        #expect(title.count == 200)
    }

    @Test func theBodyHelpersAgreeWithTheEarlierRule() {
        #expect(ChatPostBody.text("Titre\n\nSuite", bodyStart: 5) == "Suite")
        #expect(ChatPostBody.split("Titre\n\nSuite", bodyStart: 5) == ("Titre\n\n", "Suite"))
        #expect(ChatPostBody.split("Titre", bodyStart: 5) == ("Titre", ""))
        #expect(ChatPostBody.split("Texte", bodyStart: 0) == ("", "Texte"))
        #expect(ChatPostBody.dropBlankLead("  \n\nx") == "x")
        #expect(ChatPostBody.dropBlankLead("  x") == "  x")
    }
}
