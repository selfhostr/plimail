import Foundation
import Testing

@testable import PlimailPush

@Suite struct MailReadState {
    private static let account = "a0000000-0000-4000-8000-000000000001"
    private static let message = "b0000000-0000-4000-8000-000000000002"
    private static let other = "b0000000-0000-4000-8000-000000000003"

    @Test func theServersCountWinsWhenItIsKnown() {
        #expect(MailBadge.value(serverTotal: 4, current: 9) == 4)
        #expect(MailBadge.value(serverTotal: 0, current: 9) == 0)
        #expect(MailBadge.value(serverTotal: -2, current: 9) == 0)
    }

    @Test func withoutItTheBadgeDropsByOneAndNeverBelowZero() {
        #expect(MailBadge.value(serverTotal: nil, current: 5) == 4)
        #expect(MailBadge.value(serverTotal: nil, current: 0) == 0)
        #expect(MailBadge.value(serverTotal: nil, current: 1) == 0)
    }

    @Test func everyDeliveredNotificationOfTheMessageIsFound() throws {
        let mine = try #require(MailLink(accountId: Self.account, messageId: Self.message)).userInfo
        let theirs = try #require(MailLink(accountId: Self.account, messageId: Self.other)).userInfo
        let delivered: [(identifier: String, userInfo: [AnyHashable: Any])] = [
            ("1", mine), ("2", theirs), ("3", mine), ("4", [:]),
        ]
        #expect(MailLink.identifiers(of: Self.message.uppercased(), in: delivered) == ["1", "3"])
    }

    @Test func theEventCarriesTheMessageId() async {
        let center = NotificationCenter()
        let received = Box()
        let token = center.addObserver(forName: MailReadEvent.name, object: nil, queue: nil) { note in
            received.id = MailReadEvent.messageId(note)
        }
        MailReadEvent.post(messageId: Self.message.uppercased(), center: center)
        center.removeObserver(token)
        #expect(received.id == Self.message)
    }

    private final class Box: @unchecked Sendable { var id: String? }
}
