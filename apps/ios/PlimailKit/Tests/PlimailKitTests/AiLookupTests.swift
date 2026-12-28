import Foundation
import Testing

@testable import PlimailKit

@Suite struct AiLookupTests {
    private func context(search: Bool?, messageId: String? = nil, otherMails: Bool = false) throws -> [String: Any] {
        let body = PlimailClient.aiChatBody(
            turns: [AiChatTurn(role: .user, content: "Bonjour")], messageId: messageId, search: search, otherMails: otherMails)
        return try #require(body["context"] as? [String: Any])
    }

    /// The switch « Chercher dans mes mails » is said either way: the server has nothing to guess.
    @Test func theSwitchIsSaidWhenItIsOff() throws {
        #expect(try context(search: false)["search"] as? Bool == false)
        #expect(try context(search: true)["search"] as? Bool == true)
        #expect(try context(search: nil)["search"] == nil)
        // The search mode goes without a mail; turned off, it is still said.
        #expect(try context(search: true, messageId: "m")["search"] == nil)
        #expect(try context(search: false, messageId: "m")["search"] as? Bool == false)
    }

    @Test func otherMailsAreAllowedForOneQuestionOnly() throws {
        #expect(try context(search: false)["otherMails"] == nil)
        #expect(try context(search: false, otherMails: true)["otherMails"] as? Bool == true)
    }

    @Test func whatIsAskedIsSaidInTheWebsWords() throws {
        let ask = try #require(AiAsk.parse(["searches": ["from:marc devis", "facture"], "inbox": "unread"]))
        #expect(
            ask.text.fr
                == "L'assistant voudrait aussi chercher dans vos autres mails : « from:marc devis », « facture », « Mails non lus ».")
        #expect(ask.text.en.hasSuffix("“from:marc devis”, “facture”, “Unread emails”."))
        #expect(AiAsk.parse(["searches": []]) == nil, "nothing to allow")
        #expect(AiAsk.parse(["searches": ["a"], "inbox": "later"]) == AiAsk(searches: ["a"]))
    }

    @Test func eachThingReadIsNamed() {
        let read = { (json: [String: Any]) in AiRead.parse(json).map { $0.text { "\($0)/\($1)" } } }
        #expect(read(["message": ["id": "m", "subject": "Devis"]]) == AiLookupText.read("Devis").text)
        #expect(read(["message": ["id": "m", "subject": ""]]) == AiLookupText.read(AiLookupText.noSubject.text).text)
        #expect(read(["event": ["eventId": "e", "summary": "Réunion"]]) == AiLookupText.read("Réunion").text)
        #expect(read(["attachment": ["messageId": "m", "part": "2", "name": "a.pdf"]]) == AiLookupText.read("a.pdf").text)
        #expect(read(["calendar": ["from": "2026-12-14", "to": "2026-12-18"]]) == AiLookupText.calendar("2026-12-14/2026-12-18").text)
        #expect(read(["calendarSearch": "lac"]) == AiLookupText.searchedCalendar("lac").text)
        #expect(read(["contact": "Marc"]) == AiLookupText.contacts("Marc").text)
        #expect(read(["inbox": "waiting"]) == AiInboxList.waiting.text.text)
        #expect(read(["later": 1]) == nil, "a kind this app does not know is left out")
    }

    @Test func aLimitHoursAwayIsSaidInHours() {
        #expect(AiFailure.countdown(90) == "1:30")
        #expect(AiFailure.countdown(3690) == "1:01:30")
        #expect(AiFailure.countdown(-4) == "0:00")
    }
}
