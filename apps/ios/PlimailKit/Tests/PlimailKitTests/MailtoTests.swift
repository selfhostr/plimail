import Foundation
import Testing

@testable import PlimailKit

@Suite struct MailtoTests {
    private func draft(_ link: String) -> Draft? { URL(string: link).flatMap { Draft(mailto: $0) } }

    @Test func recipientsSubjectAndBodyAreDecoded() throws {
        let d = try #require(draft("mailto:anna@example.com?subject=Hello%20world&body=Line%201%0D%0ALine%202&cc=bob@example.com&bcc=carl@example.com"))
        #expect(d.to == ["anna@example.com"] && d.cc == ["bob@example.com"] && d.bcc == ["carl@example.com"])
        #expect(d.subject == "Hello world" && d.body == "Line 1\nLine 2")
    }

    @Test func accentsAreDecodedInTheSubjectTheBodyAndTheAddress() throws {
        let d = try #require(draft("mailto:jos%C3%A9@example.com?subject=R%C3%A9union%20%C3%A0%2014%20h&body=%C3%80%20bient%C3%B4t%20%E2%80%94%20%F0%9F%98%80"))
        #expect(d.to == ["josé@example.com"])
        #expect(d.subject == "Réunion à 14 h")
        #expect(d.body == "À bientôt — 😀")
    }

    @Test func severalRecipientsInThePathAndInRepeatedFields() throws {
        let d = try #require(draft("mailto:a@example.com,b@example.com?to=c@example.com&to=d@example.com;e@example.com&cc=f@example.com,g@example.com"))
        #expect(d.to == ["a@example.com", "b@example.com", "c@example.com", "d@example.com", "e@example.com"])
        #expect(d.cc == ["f@example.com", "g@example.com"])
    }

    @Test func anEmptyMailtoOpensAnEmptyDraft() throws {
        for link in ["mailto:", "MAILTO:", "mailto:?"] {
            let d = try #require(draft(link))
            #expect(d.to.isEmpty && d.cc.isEmpty && d.bcc.isEmpty && d.subject.isEmpty && d.body.isEmpty, "\(link)")
        }
    }

    @Test func otherSchemesAreNotMailto() {
        #expect(draft("https://example.com/?subject=x") == nil)
        #expect(draft("plimail-widget://agenda") == nil)
    }

    @Test func aPlusAndUnknownFieldsAreLeftAlone() throws {
        let d = try #require(draft("mailto:a+tag@example.com?subject=1+1&x-unknown=2"))
        #expect(d.to == ["a+tag@example.com"] && d.subject == "1+1")
    }
}
