import Foundation
import Testing

@testable import PlimailKit

@Suite struct ChatPostsTests {
    private static let rowJSON = """
        {"id":"p1","title":null,"authorId":"u2","authorName":"Camille","createdAt":"2026-12-17T09:30:00.000Z",
         "lastActivityAt":"2026-12-18T10:15:30.123Z","replyCount":2,"excerpt":"Sauvegarde nocturne","deleted":false,
         "webhookId":null,"heading":"Sauvegarde","preview":"terminée à 3 h","status":"warn"}
        """

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try ChatCoding.decoder().decode(type, from: Data(json.utf8))
    }

    private func post(_ id: String, _ seconds: TimeInterval, name: String = "x") -> ChatPostSummary {
        ChatPostSummary(
            id: id, authorName: "A", createdAt: Date(timeIntervalSince1970: 0),
            lastActivityAt: Date(timeIntervalSince1970: seconds), heading: name)
    }

    @Test func aRowDecodesAndKeepsItsCursorAsWritten() throws {
        let row = try decode(ChatPostSummary.self, Self.rowJSON)
        #expect(row.heading == "Sauvegarde" && row.status == .warn && row.replyCount == 2)
        #expect(row.cursor == "2026-12-18T10:15:30.123Z")
        #expect(row.previewLine == "Camille : terminée à 3 h")
    }

    @Test func anOlderServerFallsBackToTitleThenExcerpt() throws {
        let old = """
            {"id":"p","title":"Titre écrit","authorId":"u","authorName":"A","createdAt":"2026-12-17T09:30:00.000Z",
             "lastActivityAt":"2026-12-17T09:30:00.000Z","replyCount":0,"excerpt":"Début","deleted":false,"webhookId":null}
            """
        var row = try decode(ChatPostSummary.self, old)
        #expect(row.name == "Titre écrit" && row.status == nil && row.previewLine == "A")
        row.title = nil
        #expect(row.name == "Début")
        row.excerpt = ""
        #expect(row.name == "Sans titre")
    }

    @Test func anUnknownStateIsNoState() throws {
        let row = try decode(ChatPostSummary.self, Self.rowJSON.replacingOccurrences(of: "\"warn\"", with: "\"boom\""))
        #expect(row.status == nil)
    }

    @Test func aDeletedRowHasNoPreview() {
        var row = post("p", 1)
        row.deleted = true
        #expect(row.previewLine == "")
        #expect(row.spoken(time: "10:00").hasPrefix("Message supprimé"))
    }

    @Test func theRowIsReadAloudWithItsStateAndReplies() throws {
        let row = try decode(ChatPostSummary.self, Self.rowJSON)
        #expect(row.spoken(time: "10:15") == "Sauvegarde, Camille, Attention, 2 réponses, 10:15")
    }

    // The mark: the web's postMark.test.ts, case by case.
    @Test func noMarkWithoutAStateOrAnEmoji() {
        let a = ChatPostMark.split(name: "Sauvegarde", status: nil)
        #expect(a.mark == nil && a.title == "Sauvegarde")
        let b = ChatPostMark.split(name: "Sauvegarde 🔴", status: nil)
        #expect(b.mark == nil && b.title == "Sauvegarde 🔴")
        #expect(ChatPostMark.split(name: "1 Premier", status: nil).mark == nil)
        #expect(ChatPostMark.split(name: "#général", status: nil).mark == nil)
    }

    @Test func aWebhooksStateWinsAndTheEmojiIsNotRepeated() {
        #expect(ChatPostMark.split(name: "Mise en ligne", status: .ok).mark == .dot(status: .ok, fromEmoji: false))
        let r = ChatPostMark.split(name: "🔴 Échec", status: .warn)
        #expect(r.mark == .dot(status: .warn, fromEmoji: false) && r.title == "Échec")
    }

    @Test func aColouredCircleBecomesADotAndLeavesTheTitle() {
        let r = ChatPostMark.split(name: "🔴 Disque plein", status: nil)
        #expect(r.mark == .dot(status: .bad, fromEmoji: true) && r.title == "Disque plein")
        #expect(ChatPostMark.split(name: "🟢Tout va bien", status: nil).mark == .dot(status: .ok, fromEmoji: true))
        #expect(ChatPostMark.split(name: "🟠 Lent", status: nil).mark == .dot(status: .warn, fromEmoji: true))
    }

    @Test func anyOtherEmojiShowsItselfComposedOnesAsOne() {
        #expect(ChatPostMark.split(name: "🎉 Version 2", status: nil).mark == .emoji("🎉"))
        #expect(ChatPostMark.split(name: "👨‍👩‍👧 Famille", status: nil).mark == .emoji("👨‍👩‍👧"))
        let flag = ChatPostMark.split(name: "🇨🇭 Suisse", status: nil)
        #expect(flag.mark == .emoji("🇨🇭") && flag.title == "Suisse")
        #expect(ChatPostMark.split(name: "👍🏽 Ok", status: nil).title == "Ok")
    }

    @Test func aTitleMadeOfAnEmojiOnlyStays() {
        let a = ChatPostMark.split(name: "🎉", status: nil)
        #expect(a.mark == nil && a.title == "🎉")
        let b = ChatPostMark.split(name: "🔴", status: .bad)
        #expect(b.mark == .dot(status: .bad, fromEmoji: false) && b.title == "🔴")
    }

    @Test func theBodyLeavesOutTheHeadingLine() {
        #expect(ChatPostBody.text("Titre\n\nSuite du texte", bodyStart: 5) == "Suite du texte")
        #expect(ChatPostBody.text("Titre  suite", bodyStart: 5) == "  suite")
        #expect(ChatPostBody.text("Titre\nSuite", bodyStart: 5) == "Suite")
        #expect(ChatPostBody.text("Tout le texte", bodyStart: 0) == "Tout le texte")
        #expect(ChatPostBody.text("Titre", bodyStart: 5) == "")
        // An emoji is two UTF-16 units: the server counts as JavaScript does.
        #expect(ChatPostBody.text("🎉 A\nB", bodyStart: 4) == "B")
    }

    @Test func theOpenPostHidesTheTitleItsCardRepeats() throws {
        let json = """
            {"post":{"id":"p","seq":"1","conversationId":"c","authorId":null,"authorName":"CI","webhook":true,
              "webhookId":"w","text":"Disque plein\\n\\nSur dev","card":{"title":"Disque plein","status":"bad","fields":[]},
              "createdAt":"2026-12-17T09:30:00.000Z"},
             "replies":[{"id":"r","seq":"2","conversationId":"c","authorId":"u","authorName":"A","parentId":"p","text":"vu",
              "createdAt":"2026-12-17T09:31:00.000Z"}],
             "heading":"Disque plein","bodyStart":12}
            """
        let detail = try decode(ChatPostDetail.self, json)
        #expect(detail.title == "Disque plein" && detail.status == .bad && detail.liveReplies == 1)
        #expect(detail.shownPost.card?.title == nil && detail.shownPost.text == "Sur dev")
        let bare = try decode(
            ChatPostDetail.self,
            """
            {"post":{"id":"p","seq":"1","conversationId":"c","authorId":"u","authorName":"A","text":"x","title":"Écrit",
              "createdAt":"2026-12-17T09:30:00.000Z"},"replies":[]}
            """)
        #expect(bare.title == "Écrit" && bare.shownPost.text == "x")
    }

    @Test func theListTurnsWithTheNewestLast() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        // The API's order: newest first.
        let list = [post("a", 86_400 * 3 + 100), post("b", 86_400 * 3 + 50), post("c", 86_400 + 10)]
        let turned = ChatPostList.chronological(list, calendar: cal)
        #expect(turned.map { $0.posts.map(\.id) } == [["c"], ["b", "a"]])
        #expect(turned.last?.posts.last?.id == list.first?.id)
        #expect(ChatPostList.chronological([]).isEmpty)
    }

    @Test func theChannelOpensOnItsNewestPostAndAnOpenPostGivesThePlaceBack() {
        let list = [post("a", 30), post("b", 20), post("c", 10)]
        #expect(ChatPostList.opening(saved: nil, in: list) == .newest("a"))
        #expect(ChatPostList.opening(saved: "b", in: list) == .back("b"))
        #expect(ChatPostList.opening(saved: "gone", in: list) == .newest("a"))
        #expect(ChatPostList.opening(saved: nil, in: []) == nil && ChatPostList.opening(saved: "b", in: []) == nil)
        #expect(ChatPostList.position(top: "b", newestVisible: false) == "b")
        #expect(ChatPostList.position(top: "b", newestVisible: true) == nil)
        // The post just published is the newest: the list shows it, wherever it was.
        #expect(ChatPostList.position(top: "b", newestVisible: false, published: true) == nil)
    }

    @Test func theListGoesDownToANewPostOnlyForWhoIsAtItsEnd() {
        let newest = post("a", 30)
        #expect(ChatPostList.follows(before: nil, newest: newest, atNewest: false, me: "me"))
        #expect(ChatPostList.follows(before: "b", newest: newest, atNewest: true, me: "me"))
        #expect(!ChatPostList.follows(before: "b", newest: newest, atNewest: false, me: "me"))
        #expect(!ChatPostList.follows(before: "b", newest: nil, atNewest: true, me: "me"))
        var mine = newest
        mine.authorId = "me"
        #expect(ChatPostList.follows(before: "b", newest: mine, atNewest: false, me: "me"))
    }

    @Test func anOpenPostDoesNotMarkTheOthersRead() {
        func message(_ id: String, _ seq: String, by author: String?, parent: String? = nil, deleted: Bool = false) -> ChatMessage {
            var message = ChatMessage(
                id: id, seq: seq, conversationId: "c", authorId: author, authorName: "A", webhook: author == nil, text: "x",
                createdAt: Date(timeIntervalSince1970: 0), deletedAt: deleted ? Date(timeIntervalSince1970: 1) : nil)
            message.parentId = parent
            return message
        }
        func may(_ messages: [ChatMessage], _ openPost: String? = "p") -> Bool {
            ChatPostList.mayMarkRead(messages, after: "10", openPost: openPost, me: "me")
        }
        let read = [message("old", "9", by: "u2"), message("p", "10", by: "u2")]
        #expect(may(read + [message("r", "11", by: "u2", parent: "p")]))
        #expect(!may(read + [message("q", "11", by: "u2")]))
        #expect(!may(read + [message("hook", "11", by: nil)]))
        #expect(!may(read + [message("r", "11", by: "u2", parent: "q")]))
        #expect(may(read + [message("mine", "11", by: "me"), message("gone", "12", by: "u2", deleted: true)]))
        #expect(!may([]))
        // The list, or an ordinary conversation, shows them all.
        #expect(may(read + [message("q", "11", by: "u2")], nil))
    }

    @Test func theEndOfTheListIsMeasuredWithARowOfSlack() {
        #expect(ChatPostList.isAtNewest(contentHeight: 2000, visibleBottom: 2000))
        #expect(ChatPostList.isAtNewest(contentHeight: 2000, visibleBottom: 1920))
        #expect(!ChatPostList.isAtNewest(contentHeight: 2000, visibleBottom: 1500))
        // A list shorter than the screen, and the room under the composer.
        #expect(ChatPostList.isAtNewest(contentHeight: 100, visibleBottom: 700))
    }

    @Test func onlyTheUsersFreshPostBringsTheListDown() {
        var mine = post("a", 30)
        mine.authorId = "me"
        #expect(ChatPostList.isJustPublished(mine, by: "me"))
        #expect(!ChatPostList.isJustPublished(mine, by: "other") && !ChatPostList.isJustPublished(mine, by: nil))
        mine.replyCount = 1
        #expect(!ChatPostList.isJustPublished(mine, by: "me"), "a reply moved it: the list stays")
        #expect(!ChatPostList.isJustPublished(nil, by: "me"))
    }

    @Test func daysGroupInOrder() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        let list = [post("a", 86_400 * 3 + 100), post("b", 86_400 * 3 + 50), post("c", 86_400 + 10)]
        let days = ChatPostList.days(list, calendar: cal)
        #expect(days.count == 2 && days[0].posts.map(\.id) == ["a", "b"] && days[1].posts.map(\.id) == ["c"])
    }

    @Test func pagesAddWithoutDoublesNewestFirst() {
        let list = [post("a", 30), post("b", 20)]
        let next = ChatPostList.appended(list, page: [post("b", 20), post("c", 10)])
        #expect(next.map(\.id) == ["a", "b", "c"])
    }

    @Test func theFirstPageReadAgainDropsWhatLeftAndKeepsOlderPages() {
        let list = [post("a", 50), post("b", 40), post("gone", 35), post("c", 20)]
        // « b » moved up; « gone » is inside the page's range (down to 30) and is not there any more; « c » is older.
        let page = ChatPostsPage(posts: [post("b", 60), post("a", 50), post("x", 30)], hasMore: true)
        #expect(ChatPostList.refreshed(list, firstPage: page).map(\.id) == ["b", "a", "x", "c"])
        #expect(ChatPostList.refreshed(list, firstPage: ChatPostsPage(posts: [post("a", 50)], hasMore: false)).map(\.id) == ["a"])
    }

    @Test func aMessageNamesTheOpenPostItTouches() {
        func message(id: String, parent: String?) -> ChatMessage {
            ChatMessage(id: id, seq: "1", conversationId: "c", authorId: "u", authorName: "A", text: "x", createdAt: Date(), parentId: parent)
        }
        #expect(ChatPostList.affected(by: message(id: "m", parent: nil)) == (postId: "m", isReply: false))
        #expect(ChatPostList.affected(by: message(id: "m", parent: "p")) == (postId: "p", isReply: true))
    }

    @Test func publishingAsksForATitleThenATextAndTrimsTheTitle() {
        #expect(ChatPostDraft.problem(title: "  ", text: "x", hasFiles: false) == "Donnez un titre au post.")
        #expect(ChatPostDraft.problem(title: "T", text: " \n", hasFiles: false) == "Écrivez le texte du post.")
        #expect(ChatPostDraft.problem(title: "T", text: "", hasFiles: true) == nil)
        #expect(ChatPostDraft.problem(title: "T", text: "x", hasFiles: false) == nil)
        #expect(ChatPostDraft.sent(title: "  Titre \n") == "Titre")
        #expect(ChatPostDraft.sent(title: String(repeating: "a", count: 300)).count == 200)
    }

    @Test func theTitleFieldShowsOnceTheUserIsInOrHasWritten() {
        #expect(!ChatPostDraft.showsTitle(inside: false, title: "", text: "", hasFiles: false))
        #expect(ChatPostDraft.showsTitle(inside: true, title: "", text: "", hasFiles: false))
        #expect(ChatPostDraft.showsTitle(inside: false, title: "", text: "x", hasFiles: false))
        #expect(ChatPostDraft.showsTitle(inside: false, title: "", text: "", hasFiles: true))
    }

    @Test func theRowsOfTheListFollowTheDeleteRights() {
        let c = ChatConversation(id: "c", kind: .team, name: "ops", createdBy: "boss", posts: true)
        var row = post("p", 1)
        row.authorId = "u1"
        row.replyCount = 3
        func prompt(_ r: ChatPostSummary, user: String, admin: Bool = false, hooks: Set<String> = []) -> ChatDeletePrompt? {
            ChatDeleteRights.prompt(forPost: r, in: c, userId: user, isAdmin: admin, mineWebhooks: hooks)
        }
        #expect(prompt(row, user: "u1") == .post)
        #expect(prompt(row, user: "u2") == nil)
        #expect(prompt(row, user: "boss") == .postWithReplies(3))
        row.deleted = true
        #expect(prompt(row, user: "boss") == nil)
        var hook = post("h", 1)
        hook.webhookId = "w1"
        #expect(prompt(hook, user: "u2") == nil)
        #expect(prompt(hook, user: "u2", hooks: ["w1"]) == .post)
    }

    @Test func theGreyLineAndAFallbackNameLoseTheirMarks() {
        var row = post("p", 1)
        row.preview = "**Déploiement** terminé, voir [le journal](https://e.ch) et `ok`"
        #expect(row.previewLine == "A : Déploiement terminé, voir le journal et ok")
        row.preview = "Rien de neuf. 2 * 3 * 4 snake_case"
        #expect(row.previewLine == "A : Rien de neuf. 2 * 3 * 4 snake_case")
        row.preview = nil
        row.heading = nil
        row.title = "# **Gras** titre"
        #expect(row.name == "Gras titre")
        row.title = nil
        row.excerpt = "_Sauvegarde_ de [nuit](https://e.ch)"
        #expect(row.name == "Sauvegarde de nuit")
        // The server's own heading is shown as it is.
        row.heading = "- tiret"
        #expect(row.name == "- tiret")
    }

    @Test func theOpenPostFallsBackToAPlainTitle() throws {
        let detail = try decode(
            ChatPostDetail.self,
            """
            {"post":{"id":"p","seq":"1","conversationId":"c","authorId":"u","authorName":"A","text":"x","title":"**Écrit**",
              "createdAt":"2026-12-17T09:30:00.000Z"},"replies":[]}
            """)
        #expect(detail.title == "Écrit")
    }
}
