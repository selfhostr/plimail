import Foundation
import Testing

@testable import PlimailKit

@Suite struct ChatLinkPreviewTests {
    private func message(previews: String?, extra: String = "") -> String {
        let field = previews.map { ",\"previews\":\($0)" } ?? ""
        return """
            {"id":"m","seq":"1","conversationId":"c","authorId":"u1","authorName":"A","text":"x","createdAt":"2026-12-17T09:30:00.000Z"\(field)\(extra)}
            """
    }

    private func decode(_ json: String) throws -> ChatMessage {
        try ChatCoding.decoder().decode(ChatMessage.self, from: Data(json.utf8))
    }

    private static let card = """
        {"id":"p1","url":"https://exemple.ch/a","siteName":"Exemple","title":"Un titre","description":"Une description",
         "video":false,"image":{"src":"/api/chat/conversations/c/messages/m/previews/p1/image","width":1200,"height":630,"large":true}}
        """

    @Test func aCardDecodesWithItsPicture() throws {
        let m = try decode(message(previews: "[\(Self.card)]"))
        #expect(m.previews.count == 1)
        let p = m.previews[0]
        #expect(p.siteName == "Exemple" && p.title == "Un titre" && p.description == "Une description")
        #expect(p.image == .init(src: "/api/chat/conversations/c/messages/m/previews/p1/image", width: 1200, height: 630, large: true))
        #expect(p.spoken == "Exemple · exemple.ch, Un titre" && p.link == URL(string: "https://exemple.ch/a"))
        #expect(p.removeLabel == "Retirer l’aperçu de Un titre")
    }

    @Test func noFieldANonListOrNullIsNoCardAndNoError() throws {
        #expect(try decode(message(previews: nil)).previews.isEmpty)
        #expect(try decode(message(previews: "null")).previews.isEmpty)
        #expect(try decode(message(previews: "{\"a\":1}")).previews.isEmpty)
        #expect(try decode(message(previews: "\"oops\"")).previews.isEmpty)
        #expect(try decode(message(previews: "[]")).previews.isEmpty)
    }

    @Test func aMalformedEntryIsLeftOutAndTheOthersStay() throws {
        let bad = [
            "5", "null", "{}", #"{"id":"x","url":"https://e.ch"}"#,
            #"{"id":"x","url":"https://e.ch","title":"  "}"#,
            #"{"id":"","url":"https://e.ch","title":"T"}"#,
            #"{"id":"x","url":"javascript:alert(1)","title":"T"}"#,
            #"{"id":"x","url":"mailto:a@b.ch","title":"T"}"#,
            #"{"id":"x","url":"file:///etc/passwd","title":"T"}"#,
            #"{"id":"x","url":"/relative","title":"T"}"#,
            #"{"id":"x","url":"https://","title":"T"}"#,
        ]
        for entry in bad {
            let m = try decode(message(previews: "[\(entry),\(Self.card)]"))
            #expect(m.previews.map(\.id) == ["p1"], "\(entry)")
        }
    }

    @Test func aPictureThatIsNotOursOrNotUsableLeavesACardWithoutOne() throws {
        for image in [
            #"{"src":"https://evil.example/x.png","width":10,"height":10,"large":true}"#,
            #"{"src":"//evil.example/x.png","width":10,"height":10,"large":true}"#,
            #"{"src":"/api/x","width":0,"height":10,"large":true}"#,
            #"{"src":"/api/x","width":10,"height":-4,"large":false}"#,
            #"{"src":"/api/x"}"#, "7", "null",
        ] {
            let json = #"{"id":"p","url":"https://e.ch","siteName":"S","title":"T","image":\#(image)}"#
            let p = try decode(message(previews: "[\(json)]")).previews
            #expect(p.count == 1 && p[0].image == nil, "\(image)")
        }
    }

    @Test func missingOptionalTextsAreHandled() throws {
        let p = try decode(message(previews: #"[{"id":"p","url":"http://e.ch/x","title":" T "}]"#)).previews[0]
        #expect(p.title == "T" && p.siteName == "" && p.description == nil && !p.video && p.spoken == "e.ch, T")
    }

    /// The site's name is the page's own word: the real host is always beside it.
    @Test func theCardSaysWhereItGoes() {
        let card = { (url: String, name: String) in ChatLinkPreview(id: "p", url: url, siteName: name, title: "T").place }
        #expect(card("https://evil.example/login", "Banque Lac") == "Banque Lac · evil.example")
        #expect(card("https://www.exemple.ch/a", "exemple.ch") == "exemple.ch")
        #expect(card("https://exemple.ch/a", "") == "exemple.ch")
    }

    @Test func atMostThreeCardsAreKept() throws {
        let many = (0..<6).map { Self.card.replacingOccurrences(of: "p1", with: "p\($0)") }.joined(separator: ",")
        #expect(try decode(message(previews: "[\(many)]")).previews.count == 3)
    }

    @Test func textsStayText() throws {
        let json = #"{"id":"p","url":"https://e.ch","siteName":"<b>S</b>","title":"**T** <script>","description":"[x](y)"}"#
        let p = try decode(message(previews: "[\(json)]")).previews[0]
        #expect(p.title == "**T** <script>" && p.siteName == "<b>S</b>" && p.description == "[x](y)")
    }

    @Test func theLayoutIsKnownBeforeThePictureLoads() {
        func card(_ image: ChatLinkPreview.Image?, video: Bool = false) -> ChatLinkPreview {
            ChatLinkPreview(id: "p", url: "https://e.ch", title: "T", video: video, image: image)
        }
        #expect(ChatLinkPreviewLayout.make(card(nil)) == .textOnly)
        let wide = ChatLinkPreview.Image(src: "/a", width: 1000, height: 500, large: true)
        #expect(ChatLinkPreviewLayout.make(card(wide)) == .large(aspect: 2, video: false))
        #expect(ChatLinkPreviewLayout.make(card(wide), imageFailed: true) == .textOnly)
        #expect(ChatLinkPreviewLayout.make(card(wide, video: true)) == .large(aspect: 16.0 / 9.0, video: true))
        #expect(ChatLinkPreviewLayout.make(card(.init(src: "/a", width: 900, height: 100, large: true))) == .large(aspect: 2.5, video: false))
        #expect(ChatLinkPreviewLayout.make(card(.init(src: "/a", width: 100, height: 400, large: true))) == .large(aspect: 0.5, video: false))
        #expect(ChatLinkPreviewLayout.make(card(.init(src: "/a", width: 100, height: 100, large: false))) == .thumbnail)
    }

    @Test func onlyTheAuthorOfAPersonsMessageMayRemoveACard() throws {
        var m = try decode(message(previews: "[\(Self.card)]"))
        #expect(m.canRemovePreviews(by: "u1") && !m.canRemovePreviews(by: "u2") && !m.canRemovePreviews(by: nil))
        m.botId = "b"
        #expect(!m.canRemovePreviews(by: "u1"))
        m.botId = nil
        m.webhook = true
        #expect(!m.canRemovePreviews(by: "u1"))
        m.webhook = false
        m.deletedAt = Date()
        #expect(!m.canRemovePreviews(by: "u1"))
        let none = try decode(message(previews: nil))
        #expect(!none.canRemovePreviews(by: "u1"))
    }

    @Test func aPreviewEditLeavesTheMessageNotEdited() throws {
        let m = try decode(message(previews: "[\(Self.card)]"))
        #expect(m.editedAt == nil && !m.isEdited)
    }
}
