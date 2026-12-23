import Foundation
import Testing

@testable import PlimailPush

@Suite struct NotificationKinds {
    @Test func eachKindHasItsOwnWordSoundCategoryAndThread() {
        let kinds = NotificationKind.allCases
        #expect(kinds.map(\.label) == ["Mail", "Discussion", "Agenda"])
        #expect(Set(kinds.map(\.soundFile)).count == kinds.count)
        #expect(Set(kinds.map(\.category)).count == kinds.count)
        #expect(Set(kinds.map(\.threadPrefix)).count == kinds.count)
        #expect(NotificationKind.chat.soundFile == "notify_chat.wav")
        #expect(NotificationKind.mail.soundFile == "notify_mail.wav")
        #expect(NotificationKind.calendar.soundFile == "notify_calendar.wav")
    }

    @Test func whenIOSHidesPreviewsEachKindStillSaysWhatItIs() {
        let words = NotificationKind.allCases.map(\.hiddenBody)
        #expect(words == ["Mail : nouveau message", "Discussion : nouveau message", "Agenda : rappel"])
        #expect(Set(words).count == 3)
        for kind in NotificationKind.allCases { #expect(words.contains { $0.hasPrefix(kind.label) }) }
    }

    @Test func theSubtitleIsTheKindThenTheDetail() {
        #expect(NotificationKind.chat.subtitle() == "Discussion")
        #expect(NotificationKind.chat.subtitle(detail: "  ") == "Discussion")
        #expect(NotificationKind.chat.subtitle(detail: "Ann") == "Discussion · Ann")
    }

    @Test func threadsOfTwoKindsNeverMeet() throws {
        let id = "6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f"
        let chat = ChatMessageNotification(
            try #require(ChatMessagePush.parse(Data(
                #"{"v":1,"type":"chat_message","key":"chat:x","conversationId":"\#(id)","authorName":"A","conversationName":"B"}"#.utf8))))
        let mail = MailNotification(
            try #require(NewMailPush.parse(Data(
                #"{"v":1,"type":"new_mail","accountId":"\#(id)","folder":"INBOX","count":1,"messageId":"\#(id)"}"#.utf8))))
        #expect(chat.threadIdentifier != mail.threadIdentifier)
        #expect(chat.threadIdentifier != CalendarReminderNotification.thread)
        #expect(mail.threadIdentifier != CalendarReminderNotification.thread)
        #expect(chat.categoryIdentifier != MailNotification.category)
        #expect(chat.categoryIdentifier != CalendarReminderNotification.category)
        #expect(mail.kind == .mail)
    }

    @Test func theGenericFallbackStaysNeutral() {
        #expect(MailNotification.generic.kind == nil)
        #expect(MailNotification.generic.subtitle.isEmpty)
    }
}
