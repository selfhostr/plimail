import Foundation
import Testing
@testable import PlimailKit

@Suite struct NewsTests {
    private func sender(state: NewsletterSender.State? = nil, doubtful: Bool = false, writesAgain: Int? = nil, blocked: Bool = false, count: Int = 0)
        -> NewsletterSender
    {
        NewsletterSender(
            accountId: "a", address: "n@x.example", name: "N", count: count, doubtful: doubtful, state: state,
            writesAgain: writesAgain, blocked: blocked)
    }

    @Test func sectionsAsOnTheWeb() {
        #expect(sender().section == .subscriptions)
        #expect(sender(state: .page).section == .watch)
        #expect(sender(state: .failed).section == .watch)
        #expect(sender(doubtful: true).section == .watch)
        #expect(sender(state: .done).section == .left)
        #expect(sender(state: .done, writesAgain: 12).section == .watch)
        #expect(sender(writesAgain: 12, blocked: true).section == .left)
    }

    @Test func rateOverNinetyDays() {
        #expect(sender(count: 90).rate == .perDay(1))
        #expect(sender(count: 26).rate == .perWeek(2))
        #expect(sender(count: 3).rate == .perMonth(1))
    }

    private let identities = [
        SenderIdentity(accountId: "a", name: "Alex", email: "alex@example.org"),
        SenderIdentity(accountId: "a", aliasId: "f", name: "Factures", email: "factures@example.org"),
        SenderIdentity(accountId: "b", name: "Autre", email: "contact@example.com"),
    ]

    /// The address, the subject and the text of the link, from the address that receives the newsletter.
    @Test func unsubscribeMailFromTheReceivingAddress() throws {
        let draft = try #require(
            Draft.unsubscribing(
                mailto: "mailto:leave@lists.example?subject=Unsubscribe&body=stop&cc=spy@example.net&bcc=other@example.net",
                accountId: "a", recipients: ["Factures@example.org"], identities: identities))
        #expect(draft.to == ["leave@lists.example"])
        #expect(draft.cc.isEmpty && draft.bcc.isEmpty)
        #expect(draft.subject == "Unsubscribe")
        #expect(draft.body == "stop")
        #expect(draft.accountId == "a")
        #expect(draft.aliasId == "f")
    }

    @Test func unsubscribeMailFallsBackToTheAccountItself() throws {
        let draft = try #require(
            Draft.unsubscribing(mailto: "leave@lists.example", accountId: "a", recipients: ["contact@example.com"], identities: identities))
        #expect(draft.aliasId == nil)
        #expect(draft.accountId == "a")
        #expect(Draft.unsubscribing(mailto: "mailto:?subject=x", accountId: "a", recipients: [], identities: identities) == nil)
    }
}
