import Foundation
import Testing

@testable import PlimailPush

@Suite struct AppBadgeSum {
    private static let account = "a0000000-0000-4000-8000-000000000001"
    private static let message = "b0000000-0000-4000-8000-000000000002"
    private static let conversation = "6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f"

    private func mail(_ extra: String) throws -> MailNotification {
        MailNotification(try #require(NewMailPush.parse(Data("""
            {"v":1,"type":"new_mail","accountId":"\(Self.account)","folder":"INBOX","count":1,
             "messageId":"\(Self.message)"\(extra)}
            """.utf8))))
    }

    private func chat(_ extra: String) throws -> ChatMessageNotification {
        ChatMessageNotification(try #require(ChatMessagePush.parse(Data("""
            {"v":1,"type":"chat_message","key":"chat:\(Self.conversation)","conversationId":"\(Self.conversation)",
             "authorName":"Ann","conversationName":"support"\(extra)}
            """.utf8))))
    }

    @Test func aMailPushUsesBadgeCountThenUnreadCountThenLeavesTheIcon() throws {
        #expect(try mail(#","badgeCount":7,"unreadCount":3"#).badge == 7)
        #expect(try mail(#","unreadCount":3"#).badge == 3)
        #expect(try mail("").badge == nil)
        #expect(try mail(#","badgeCount":-4"#).badge == 0)
    }

    @Test func aChatPushUsesBadgeCountThenUnreadCountThenLeavesTheIcon() throws {
        #expect(try chat(#","badgeCount":5"#).badge == 5)
        #expect(try chat(#","badgeCount":0,"unreadCount":2"#).badge == 0)
        #expect(try chat(#","unreadCount":2"#).badge == 2)
        #expect(try chat("").badge == nil)
    }

    @Test func theIconIsMailPlusChat() {
        #expect(AppBadge.value(mail: 3, chat: 4) == 7)
        #expect(AppBadge.value(mail: 0, chat: 0) == 0)
        #expect(AppBadge.value(mail: 0, chat: 2) == 2)
        #expect(AppBadge.value(mail: -1, chat: -3) == 0)
    }

    @Test func anUnknownPartKeepsItsLastValueAndNeverBlanksTheOther() {
        #expect(AppBadge.value(mail: nil, chat: 4, lastMail: 3) == 7)
        #expect(AppBadge.value(mail: 3, chat: nil, lastChat: 4) == 7)
        // Chat never known: what the icon holds beyond the mail stays.
        #expect(AppBadge.value(mail: 3, chat: nil, current: 8) == 8)
        #expect(AppBadge.value(mail: 3, chat: nil, current: 2) == 3)
    }

    @Test func aMailReadWhileTheChatIsUnknownLowersTheIconByOne() {
        // The icon says 5 (3 mails, 2 chat); one mail is read from its notification: 2 mails, 2 chat.
        #expect(AppBadge.value(mail: 2, chat: nil, current: 5, markedRead: 1) == 4)
    }

    @Test func withoutAnyMailCountTheIconStaysUnlessSomethingWasRead() {
        #expect(AppBadge.value(mail: nil, chat: 4) == nil)
        #expect(AppBadge.value(mail: nil, chat: nil) == nil)
        #expect(AppBadge.value(mail: nil, chat: 4, current: 6, markedRead: 1) == 5)
        #expect(AppBadge.value(mail: nil, chat: nil, lastMail: 3, lastChat: 2, markedRead: 1) == 4)
        #expect(AppBadge.value(mail: nil, chat: nil, lastMail: 0, lastChat: 2, markedRead: 1) == 2)
    }
}

@Suite struct BadgeMemoryTests {
    private func defaults() -> UserDefaults {
        let name = "badge-memory-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    @Test func nothingWrittenIsUnknownNotZero() {
        #expect(BadgeMemory(defaults()).value == nil)
        #expect(BadgeMemory(nil).value == nil)
    }

    @Test func theExtensionsValueIsWhatTheAppReadsAfterwards() {
        let shared = defaults()
        BadgeMemory(shared).write(3)
        // The extension raises it while the app is closed.
        BadgeMemory(shared).write(7)
        #expect(BadgeMemory(shared).value == 7)
        #expect(AppBadge.value(mail: 4, chat: nil, current: BadgeMemory(shared).value) == 7)
    }

    @Test func signingOutWritesZeroAndNegativesStayAtZero() {
        let shared = defaults()
        BadgeMemory(shared).write(5)
        BadgeMemory(shared).write(0)
        #expect(BadgeMemory(shared).value == 0)
        BadgeMemory(shared).write(-2)
        #expect(BadgeMemory(shared).value == 0)
    }

    @Test func firstOpeningAfterTheUpdateKnowsNothingOfTheIcon() {
        // Mail unreadable, nothing remembered: the icon stays; a read mail cannot lower an unknown number.
        #expect(AppBadge.value(mail: nil, chat: 4, current: nil) == nil)
        #expect(AppBadge.value(mail: nil, chat: nil, current: nil, markedRead: 1) == nil)
        // Mail read fresh: the sum does not need the old value.
        #expect(AppBadge.value(mail: 3, chat: 4, current: nil) == 7)
        #expect(AppBadge.value(mail: 3, chat: nil, current: nil) == 3)
    }

    @Test func markedReadLowersTheRememberedNumber() {
        #expect(AppBadge.value(mail: nil, chat: nil, current: 5, markedRead: 1) == 4)
    }

    @Test func mailAndChatAreAdded() {
        #expect(AppBadge.value(mail: 3, chat: 4, current: 99) == 7)
    }
}
