import Foundation
import Testing

@testable import PlimailKit

@Suite struct ChatDeleteTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func team(posts: Bool? = nil, bots: Bool? = nil, creator: String? = "boss") -> ChatConversation {
        ChatConversation(id: "c1", kind: .team, name: "ops", createdBy: creator, bots: bots, posts: posts)
    }

    private func message(
        author: String? = "u2", webhook: String? = nil, parent: String? = nil, deleted: Bool = false
    ) -> ChatMessage {
        ChatMessage(
            id: "m1", seq: "1", conversationId: "c1", authorId: webhook == nil ? author : nil, authorName: "x",
            webhook: webhook != nil, text: "t", createdAt: now, deletedAt: deleted ? now : nil, webhookId: webhook,
            parentId: parent)
    }

    private func prompt(
        _ m: ChatMessage, _ c: ChatConversation, user: String = "u1", admin: Bool = false, hooks: Set<String> = [],
        replies: Int = 0
    ) -> ChatDeletePrompt? {
        ChatDeleteRights.prompt(
            for: m, in: c, userId: user, isAdmin: admin, mineWebhooks: hooks, loadedReplies: replies)
    }

    @Test func webhookAndParentIdDecodeAndDefault() throws {
        let json = #"""
            {"id":"m","seq":"1","conversationId":"c","authorId":null,"authorName":"CI","webhookId":"w1","webhook":true,
             "parentId":"p1","text":"x","createdAt":"2026-12-17T09:30:00.000Z"}
            """#
        let m = try ChatCoding.decoder().decode(ChatMessage.self, from: Data(json.utf8))
        #expect(m.webhookId == "w1" && m.parentId == "p1")
        let old = try ChatCoding.decoder().decode(
            ChatMessage.self,
            from: Data(#"{"id":"m","seq":"1","conversationId":"c","authorId":"u","authorName":"A","text":"x","createdAt":"2026-12-17T09:30:00.000Z"}"#.utf8))
        #expect(old.webhookId == nil && old.parentId == nil && !old.webhook)
    }

    @Test func webhooksDecodeWithMine() throws {
        let list = try ChatCoding.decoder().decode(
            [ChatWebhook].self, from: Data(#"[{"id":"w1","name":"CI","mine":true},{"id":"w2","name":"Cron"}]"#.utf8))
        #expect(list.map(\.mine) == [true, false])
    }

    @Test func aPostsChannelIsRecognisedAndAbsentMeansNo() throws {
        let c = try ChatCoding.decoder().decode(
            ChatConversation.self,
            from: Data(#"{"id":"c","kind":"team","name":"n","unread":0,"mentioned":false,"lastReadSeq":"0","posts":true}"#.utf8))
        #expect(c.isPostsChannel)
        #expect(!team().isPostsChannel)
    }

    @Test func aWebhookMessageInAnOrdinaryChannel() {
        let m = message(webhook: "w1")
        #expect(prompt(m, team()) == nil)
        #expect(prompt(m, team(), hooks: ["w1"]) == .message)
        #expect(prompt(m, team(), hooks: ["w2"]) == nil)
        #expect(prompt(m, team(), user: "boss") == .message)
        #expect(prompt(m, team(), admin: true) == .message)
    }

    @Test func aWebhookMessageIsNeverOfferedInTheBotChannelOrADirectMessage() {
        let m = message(webhook: "w1")
        #expect(prompt(m, team(bots: true), admin: true, hooks: ["w1"]) == nil)
        let direct = ChatConversation(id: "d", kind: .direct, name: "x")
        #expect(prompt(m, direct, admin: true, hooks: ["w1"]) == nil)
    }

    @Test func aManagerDeletingAPostTakesItsRepliesAndSaysSo() {
        let c = team(posts: true)
        #expect(prompt(message(), c, admin: true, replies: 3) == .postWithReplies(3))
        #expect(prompt(message(webhook: "w1"), c, user: "boss", replies: 1) == .postWithReplies(1))
        #expect(prompt(message(parent: "p"), c, admin: true) == .reply)
    }

    @Test func theWebhooksCreatorTakesOnlyThatMessage() {
        let c = team(posts: true)
        #expect(prompt(message(webhook: "w1"), c, hooks: ["w1"]) == .post)
        #expect(prompt(message(webhook: "w1", parent: "p"), c, hooks: ["w1"]) == .reply)
        #expect(prompt(message(webhook: "w1"), c) == nil)
    }

    @Test func anAuthorWhoIsNoManagerDeletesOwnOnly() {
        let c = team(posts: true)
        #expect(prompt(message(author: "u1"), c, replies: 4) == .post)
        #expect(prompt(message(author: "u1", parent: "p"), c) == .reply)
        #expect(prompt(message(author: "u2"), c) == nil)
    }

    @Test func aManagerHasNoSuchRightInAnOrdinaryChannelOrADirectMessage() {
        #expect(prompt(message(author: "u2"), team(), admin: true) == nil)
        #expect(prompt(message(author: "u1"), team()) == .message)
        let direct = ChatConversation(id: "d", kind: .direct, name: "x")
        #expect(prompt(message(author: "u2"), direct, admin: true) == nil)
        #expect(prompt(message(author: "u1"), direct) == .message)
        #expect(prompt(message(author: "u2"), team(posts: true, bots: true), admin: true) == nil)
    }

    @Test func aDeletedMessageOffersNothing() {
        #expect(prompt(message(author: "u1", deleted: true), team()) == nil)
    }

    @Test func theWordsAreTheWebs() {
        #expect(ChatDeletePrompt.postWithReplies(0).text == "Le post sera supprimé pour tout le monde. Cette action est définitive.")
        // The singular is a plural variation of the String Catalog; a build without catalog (Linux) shows the key.
        let one = ChatDeletePrompt.postWithReplies(1).text
        #expect(one.contains("sa réponse seront supprimés") || one.contains("ses 1 réponses seront supprimés"))
        #expect(ChatDeletePrompt.postWithReplies(2).text.contains("ses 2 réponses seront supprimés"))
        #expect(ChatDeletePrompt.post.title == "Supprimer ce post ?")
        #expect(ChatDeletePrompt.reply.title == "Supprimer cette réponse ?")
    }

    @Test func webhooksAreReadOnlyWhereTheyMatter() {
        let hook = message(webhook: "w1")
        let plain = message()
        func needs(_ c: ChatConversation, admin: Bool = false, _ m: [ChatMessage]) -> Bool {
            ChatDeleteRights.needsWebhooks(conversation: c, userId: "u1", isAdmin: admin, messages: m)
        }
        #expect(needs(team(), [hook]))
        #expect(!needs(team(), [plain]))
        #expect(needs(team(posts: true), [plain]))
        #expect(!needs(team(), admin: true, [hook]))
        #expect(!needs(team(bots: true), [hook]))
        #expect(!needs(ChatConversation(id: "d", kind: .direct, name: "x"), [hook]))
    }
}
