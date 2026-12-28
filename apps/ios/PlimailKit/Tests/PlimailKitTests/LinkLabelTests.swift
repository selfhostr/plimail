import Foundation
import Testing

@testable import PlimailKit

@Suite struct LinkLabelTests {
    private func place(_ label: String, _ href: String) -> String? { LinkLabel.otherPlace(label: label, href: href) }

    @Test func aTextThatNamesAnotherSiteIsTold() {
        #expect(place("https://mail.example.org/login", "https://mail-example.evil.test/login") == "mail-example.evil.test")
        #expect(place("mail.example.org", "https://evil.test/mail.example.org") == "evil.test")
        #expect(place("Connexion : www.example.org.", "https://evil.test") == "evil.test")
        #expect(place("https://example.org@evil.test/x", "https://evil.test/y") == "evil.test")
        #expect(place("10.0.0.1", "https://evil.test") == "evil.test")
        #expect(place("bob@example.org", "mailto:eve@evil.test") == "eve@evil.test")
        // Letters that do not show change nothing.
        for dot in ["\u{3002}", "\u{FF0E}", "\u{FF61}", "\u{2024}"] {
            #expect(place("example\(dot)org", "https://evil.test") == "evil.test")
        }
        #expect(place("https://mail.example.zip/x", "https://evil.test") == "evil.test")
        #expect(place("exam\u{200B}ple.org", "https://evil.test") == "evil.test")
    }

    @Test func aTextThatSaysTheSamePlaceOrNoneOpensAtOnce() {
        #expect(place("le compte rendu", "https://evil.test/a") == nil)
        #expect(place("https://example.org/a.html", "https://example.org/a.html") == nil)
        #expect(place("https://example.org", "https://example.org/") == nil)
        #expect(place("example.org", "https://www.example.org/fr") == nil)
        #expect(place("www.example.org", "https://example.org") == nil)
        #expect(place("example.org", "https://docs.example.org") == nil)
        #expect(place("rapport.pdf", "https://example.org/f/rapport.pdf") == nil)
        #expect(place("Node.js", "https://nodejs.org/en") == nil)
        #expect(place("rapport.zip", "https://example.org/d/42") == nil)
        #expect(place("version 0.1.36", "https://example.org") == nil)
        #expect(place("bob@example.org", "mailto:bob@example.org?subject=x") == nil)
        #expect(place("Écrire à Bob", "mailto:bob@example.org") == nil)
    }

    #if canImport(Darwin)
    @Test func thePostAsksBeforeOpeningIt() throws {
        let links = { (text: String) in
            ChatMarkdown.attributed(ChatMarkdown.inlines(text)).runs.compactMap(\.link)
        }
        let asked = try #require(links("[https://mail.example.org](https://evil.test/a?b=c&d=é)").first)
        #expect(asked.scheme != "https", "never opened as it is")
        #expect(MarkdownLink.asked(asked)?.host() == "evil.test")
        let plain = try #require(links("[ici](https://example.org/a)").first)
        #expect(plain == URL(string: "https://example.org/a"))
        #expect(MarkdownLink.asked(plain) == nil)
    }
    #endif
}
