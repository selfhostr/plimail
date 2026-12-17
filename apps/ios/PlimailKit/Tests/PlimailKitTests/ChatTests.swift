import Foundation
import Testing

@testable import PlimailKit

@Suite struct ChatTests {
    private func parse(_ json: String) -> LiveEvent? { LiveEvent.parse(Data(json.utf8)) }

    private static let messageJSON = """
        {"id":"m1","seq":"42","conversationId":"c1","authorId":"u2","authorName":"Camille","webhookId":null,
         "webhook":false,"text":"Bonjour","card":null,"mentions":[],"createdAt":"2026-12-17T09:30:00.000Z"}
        """

    @Test func conversationsDecodeWithAndWithoutAMessageDate() throws {
        let json = """
            {"conversations":[
              {"id":"c1","kind":"team","name":"general","peer":null,"unread":3,"mentioned":true,
               "lastMessageAt":"2026-12-17T09:30:00.000Z","lastReadSeq":"40"},
              {"id":"c2","kind":"direct","name":"Camille","peer":{"id":"u2","username":"camille","displayName":null,
               "role":"member","online":true},"unread":0,"mentioned":false,"lastMessageAt":null,"lastReadSeq":"0"}]}
            """
        struct Body: Decodable { var conversations: [ChatConversation] }
        let list = try ChatCoding.decoder().decode(Body.self, from: Data(json.utf8)).conversations
        #expect(list.count == 2)
        #expect(list[0].kind == .team && list[0].unread == 3 && list[0].mentioned)
        #expect(list[0].lastMessageAt != nil)
        #expect(list[1].kind == .direct && list[1].lastMessageAt == nil)
        #expect(list[1].peer?.name == "camille" && list[1].peer?.initial == "C")
    }

    @Test func meOfAUserWithoutOrganisation() throws {
        let me = try ChatCoding.decoder().decode(
            ChatMe.self, from: Data(#"{"org":null,"role":null,"userId":"u1"}"#.utf8))
        #expect(me.org == nil && me.userId == "u1")
    }

    @Test func aMessageFrameIsDecoded() throws {
        let event = parse(#"{"type":"chat","kind":"message","conversationId":"c1","message":\#(Self.messageJSON)}"#)
        guard case .chat(.message(let message))? = event else { Issue.record("not a message: \(String(describing: event))"); return }
        #expect(message.id == "m1" && message.text == "Bonjour" && message.order == 42)
    }

    @Test func readAndConversationsFrames() {
        #expect(parse(#"{"type":"chat","kind":"read","conversationId":"c1","seq":"9"}"#) == .chat(.read(conversationId: "c1", seq: "9")))
        #expect(parse(#"{"type":"chat","kind":"conversations"}"#) == .chat(.conversationsChanged))
        #expect(parse(#"{"type":"chat","kind":"typing"}"#) == nil)
    }

    private func message(_ n: Int, by author: String, at minutes: Double, webhook: Bool = false) -> ChatMessage {
        ChatMessage(
            id: "m\(n)", seq: String(n), conversationId: "c", authorId: webhook ? nil : author, authorName: author,
            webhook: webhook, text: "t\(n)", createdAt: Date(timeIntervalSince1970: 1_800_000_000 + minutes * 60))
    }

    @Test func consecutiveMessagesOfOneAuthorAreGrouped() {
        let rows = ChatThread.rows(
            [
                message(1, by: "a", at: 0), message(2, by: "a", at: 1), message(3, by: "b", at: 2),
                message(4, by: "a", at: 3), message(5, by: "a", at: 20),
            ], me: "a")
        #expect(rows.map(\.startsGroup) == [true, false, true, true, true])
        #expect(rows.map(\.showsTime) == [false, true, true, true, true])
        // Someone else's group shows the name; one's own never does.
        #expect(rows.map(\.showsAuthor) == [false, false, true, false, false])
        #expect(rows.map(\.isMine) == [true, true, false, true, true])
    }

    @Test func aNewDayStartsAGroupAndShowsItsHeader() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let rows = ChatThread.rows(
            [message(1, by: "b", at: 0), message(2, by: "b", at: 24 * 60 + 1)], me: nil, calendar: calendar)
        #expect(rows.map { $0.dayHeader != nil } == [true, true])
        #expect(rows[1].startsGroup)
    }

    @Test func webhooksAreNeverMine() {
        let rows = ChatThread.rows([message(1, by: "a", at: 0, webhook: true)], me: "a")
        #expect(rows[0].isMine == false && rows[0].showsAuthor)
    }

    @Test func mergingKeepsOrderAndDropsDoubles() {
        let merged = ChatThread.merged(
            [message(1, by: "a", at: 0), message(3, by: "a", at: 2)],
            with: [message(2, by: "b", at: 1), message(3, by: "a", at: 2)])
        #expect(merged.map(\.id) == ["m1", "m2", "m3"])
        #expect(ChatThread.isAfter("10", "9"))
    }
}
