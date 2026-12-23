import Foundation
import Testing

@testable import PlimailPush

@Suite struct NotificationPreviewChoice {
    private static let account = "a0000000-0000-4000-8000-000000000001"
    private static let message = "b0000000-0000-4000-8000-000000000002"

    private func push(count: Int = 1) throws -> NewMailPush {
        try #require(NewMailPush.parse(Data("""
            {"v":1,"type":"new_mail","accountId":"\(Self.account)","folder":"INBOX","count":\(count),
             "messageId":"\(Self.message)","unreadCount":3,"from":"Camille Durand","subject":"Dîner\\nsamedi ?",
             "preview":"  Salut,   on se retrouve\\r\\nà 19 h ?  "}
            """.utf8)))
    }

    private func defaults() -> UserDefaults {
        let name = "plimail-tests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    @Test func byDefaultTheSenderTheSubjectAndTheStartOfTheTextShow() throws {
        let shown = MailNotification(try push())
        #expect(shown.title == "Camille Durand")
        #expect(shown.subtitle == "Mail")
        #expect(shown.body == "Dîner samedi ?\nSalut, on se retrouve à 19 h ?")
    }

    @Test func senderOnlyLeavesTheSubjectAndTheTextOut() throws {
        let shown = MailNotification(try push(count: 2), preview: .sender)
        #expect(shown.title == "Camille Durand")
        #expect(shown.subtitle == "Mail · 2 nouveaux messages")
        #expect(shown.body.isEmpty)
    }

    @Test func hiddenShowsNothingOfTheMailButStillOpensIt() throws {
        let shown = MailNotification(try push(count: 3), preview: .hidden)
        #expect(shown.title == "3 nouveaux messages")
        #expect(shown.subtitle == "Mail")
        #expect(shown.body.isEmpty)
        #expect(shown.badge == 3)
        #expect(shown.link?.messageId == Self.message)
    }

    @Test func theServerSendsPreviewsUnlessNothingIsShown() {
        #expect(NotificationPreview.full.asksServerForPreviews)
        #expect(NotificationPreview.sender.asksServerForPreviews)
        #expect(!NotificationPreview.hidden.asksServerForPreviews)
    }

    @Test func theChoiceIsFullUntilOneIsSavedAndSurvivesAReread() {
        let defaults = defaults()
        #expect(NotificationPreview.load(from: defaults) == .full)
        #expect(NotificationPreview.load(from: nil) == .full)
        NotificationPreview.sender.save(to: defaults)
        #expect(NotificationPreview.load(from: defaults) == .sender)
        defaults.set("later", forKey: NotificationPreview.defaultsKey)
        #expect(NotificationPreview.load(from: defaults) == .full)
    }

    @Test func withoutAnAppGroupThereAreNoSharedDefaults() {
        #expect(NotificationPreview.sharedDefaults(appGroup: nil) == nil)
        #expect(NotificationPreview.sharedDefaults(appGroup: "  ") == nil)
    }
}
