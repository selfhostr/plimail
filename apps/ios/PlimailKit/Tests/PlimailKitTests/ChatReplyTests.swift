import Foundation
import Testing

@testable import PlimailKit

@Suite struct ChatReplyTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func message(
        _ id: String, seq: Int, author: String = "Théo", text: String, replyTo: ChatReplyTo? = nil, deleted: Bool = false,
        webhook: Bool = false
    ) -> ChatMessage {
        ChatMessage(
            id: id, seq: String(seq), conversationId: "c1", authorId: "u-\(author)", authorName: author, webhook: webhook,
            text: text, createdAt: now, deletedAt: deleted ? now : nil, replyTo: replyTo)
    }

    private func decode(_ json: String) throws -> ChatMessage {
        try ChatCoding.decoder().decode(ChatMessage.self, from: Data(json.utf8))
    }

    // MARK: The legacy quote (the contract's chatReply.test.ts)

    @Test func readsTheQuoteTheOlderAppsWriteAndGivesTheTextBackWhole() throws {
        let text = "> Théo: Pause café ?\n\nOui, 15 h.\n\nÀ tout de suite"
        let quote = try #require(ChatLegacyQuote.split(text))
        #expect(quote.authorName == "Théo")
        #expect(quote.excerpt == "Pause café ?")
        #expect(quote.text == "Oui, 15 h.\n\nÀ tout de suite")
        #expect(quote.prefix == "> Théo: Pause café ?\n\n")
        #expect(quote.prefix + quote.text == text)
        let file = try #require(ChatLegacyQuote.split("> Théo: \n\nMerci"))
        #expect(file.excerpt.isEmpty && file.text == "Merci" && file.authorName == "Théo")
        #expect(ChatLegacyQuote.split("> Théo: heure: 15 h\n\nok")?.excerpt == "heure: 15 h")
        #expect(ChatLegacyQuote.split("> Théo: a\n \t\n  \nok")?.text == "ok")
    }

    @Test func leavesAnyOtherTextAlone() {
        for text in [
            "Pause café ?", "> une citation\n\nd’un livre", "> Théo: sans ligne vide\nensuite", "> Théo: rien après",
            "Avant\n> Théo: Pause café ?\n\nOui", ">Théo: collé\n\nOui", "", "> Théo: x\n\n  \n",
        ] {
            #expect(ChatLegacyQuote.split(text) == nil, "\(text)")
        }
    }

    @Test func findsTheMessageAQuoteWasMadeFrom() throws {
        let quote = ChatLegacyQuote(authorName: "Théo", excerpt: "Pause café ?", text: "", prefix: "")
        #expect(quote.isQuoteOf(message("a", seq: 1, text: "\nPause café ?\nà 15 h")))
        #expect(!quote.isQuoteOf(message("a", seq: 1, author: "Claire", text: "Pause café ?")))
        #expect(!quote.isQuoteOf(message("a", seq: 1, text: "Pause")))
        let long = ChatLegacyQuote(authorName: "T", excerpt: String(repeating: "x", count: 120) + "…", text: "", prefix: "")
        #expect(long.isQuoteOf(message("a", seq: 1, author: "T", text: String(repeating: "x", count: 200))))
    }

    @Test func theQuoteAnAppWithoutRepliesIsSentReadsBack() throws {
        let original = message("o", seq: 1, text: "Pause café ?\nsur deux lignes").shownAsOriginal
        let written = ChatLegacyQuote.written(for: original, text: "Oui")
        #expect(written == "> Théo: Pause café ? sur deux lignes\n\nOui")
        let again = try #require(ChatLegacyQuote.split(written))
        #expect(again.authorName == "Théo" && again.text == "Oui")
    }

    // MARK: Decoding

    @Test func aMessageDecodesItsReply() throws {
        let json = """
            {"id":"m2","seq":"2","conversationId":"c1","authorId":"u1","authorName":"Claire","text":"Oui",
             "createdAt":"2026-12-17T09:30:00.000Z",
             "replyTo":{"id":"m1","seq":"1","authorId":"u2","authorName":"Théo","botId":null,"excerpt":"Pause café ?",
                        "attachment":null,"deleted":false}}
            """
        let reply = try decode(json)
        #expect(reply.replyKnown)
        #expect(reply.replyTo == ChatReplyTo(id: "m1", seq: "1", authorId: "u2", authorName: "Théo", excerpt: "Pause café ?"))
        let plain = try decode(json.replacingOccurrences(of: #""replyTo":"#, with: #""other":"#))
        #expect(!plain.replyKnown && plain.replyTo == nil, "an older server sends no field")
        let none = try decode(
            #"{"id":"m3","seq":"3","conversationId":"c1","authorId":null,"authorName":"x","text":"t","createdAt":"2026-12-17T09:30:00.000Z","replyTo":null}"#)
        #expect(none.replyKnown && none.replyTo == nil, "null: the server knows replies, this one answers nothing")
        let odd = try decode(
            #"{"id":"m3","seq":"3","conversationId":"c1","authorId":null,"authorName":"x","text":"t","createdAt":"2026-12-17T09:30:00.000Z","replyTo":{"id":"m1","seq":"1","authorName":"T","excerpt":"","attachment":"hologram","deleted":false}}"#)
        #expect(odd.replyTo?.attachment == nil && odd.replyTo?.excerpt == "")
        let broken = try decode(
            #"{"id":"m3","seq":"3","conversationId":"c1","authorId":null,"authorName":"x","text":"t","createdAt":"2026-12-17T09:30:00.000Z","replyTo":"nope"}"#)
        #expect(broken.replyTo == nil)
    }

    // MARK: What a reply shows

    @Test func aReplyShowsTheServersWordsAndTheWordingOfTheWeb() {
        func shown(_ reply: ChatReplyTo) -> ChatShownReply { ChatShownReply(reply) }
        let base = ChatReplyTo(id: "m1", seq: "1", authorName: "Théo", excerpt: "Pause café ?")
        #expect(shown(base).spoken == "En réponse à Théo : Pause café ?")
        var voice = base
        voice.excerpt = ""
        voice.attachment = .voice
        #expect(shown(voice).start == "Message vocal")
        voice.attachment = .file
        #expect(shown(voice).start == "Pièce jointe")
        var gone = base
        gone.excerpt = ""
        gone.deleted = true
        #expect(shown(gone).start == "Message supprimé")
        #expect(ChatShownReply(ChatReplyTo(id: "m", seq: "1", authorName: "Théo", excerpt: "")).spoken == "En réponse à Théo")
    }

    @Test func theOriginalAsTheBarSaysIt() {
        let gif = ChatGifLink(url: "https://media.giphy.com/x.gif", src: "/s")
        var withGif = message("g", seq: 1, text: "https://media.giphy.com/x.gif")
        withGif.gifs = [gif]
        #expect(withGif.shownAsOriginal.excerpt == "GIF")
        #expect(message("t", seq: 2, text: "  deux\n lignes  ").shownAsOriginal.excerpt == "deux lignes")
        #expect(message("l", seq: 3, text: String(repeating: "a", count: 300)).shownAsOriginal.excerpt.count == 140)
        #expect(message("d", seq: 4, text: "", deleted: true).shownAsOriginal.deleted)
        // A reply to a message that holds a quote shows the answer, not the quote.
        #expect(message("q", seq: 5, text: "> Claire: salut\n\nbonjour").shownAsOriginal.excerpt == "bonjour")
    }

    @Test func anOldQuoteIsFoundAmongTheMessagesAtHandOrShownAsWritten() {
        let original = message("o", seq: 1, text: "Pause café ?")
        let quoted = message("q", seq: 2, author: "Claire", text: "> Théo: Pause café ?\n\nOui")
        let found = ChatReplies.shown(for: quoted, among: [original, quoted], members: [])
        #expect(found?.seq == "1" && found?.excerpt == "Pause café ?")
        let lost = ChatReplies.shown(
            for: quoted, among: [quoted], members: [ChatMember(id: "u9", username: "theo", displayName: "Théo")])
        #expect(lost?.seq == nil && lost?.authorId == "u9" && lost?.excerpt == "Pause café ?")
        // Only the original written before the quote, and not a deleted one.
        let later = message("o2", seq: 3, text: "Pause café ?")
        #expect(ChatReplies.shown(for: quoted, among: [quoted, later], members: [])?.seq == nil)
        #expect(ChatReplies.shown(for: quoted, among: [message("o", seq: 1, text: "", deleted: true), quoted], members: [])?.seq == nil)
        #expect(ChatReplies.shown(for: original, among: [original], members: []) == nil)
        // A reply from the server wins over the text, and a webhook or a deleted message has no old quote.
        let server = ChatReplyTo(id: "o", seq: "1", authorName: "Théo", excerpt: "now")
        var both = quoted
        both.replyTo = server
        #expect(ChatReplies.shown(for: both, among: [original, both], members: [])?.excerpt == "now")
        #expect(message("w", seq: 4, text: "> Théo: a\n\nb", webhook: true).legacyQuote == nil)
        #expect(message("x", seq: 5, text: "> Théo: a\n\nb", deleted: true).legacyQuote == nil)
        #expect(ChatReplies.shownText(of: quoted).text == "Oui")
        #expect(ChatReplies.shownText(of: both).text == quoted.text, "a real reply keeps its text whole")
    }

    @Test func aLongLineIsCutAsTheContractCountsIt() {
        // 100 letters and 20 emojis: 140 UTF-16 units, 120 characters. The older apps cut it after 120 units.
        let line = String(repeating: "x", count: 100) + String(repeating: "😀", count: 20)
        let quoted = String(repeating: "x", count: 100) + String(repeating: "😀", count: 10) + "…"
        #expect(ChatLegacyQuote(authorName: "Théo", excerpt: quoted, text: "", prefix: "").isQuoteOf(message("a", seq: 1, text: line)))
    }

    // MARK: Back from an old page

    @Test func theNewestPageComesBackWithWhatArrivedMeanwhile() {
        let page = [message("p1", seq: 90, text: "a"), message("p2", seq: 91, text: "after an edit")]
        let held = [
            message("old", seq: 50, text: "before the page"), message("p2", seq: 91, text: "b"), message("n", seq: 92, text: "new"),
        ]
        let joined = ChatThread.rejoined(page, held: held)
        #expect(joined.map(\.id) == ["p1", "p2", "n"])
        #expect(joined[1].text == "after an edit")
        #expect(ChatThread.rejoined([], held: held).count == 3 && ChatThread.rejoined(page, held: []) == page)
    }

    // MARK: Edit and delete of the original

    @Test func theQuoteOfAnEditOrDeleteUpdatesTheRepliesAtHand() {
        let old = ChatReplyTo(id: "o", seq: "1", authorName: "Théo", excerpt: "avant")
        let a = message("a", seq: 2, text: "r1", replyTo: old)
        let b = message("b", seq: 3, text: "r2", replyTo: ChatReplyTo(id: "z", seq: "9", authorName: "Z", excerpt: "autre"))
        let c = message("c", seq: 4, text: "pas une réponse")
        let edited = ChatReplyTo(id: "o", seq: "1", authorName: "Théo", excerpt: "après")
        let next = ChatReplies.applying(edited, to: [a, b, c])
        #expect(next[0].replyTo == edited && next[1] == b && next[2] == c)
        var deleted = edited
        deleted.excerpt = ""
        deleted.deleted = true
        #expect(ChatReplies.applying(deleted, to: next)[0].replyTo?.deleted == true)
    }

    @Test func theFramesOfAnEditAndADeleteCarryTheQuote() throws {
        let message = #"{"id":"o","seq":"1","conversationId":"c1","authorId":"u2","authorName":"Théo","text":"après","createdAt":"2026-12-17T09:30:00.000Z"}"#
        let quote = #"{"id":"o","seq":"1","authorId":"u2","authorName":"Théo","botId":null,"excerpt":"après","attachment":null,"deleted":false}"#
        let with = LiveEvent.parse(Data(#"{"type":"chat","kind":"edit","conversationId":"c1","message":\#(message),"quote":\#(quote)}"#.utf8))
        guard case .chat(.edit(let edited, let sent))? = with else { Issue.record("not an edit: \(String(describing: with))"); return }
        #expect(edited.id == "o" && sent?.excerpt == "après")
        let without = LiveEvent.parse(Data(#"{"type":"chat","kind":"delete","conversationId":"c1","message":\#(message)}"#.utf8))
        guard case .chat(.delete(_, let none))? = without else { Issue.record("not a delete"); return }
        #expect(none == nil)
    }
}
