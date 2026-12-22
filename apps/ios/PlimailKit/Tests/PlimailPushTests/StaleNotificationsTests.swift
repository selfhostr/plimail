import Foundation
import Testing

@testable import PlimailPush

@Suite struct StaleNotificationsTests {
    private static let account = "a0000000-0000-4000-8000-000000000001"
    private static let one = "b0000000-0000-4000-8000-000000000002"
    private static let two = "b0000000-0000-4000-8000-000000000003"

    private func mail(_ id: String, _ message: String, folder: String? = "INBOX") throws -> DeliveredMail {
        DeliveredMail(
            identifier: id, link: try #require(MailLink(accountId: Self.account, messageId: message)), folder: folder)
    }

    @Test func aReadOrGoneMessageIsStale() throws {
        let delivered = [try mail("1", Self.one), try mail("2", Self.two)]
        #expect(
            StaleNotifications.identifiers(delivered: delivered, states: [Self.one: .read, Self.two: .gone])
                == ["1", "2"])
    }

    @Test func anUnreadMessageStillInItsFolderStays() throws {
        let delivered = [try mail("1", Self.one)]
        #expect(StaleNotifications.identifiers(delivered: delivered, states: [Self.one: .unread(folder: "inbox")]).isEmpty)
    }

    @Test func anUnreadMessageMovedAwayIsStale() throws {
        let delivered = [try mail("1", Self.one)]
        #expect(StaleNotifications.identifiers(delivered: delivered, states: [Self.one: .unread(folder: "Trash")]) == ["1"])
    }

    @Test func whatCouldNotBeLookedUpIsNeverRemoved() throws {
        let delivered = [try mail("1", Self.one), try mail("2", Self.two, folder: nil)]
        #expect(StaleNotifications.identifiers(delivered: delivered, states: [Self.one: .unknown]).isEmpty)
        // Unread somewhere, folder not recorded: kept.
        #expect(StaleNotifications.identifiers(delivered: delivered, states: [Self.two: .unread(folder: "Trash")]).isEmpty)
    }

    @Test func aConversationReadElsewhereLosesItsNotifications() throws {
        let delivered = [
            DeliveredChat(identifier: "1", conversationId: "C1"), DeliveredChat(identifier: "2", conversationId: "c1"),
            DeliveredChat(identifier: "3", conversationId: "c2"), DeliveredChat(identifier: "4", conversationId: "left"),
        ]
        #expect(StaleNotifications.identifiers(chats: delivered, unread: ["c1": 0, "c2": 3]) == ["1", "2", "4"])
        // The list could not be read: nothing is concluded.
        #expect(StaleNotifications.identifiers(chats: delivered, unread: nil).isEmpty)
    }

    @Test func onlyAChatNotificationNamesAConversation() throws {
        let info: [AnyHashable: Any] = [ChatMessageNotification.conversationKey: "c1"]
        #expect(DeliveredChat(identifier: "1", userInfo: info)?.conversationId == "c1")
        let mail = try #require(MailLink(accountId: Self.account, messageId: Self.one)).userInfo as [AnyHashable: Any]
        #expect(DeliveredChat(identifier: "1", userInfo: mail) == nil)
        #expect(DeliveredMail(identifier: "1", userInfo: info) == nil)
    }

    @Test func theSilentPushHasNoAlert() {
        #expect(SilentPush.isMailChanged(userInfo: ["aps": ["content-available": 1]]))
        #expect(!SilentPush.isMailChanged(userInfo: ["aps": ["alert": ["title": "x"], "content-available": 1]]))
        #expect(!SilentPush.isMailChanged(userInfo: ["aps": ["mutable-content": 1]]))
        #expect(!SilentPush.isMailChanged(userInfo: [:]))
    }

    @Test func theFolderTravelsInTheNotification() throws {
        var info = try #require(MailLink(accountId: Self.account, messageId: Self.one)).userInfo as [AnyHashable: Any]
        info[MailLink.folderKey] = "Work"
        let item = try #require(DeliveredMail(identifier: "9", userInfo: info))
        #expect(item.folder == "Work")
        #expect(DeliveredMail(identifier: "9", userInfo: [:]) == nil)
    }
}
