import Foundation
import Testing

@testable import PlimailPush

@Suite struct ChatMessageNotificationText {
    private static let conversation = "6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f"

    private func payload(
        author: String = "Ann Example", conversation name: String = "support", excerpt: String? = "@bob regarde l'alerte",
        type: String = "chat_message", v: Int = 1, id: String = Self.conversation
    ) -> Data {
        let extra = excerpt.map { #","excerpt":"\#($0)""# } ?? ""
        return Data("""
            {"v":\(v),"type":"\(type)","key":"chat:\(id)","conversationId":"\(id)","messageId":"7a1c2b1e",
             "authorName":"\(author)","conversationName":"\(name)","mention":true\(extra)}
            """.utf8)
    }

    private func shown(_ data: Data) throws -> ChatMessageNotification {
        ChatMessageNotification(try #require(ChatMessagePush.parse(data)))
    }

    @Test func theConversationIsTheTitleAndTheExcerptTheBody() throws {
        let notification = try shown(payload())
        #expect(notification.title == "support")
        #expect(notification.subtitle == "Discussion · Ann Example")
        #expect(notification.body == "@bob regarde l'alerte")
        #expect(notification.threadIdentifier == "chat:" + Self.conversation)
        #expect(notification.categoryIdentifier == "chat_message")
        #expect(notification.conversationId == Self.conversation)
    }

    @Test func withoutPreviewsItIsNouveauMessage() throws {
        #expect(try shown(payload(excerpt: nil)).body == "Nouveau message")
        #expect(try shown(payload(excerpt: "  ")).body == "Nouveau message")
    }

    /// Réglages › Notifications › Aperçu des notifications: the same choice as for a mail.
    @Test func theChoiceOfWhatShowsHolds() throws {
        let push = try #require(ChatMessagePush.parse(payload(excerpt: "Le code du coffre est 4471")))
        #expect(ChatMessageNotification(push, preview: .full).body == "Le code du coffre est 4471")
        let sender = ChatMessageNotification(push, preview: .sender)
        #expect(sender.title == "support" && sender.subtitle == "Discussion · Ann Example" && sender.body == "Nouveau message")
        let hidden = ChatMessageNotification(push, preview: .hidden)
        #expect(hidden.title == "Nouveau message" && hidden.subtitle == "Discussion" && hidden.body == "")
        // It still opens its conversation.
        #expect(hidden.conversationId == Self.conversation)
    }

    @Test func aDirectMessageIsTitledByItsAuthorWithoutRepeatingIt() throws {
        let notification = try shown(payload(author: "Camille Roy", conversation: "Camille Roy"))
        #expect(notification.title == "Camille Roy")
        #expect(notification.subtitle == "Discussion")
        // No conversation name at all: the author stands in.
        #expect(try shown(payload(author: "Camille Roy", conversation: "")).title == "Camille Roy")
    }

    @Test func aTapCarriesTheConversation() throws {
        let notification = try shown(payload())
        #expect(ChatMessageNotification.conversationId(userInfo: notification.userInfo) == Self.conversation)
        #expect(ChatMessageNotification.conversationId(userInfo: ["p": "x"]) == nil)
        #expect(ChatMessageNotification.conversationId(userInfo: [ChatMessageNotification.conversationKey: ""]) == nil)
    }

    @Test func aTapCarriesTheMessageToo() throws {
        let notification = try shown(payload())
        #expect(ChatMessageNotification.messageId(userInfo: notification.userInfo) == "7a1c2b1e")
        #expect(ChatMessageNotification.messageId(userInfo: ["p": "x"]) == nil)
        #expect(ChatMessageNotification.messageId(userInfo: [ChatMessageNotification.messageKey: ""]) == nil)
    }

    @Test func aPayloadItDoesNotKnowIsNotAChatMessage() {
        #expect(ChatMessagePush.parse(payload(v: 2)) == nil)
        #expect(ChatMessagePush.parse(payload(type: "new_mail")) == nil)
        #expect(ChatMessagePush.parse(payload(id: "")) == nil)
        #expect(ChatMessagePush.parse(Data("{}".utf8)) == nil)
        // And a chat message is neither a new mail nor a reminder.
        #expect(NewMailPush.parse(payload()) == nil)
        #expect(CalendarReminderPush.parse(payload()) == nil)
    }
}

#if canImport(CryptoKit)
@Suite struct ReceivingAChatPush {
    @Test func aChatMessageIsNotTheGenericNouveauMessage() throws {
        let keys = PushKeys.generate()
        let json = """
            {"v":1,"type":"chat_message","key":"chat:c1","conversationId":"c1","authorName":"Ann","conversationName":"support"}
            """
        let info: [AnyHashable: Any] = [
            "p": Base64URL.encode(try Sender.encrypt(Data(json.utf8), for: keys, rs: 4096, padding: 12))
        ]
        guard case .chatMessage(let push)? = PushReceiver.decrypted(userInfo: info, keys: keys) else {
            Issue.record("a chat push decrypts to a chat message")
            return
        }
        #expect(push.conversationId == "c1" && push.excerpt == nil)
        // The mail path never reads it.
        #expect(PushReceiver.push(userInfo: info, keys: keys) == nil)
    }
}
#endif
