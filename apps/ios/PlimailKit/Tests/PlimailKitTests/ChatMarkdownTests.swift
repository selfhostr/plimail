import Foundation
import Testing

@testable import PlimailKit

// The web's cases (packages/contract/src/chatMarkdown.test.ts, apps/web/src/screens/chat/markdown.test.tsx), on the tree.
@Suite struct ChatMarkdownTests {
    private func blocks(_ text: String) -> [MarkdownBlock] { ChatMarkdown.blocks(text) }
    private func inlines(_ text: String) -> [MarkdownInline] { ChatMarkdown.inlines(text) }

    @Test(arguments: [
        ("**Failles exploitées** sur le _périmètre_ - PHP", "Failles exploitées sur le périmètre - PHP"),
        ("voir [exemple.com](https://exemple.com/a_(b)) et `npm i`", "voir exemple.com et npm i"),
        ("[**gras**](https://exemple.com) ~~vieux~~ ***les deux***", "gras vieux les deux"),
        ("# Titre\n\nTexte\nsuite", "Titre Texte suite"),
        ("- un\n- deux\n  - trois\n\n1. quatre", "un deux trois quatre"),
        ("> cité **fort**\n\n---\n\nréponse", "cité fort réponse"),
        ("```js\nconst a = 1;\n```", "const a = 1;"),
        ("[piège](javascript:alert(1))", "piège"),
    ])
    func plainTextTakesTheMarksOff(text: String, plain: String) {
        #expect(ChatMarkdown.plainText(text) == plain)
    }

    @Test func whatIsNoMarkStaysAsWritten() {
        for text in ["2 * 3 * 4", "snake_case_name", "C# et **", "#support"] {
            #expect(ChatMarkdown.plainText(text) == text)
        }
        #expect(ChatMarkdown.plainText("  \n ") == "")
    }

    // Blocks
    @Test func headingsRulesAndParagraphsWithLineBreaks() {
        let b = blocks("# One\n## Two\n###### Six\n\nline a\nline b\n\n---")
        #expect(b == [
            .heading(level: 1, [.text("One")]), .heading(level: 2, [.text("Two")]), .heading(level: 6, [.text("Six")]),
            .paragraph([.text("line a"), .lineBreak, .text("line b")]), .rule,
        ])
    }

    @Test func aHashesLineNeedsABlankAndStopsAtSix() {
        #expect(blocks("####### seven") == [.paragraph([.text("####### seven")])])
        #expect(blocks("#nospace") == [.paragraph([.text("#nospace")])])
        #expect(blocks("## Titre ##") == [.heading(level: 2, [.text("Titre")])])
        #expect(blocks("# C#") == [.heading(level: 1, [.text("C#")])])
        #expect(blocks("# #") == [.heading(level: 1, [.text("#")])])
    }

    @Test func codeBlocksAreVerbatim() {
        let b = blocks("```ts\nconst a = **b**; <b>x</b>\n  indented\n```\nafter")
        #expect(b == [.code(text: "const a = **b**; <b>x</b>\n  indented", lang: "ts"), .paragraph([.text("after")])])
        #expect(blocks("~~~\n```\n~~~") == [.code(text: "```", lang: "")])
    }

    @Test func anUnclosedFenceRunsToTheEnd() {
        #expect(blocks("```\na\nb") == [.code(text: "a\nb", lang: "")])
    }

    @Test func listsOrderedAndNested() {
        let b = blocks("- a\n- b\n  - b1\n  - b2\n- c\n\n1. one\n2. two")
        guard case .list(let ordered, let items) = b[0], case .list(let ordered2, let items2) = b[1] else {
            Issue.record("two lists expected: \(b)")
            return
        }
        #expect(!ordered && items.count == 3)
        #expect(items[1] == [.paragraph([.text("b")]), .list(ordered: false, items: [[.paragraph([.text("b1")])], [.paragraph([.text("b2")])]])])
        #expect(ordered2 && items2 == [[.paragraph([.text("one")])], [.paragraph([.text("two")])]])
    }

    @Test func quotesHoldMarkdown() {
        let b = blocks("> quoted **bold**\n> second\n\nout")
        #expect(b == [
            .quote([.paragraph([.text("quoted "), .strong([.text("bold")]), .lineBreak, .text("second")])]),
            .paragraph([.text("out")]),
        ])
    }

    @Test func aRuleIsThreeMarksWithBlanksBetween() {
        for rule in ["---", "***", "___", "- - -", "  * * *"] { #expect(blocks(rule) == [.rule], "\(rule)") }
        #expect(blocks("--") == [.paragraph([.text("--")])])
    }

    // Inline
    @Test func boldItalicStrikeAndCode() {
        #expect(inlines("**b** *i* _j_ ~~s~~ `c * d`") == [
            .strong([.text("b")]), .text(" "), .emphasis([.text("i")]), .text(" "), .emphasis([.text("j")]), .text(" "),
            .strike([.text("s")]), .text(" "), .code("c * d"),
        ])
    }

    @Test func nestsEscapesAndLeavesLooseMarksAlone() {
        #expect(inlines("**bold *and italic***") == [.strong([.text("bold "), .emphasis([.text("and italic")])])])
        #expect(inlines("\\*not italic\\*") == [.text("*not italic*")])
        #expect(inlines("2 * 3 * 4 and snake_case_name") == [.text("2 * 3 * 4 and snake_case_name")])
    }

    @Test func codeKeepsItsMarksAndOnePaddingSpace() {
        #expect(inlines("`` a`b ``") == [.code("a`b")])
        #expect(inlines("`<b>x</b>`") == [.code("<b>x</b>")])
        #expect(inlines("`unclosed") == [.text("`unclosed")])
    }

    @Test func linksAreHttpHttpsAndMailtoOnly() {
        let l = inlines("[site](https://example.com/a?b=1) [mail](mailto:a@b.ch) see http://example.org/x.")
        #expect(l == [
            .link(href: "https://example.com/a?b=1", children: [.text("site")]), .text(" "),
            .link(href: "mailto:a@b.ch", children: [.text("mail")]), .text(" see "),
            .link(href: "http://example.org/x", children: [.text("http://example.org/x")]), .text("."),
        ])
        #expect(inlines("[x](https://e.ch/a_(b))") == [.link(href: "https://e.ch/a_(b)", children: [.text("x")])])
        // An empty label is the address (which is itself found as a link, as on the web).
        let bare = inlines("[](https://e.ch)")
        guard case .link(let href, _)? = bare.first else {
            Issue.record("a link expected: \(bare)")
            return
        }
        #expect(href.hasPrefix("https://e.ch"))
    }

    @Test(arguments: [
        "javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)",
        "data:text/html,<script>alert(1)</script>", "vbscript:msgbox(1)", "file:///etc/passwd", "//evil.example/x",
        "/relative", "#frag", "", "http:", "https://",
    ])
    func unsafeLinksAreRefused(url: String) {
        #expect(ChatMarkdown.safeHref(url) == nil)
        let tree = inlines("[click me](\(url.filter { !$0.isWhitespace }))")
        #expect(!tree.contains { if case .link = $0 { true } else { false } })
    }

    @Test func rawHTMLStaysText() {
        let attack = "<script>window.x=1</script><img src=x onerror=alert(1)><a href=\"javascript:alert(1)\">y</a><iframe src=\"//e\"></iframe>"
        #expect(inlines(attack) == [.text(attack)])
        #expect(blocks(attack) == [.paragraph([.text(attack)])])
        #expect(ChatMarkdown.plainText("# <b>h</b>\n\n> <u>q</u>\n\n- <i>l</i>\n\n[<s>t</s>](https://e.ch)\n\n`<em>c</em>`")
            == "<b>h</b> <u>q</u> <i>l</i> <s>t</s> <em>c</em>")
    }

    @Test func aLinkTargetCannotBreakOut() {
        let l = inlines("[x](https://e.ch/\"onmouseover=\"alert(1))")
        guard case .link(let href, _)? = l.first else {
            Issue.record("a link expected: \(l)")
            return
        }
        #expect(href.hasPrefix("https://e.ch/") && !href.contains("\""))
    }

    // Hostile input: bounded in time and depth.
    @Test func pathologicalInputIsFast() {
        let start = Date()
        _ = blocks(String(repeating: "*a ", count: 2000) + "\n" + String(repeating: "[x](", count: 1000) + "\n"
            + String(repeating: "> ", count: 500) + "x\n" + String(repeating: "- ", count: 500) + "y")
        _ = inlines(String(repeating: "**", count: 2000) + String(repeating: "`", count: 2000))
        _ = inlines(String(repeating: "_a*", count: 6000))
        _ = inlines(String(repeating: "[a](b(", count: 3000))
        _ = blocks(String(repeating: "*", count: 19_000))
        #expect(Date().timeIntervalSince(start) < 3)
    }

    @Test func nestingStopsAtTheDepthBound() {
        let deepQuote = String(repeating: "> ", count: 50) + "x"
        var depth = 0
        var node = blocks(deepQuote)
        while case .quote(let inner)? = node.first {
            depth += 1
            node = inner
        }
        #expect(depth <= ChatMarkdown.maxDepth + 1)
        let deepList = (0..<40).map { String(repeating: "  ", count: $0) + "- x" }.joined(separator: "\n")
        _ = blocks(deepList)
        let deepEmphasis = String(repeating: "*a ", count: 40) + String(repeating: "*", count: 40)
        _ = inlines(deepEmphasis)
    }

    @Test func aTextBeyondTheLimitIsOneParagraphOfText() {
        let long = String(repeating: "**a** ", count: 5000)
        #expect(long.count > ChatMarkdown.maxLength)
        #expect(blocks(long) == [.paragraph([.text(long)])])
    }

    @Test func windowsLineEndingsAreLineEndings() {
        #expect(blocks("a\r\nb") == [.paragraph([.text("a"), .lineBreak, .text("b")])])
    }

    #if canImport(Darwin)
    @Test func oneParagraphIsOneAttributedStringWithItsIntentsAndLinks() {
        let text = ChatMarkdown.attributed(inlines("a **b *c*** `d` ~~e~~ [f](https://e.ch)\ng"))
        #expect(String(text.characters) == "a b c d e f\ng")
        var intents: [String: InlinePresentationIntent] = [:]
        var links: [String: URL] = [:]
        for run in text.runs {
            let words = String(text[run.range].characters)
            if let intent = run.inlinePresentationIntent { intents[words] = intent }
            if let url = run.link { links[words] = url }
        }
        #expect(intents["b "]?.contains(.stronglyEmphasized) == true)
        #expect(intents["c"]?.isSuperset(of: [.stronglyEmphasized, .emphasized]) == true)
        #expect(intents["d"]?.contains(.code) == true && intents["e"]?.contains(.strikethrough) == true)
        #expect(links["f"] == URL(string: "https://e.ch"))
        #expect(ChatMarkdown.spoken(inlines("**a** [b](https://e.ch)")) == "a b")
    }
    #endif
}
