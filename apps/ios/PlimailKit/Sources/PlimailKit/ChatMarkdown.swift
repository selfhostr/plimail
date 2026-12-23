import Foundation

// The Markdown of the posts of a posts channel (specs/api/chat.md#posts-channels), a port of the web's parser
// (packages/contract/src/chatMarkdown.ts): headings, bold, italic, strike, inline code, code blocks, lists, quotes, links,
// rules and line breaks. Pure: the views draw what `ChatMarkdown.blocks` finds. Raw HTML is text; a link is kept only when
// it is http, https or mailto. Bounded: the nesting stops at `maxDepth`, a text longer than `maxLength` is not parsed, and
// the inline marks give up after `maxSteps` scanned characters, so that no text can make the phone work for long.

public indirect enum MarkdownInline: Equatable, Sendable {
    case text(String)
    case code(String)
    case lineBreak
    case strong([MarkdownInline])
    case emphasis([MarkdownInline])
    case strike([MarkdownInline])
    case link(href: String, children: [MarkdownInline])
}

public indirect enum MarkdownBlock: Equatable, Sendable {
    case paragraph([MarkdownInline])
    case heading(level: Int, [MarkdownInline])
    case code(text: String, lang: String)
    case quote([MarkdownBlock])
    case list(ordered: Bool, items: [[MarkdownBlock]])
    case rule
}

public enum ChatMarkdown {
    public static let maxDepth = 6
    /// A post is at most 4000 characters: anything beyond this is not a post, and is shown as one paragraph of text.
    public static let maxLength = 20_000
    /// The inline marks look for their closing mark by scanning: this bounds all the scanning of one text.
    public static let maxSteps = 400_000

    typealias U = Unicode.Scalar

    // MARK: Links

    /// The link when `url` is an absolute http, https or mailto one; nil for anything else.
    public static func safeHref(_ url: String) -> String? {
        let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 2000 else { return nil }
        // The scheme is read by hand: nothing but letters, digits, + - . may stand before the colon.
        guard let colon = trimmed.firstIndex(of: ":") else { return nil }
        let scheme = trimmed[..<colon].lowercased()
        guard ["http", "https", "mailto"].contains(scheme),
            scheme.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || "+-.".contains($0)) })
        else { return nil }
        guard let parsed = URL(string: trimmed), parsed.scheme?.lowercased() == scheme else { return nil }
        if scheme != "mailto" {
            guard trimmed[trimmed.index(after: colon)...].hasPrefix("//"), let host = parsed.host, !host.isEmpty else { return nil }
        }
        return parsed.absoluteString
    }

    // MARK: Characters

    private static func isAlnum(_ c: U?) -> Bool {
        guard let c else { return false }
        switch c.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter, .decimalNumber,
            .letterNumber, .otherNumber:
            return true
        default: return false
        }
    }

    /// JavaScript's `\s` (and "nothing", which closes a mark too).
    private static func isSpace(_ c: U?) -> Bool {
        guard let c else { return true }
        return c.properties.isWhitespace || c.value == 0xFEFF
    }

    private static func string(_ t: ArraySlice<U>) -> String {
        var view = String.UnicodeScalarView()
        view.append(contentsOf: t)
        return String(view)
    }

    private static func indexOf(_ t: [U], _ mark: [U], from: Int) -> Int? {
        guard !mark.isEmpty, t.count >= mark.count else { return nil }
        var i = max(0, from)
        let last = t.count - mark.count
        while i <= last {
            if t[i] == mark[0] {
                var k = 1
                while k < mark.count, t[i + k] == mark[k] { k += 1 }
                if k == mark.count { return i }
            }
            i += 1
        }
        return nil
    }

    // MARK: Inline

    private struct Budget { var steps = ChatMarkdown.maxSteps }

    /// The index of the closing run `mark` after `from` that follows a non-space and is not escaped, or -1.
    private static func closing(_ t: [U], _ mark: [U], from: Int, _ budget: inout Budget) -> Int {
        var i = from
        while i < t.count {
            guard let at = indexOf(t, mark, from: i) else {
                budget.steps -= t.count - i
                return -1
            }
            budget.steps -= at - i + 1
            if budget.steps <= 0 { return -1 }
            if at > from, t[at - 1] != "\\", !isSpace(t[at - 1]) {
                // A longer run closes with its last characters: skip into it for a single mark.
                if mark.count == 1, at + 1 < t.count, t[at + 1] == mark[0] {
                    i = at + 2
                    continue
                }
                var end = at
                if mark.count == 2 { while end + 2 < t.count, t[end + 2] == mark[0] { end += 1 } }
                return end
            }
            i = at + 1
        }
        return -1
    }

    private static let trailingPunctuation: Set<U> = ["." , ",", ";", ":", "!", "?", "'", "\"", ")", "]"]
    private static let escapable: Set<U> = ["\\", "`", "*", "_", "{", "}", "[", "]", "(", ")", "#", "+", "-", ".", "!", "~", ">", "|"]

    public static func inlines(_ text: String) -> [MarkdownInline] {
        var budget = Budget()
        return parseInline(Array(text.unicodeScalars), depth: 0, &budget)
    }

    private static func parseInline(_ t: [U], depth: Int, _ budget: inout Budget) -> [MarkdownInline] {
        var out: [MarkdownInline] = []
        var buf = String.UnicodeScalarView()
        func flush() {
            if !buf.isEmpty { out.append(.text(String(buf))) }
            buf = String.UnicodeScalarView()
        }
        func at(_ j: Int) -> U? { j >= 0 && j < t.count ? t[j] : nil }
        var i = 0
        while i < t.count {
            budget.steps -= 1
            // Out of budget: what is left is text, with no mark read.
            if budget.steps <= 0 {
                buf.append(contentsOf: t[i...])
                break
            }
            let ch = t[i]
            if ch == "\\", let next = at(i + 1), escapable.contains(next) {
                buf.append(next)
                i += 2
                continue
            }
            if ch == "\n" {
                flush()
                out.append(.lineBreak)
                i += 1
                continue
            }
            if ch == "`" {
                var n = 1
                while at(i + n) == "`" { n += 1 }
                let mark = [U](repeating: "`", count: n)
                if let end = indexOf(t, mark, from: i + n), end > i + n {
                    flush()
                    var code = Array(t[(i + n)..<end])
                    // One space of padding on each side is not part of the code.
                    if code.count >= 2, code.first == " ", code.last == " " { code = Array(code.dropFirst().dropLast()) }
                    out.append(.code(string(code[...])))
                    budget.steps -= end - i
                    i = end + n
                    continue
                }
                buf.append(contentsOf: mark)
                i += n
                continue
            }
            if depth < maxDepth {
                var pair: [U]?
                if ch == "*", at(i + 1) == "*" { pair = ["*", "*"] } else if ch == "~", at(i + 1) == "~" { pair = ["~", "~"] }
                if let pair, !isSpace(at(i + 2)) {
                    let end = closing(t, pair, from: i + 2, &budget)
                    if end > 0 {
                        flush()
                        let children = parseInline(Array(t[(i + 2)..<end]), depth: depth + 1, &budget)
                        out.append(pair[0] == "*" ? .strong(children) : .strike(children))
                        i = end + 2
                        continue
                    }
                }
                if ch == "*" || ch == "_", at(i + 1) != ch, !isSpace(at(i + 1)) {
                    let word = ch == "_" && isAlnum(at(i - 1))
                    let end = word ? -1 : closing(t, [ch], from: i + 1, &budget)
                    if end > 0, !(ch == "_" && isAlnum(at(end + 1))) {
                        flush()
                        out.append(.emphasis(parseInline(Array(t[(i + 1)..<end]), depth: depth + 1, &budget)))
                        i = end + 1
                        continue
                    }
                }
                if ch == "[", let link = matchLink(t, at: i) {
                    flush()
                    let label = link.label.isEmpty ? link.url : link.label
                    if let href = safeHref(string(link.url[...])) {
                        let children = parseInline(Array(link.label.isEmpty ? link.url : link.label), depth: depth + 1, &budget)
                        out.append(.link(href: href, children: children))
                    } else {
                        // An unsafe link shows its label as text: nothing to tap.
                        out.append(.text(string(label[...])))
                    }
                    i += link.length
                    continue
                }
            }
            if ch == "h" || ch == "H", !isAlnum(at(i - 1)), let raw = matchAutolink(t, at: i) {
                var url = raw
                while let last = url.last, trailingPunctuation.contains(last) { url.removeLast() }
                if let href = safeHref(string(url[...])) {
                    flush()
                    out.append(.link(href: href, children: [.text(string(url[...]))]))
                    i += url.count
                    continue
                }
            }
            buf.append(ch)
            i += 1
        }
        flush()
        return out
    }

    /// `[label](url)` at `i`: the label has no `]` nor line break, the url no space and at most one level of parentheses.
    private static func matchLink(_ t: [U], at i: Int) -> (label: [U], url: [U], length: Int)? {
        var j = i + 1
        while j < t.count, t[j] != "]", t[j] != "\n" { j += 1 }
        guard j < t.count, t[j] == "]", j + 1 < t.count, t[j + 1] == "(" else { return nil }
        func plain(_ c: U) -> Bool { c != "(" && c != ")" && !isSpace(c) }
        var k = j + 2
        while k < t.count, plain(t[k]) { k += 1 }
        while k < t.count, t[k] == "(" {
            var m = k + 1
            while m < t.count, plain(t[m]) { m += 1 }
            guard m < t.count, t[m] == ")" else { return nil }
            k = m + 1
            while k < t.count, plain(t[k]) { k += 1 }
        }
        guard k < t.count, t[k] == ")" else { return nil }
        return (Array(t[(i + 1)..<j]), Array(t[(j + 2)..<k]), k + 1 - i)
    }

    /// `http://` or `https://` at `i` (any case), then everything up to a space, `<` or `>`.
    private static func matchAutolink(_ t: [U], at i: Int) -> [U]? {
        func lower(_ j: Int) -> U? {
            guard j < t.count else { return nil }
            let c = t[j]
            return (c.value >= 65 && c.value <= 90) ? U(c.value + 32) : c
        }
        var k = i
        for expected in ["h", "t", "t", "p"] as [U] {
            guard lower(k) == expected else { return nil }
            k += 1
        }
        if lower(k) == "s" { k += 1 }
        for expected in [":", "/", "/"] as [U] {
            guard k < t.count, t[k] == expected else { return nil }
            k += 1
        }
        let start = k
        while k < t.count, !isSpace(t[k]), t[k] != "<", t[k] != ">" { k += 1 }
        return k > start ? Array(t[i..<k]) : nil
    }

    // MARK: Blocks

    public static func blocks(_ text: String) -> [MarkdownBlock] {
        let scalars = Array(text.unicodeScalars)
        guard scalars.count <= maxLength else { return [.paragraph([.text(text)])] }
        var budget = Budget()
        return parseBlocks(text, depth: 0, &budget)
    }

    private static func isBlank(_ c: U) -> Bool { c == " " || c == "\t" }

    /// How many leading spaces (at most three) a block line may have, nil when it has four or more.
    private static func indent(_ l: [U]) -> Int? {
        var n = 0
        while n < l.count, l[n] == " " { n += 1 }
        return n <= 3 ? n : nil
    }

    private static func trimmed(_ l: [U]) -> [U] {
        var a = 0
        var b = l.count
        while a < b, isSpace(l[a]) { a += 1 }
        while b > a, isSpace(l[b - 1]) { b -= 1 }
        return Array(l[a..<b])
    }

    /// A fence: three or more backticks or tildes, then a language, and no backtick after them.
    private static func fence(_ l: [U]) -> (mark: [U], lang: String)? {
        guard let n = indent(l), n < l.count, l[n] == "`" || l[n] == "~" else { return nil }
        var k = n
        while k < l.count, l[k] == l[n] { k += 1 }
        guard k - n >= 3 else { return nil }
        let rest = l[k...]
        guard !rest.contains("`") else { return nil }
        let words = rest.drop(while: { isSpace($0) })
        return (Array(l[n..<k]), string(words.prefix(while: { !isSpace($0) })))
    }

    private static func heading(_ l: [U]) -> (level: Int, text: [U])? {
        guard let n = indent(l), n < l.count, l[n] == "#" else { return nil }
        var k = n
        while k < l.count, l[k] == "#" { k += 1 }
        let level = k - n
        guard level <= 6, k < l.count, isBlank(l[k]) else { return nil }
        // R: what follows the hashes, without its trailing blanks.
        var r = Array(l[k...])
        while let last = r.last, isBlank(last) { r.removeLast() }
        var lead = 0
        while lead < r.count, isBlank(r[lead]) { lead += 1 }
        // An optional closing run of hashes, set off by a blank.
        var hashStart = r.count
        while hashStart > 0, r[hashStart - 1] == "#" { hashStart -= 1 }
        if hashStart < r.count, hashStart > 0, isBlank(r[hashStart - 1]) {
            var wsStart = hashStart
            while wsStart > 0, isBlank(r[wsStart - 1]) { wsStart -= 1 }
            if wsStart == 0 {
                // Only blanks before the hashes: the heading is empty if one blank is left for the opening one.
                if hashStart >= 2 { return (level, []) }
            } else {
                return (level, Array(r[lead..<wsStart]))
            }
        }
        return (level, Array(r[min(lead, r.count)...]))
    }

    private static func isRule(_ l: [U]) -> Bool {
        guard let n = indent(l), n < l.count, l[n] == "-" || l[n] == "*" || l[n] == "_" else { return false }
        var count = 0
        for c in l[n...] {
            if c == l[n] { count += 1 } else if !isBlank(c) { return false }
        }
        return count >= 3
    }

    private static func quoteLine(_ l: [U]) -> [U]? {
        guard let n = indent(l), n < l.count, l[n] == ">" else { return nil }
        var k = n + 1
        if k < l.count, isBlank(l[k]) { k += 1 }
        return Array(l[k...])
    }

    private static func bullet(_ l: [U]) -> [U]? {
        guard let n = indent(l), n < l.count, l[n] == "-" || l[n] == "*" || l[n] == "+" else { return nil }
        var k = n + 1
        guard k < l.count, isBlank(l[k]) else { return nil }
        while k < l.count, isBlank(l[k]) { k += 1 }
        return Array(l[k...])
    }

    private static func numbered(_ l: [U]) -> [U]? {
        guard let n = indent(l) else { return nil }
        var k = n
        while k < l.count, l[k].value >= 48, l[k].value <= 57 { k += 1 }
        guard k - n >= 1, k - n <= 9, k < l.count, l[k] == "." || l[k] == ")" else { return nil }
        k += 1
        guard k < l.count, isBlank(l[k]) else { return nil }
        while k < l.count, isBlank(l[k]) { k += 1 }
        return Array(l[k...])
    }

    /// Indented under a list item: two or more spaces (or one tab), then something that is not blank.
    private static func indented(_ l: [U]?) -> Bool {
        guard let l, let first = l.first else { return false }
        if first == "\t" { return l.count > 1 && !isSpace(l[1]) }
        var k = 0
        while k < l.count, l[k] == " " { k += 1 }
        return k >= 2 && k < l.count && !isSpace(l[k])
    }

    private static func unindent(_ l: [U]) -> [U] {
        if l.first == "\t" { return Array(l.dropFirst()) }
        var k = 0
        while k < l.count, l[k] == " ", k < 4 { k += 1 }
        return k >= 2 ? Array(l[k...]) : l
    }

    private static func parseBlocks(_ text: String, depth: Int, _ budget: inout Budget) -> [MarkdownBlock] {
        let normalized = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        let lines = normalized.split(separator: "\n", omittingEmptySubsequences: false).map { Array($0.unicodeScalars) }
        var blocks: [MarkdownBlock] = []
        var para: [[U]] = []
        func endPara() {
            if !para.isEmpty {
                var joined: [U] = []
                for (n, line) in para.enumerated() {
                    if n > 0 { joined.append("\n") }
                    joined.append(contentsOf: line)
                }
                blocks.append(.paragraph(parseInline(trimmed(joined), depth: 0, &budget)))
            }
            para = []
        }
        var i = 0
        while i < lines.count {
            let line = lines[i]
            if let f = fence(line) {
                endPara()
                var body: [String] = []
                i += 1
                while i < lines.count, !trimmed(lines[i]).starts(with: f.mark) {
                    body.append(string(lines[i][...]))
                    i += 1
                }
                i += 1
                blocks.append(.code(text: body.joined(separator: "\n"), lang: f.lang))
                continue
            }
            if trimmed(line).isEmpty {
                endPara()
                i += 1
                continue
            }
            if let h = heading(line) {
                endPara()
                blocks.append(.heading(level: h.level, parseInline(h.text, depth: 0, &budget)))
                i += 1
                continue
            }
            if isRule(line) {
                endPara()
                blocks.append(.rule)
                i += 1
                continue
            }
            if quoteLine(line) != nil {
                endPara()
                var inner: [String] = []
                while i < lines.count, let q = quoteLine(lines[i]) {
                    inner.append(string(q[...]))
                    i += 1
                }
                blocks.append(.quote(depth < maxDepth ? parseBlocks(inner.joined(separator: "\n"), depth: depth + 1, &budget) : []))
                continue
            }
            if bullet(line) != nil || numbered(line) != nil {
                endPara()
                let ordered = numbered(line) != nil && bullet(line) == nil
                var items: [[MarkdownBlock]] = []
                while i < lines.count {
                    let cur = lines[i]
                    guard let first = ordered ? numbered(cur) : bullet(cur) else { break }
                    var own: [String] = [string(first[...])]
                    i += 1
                    // Lines indented under the item (a nested list, a continuation) belong to it.
                    while i < lines.count {
                        let next = lines[i]
                        if indented(next) {
                            own.append(string(unindent(next)[...]))
                        } else if trimmed(next).isEmpty, indented(i + 1 < lines.count ? lines[i + 1] : nil) {
                            own.append("")
                        } else {
                            break
                        }
                        i += 1
                    }
                    items.append(depth < maxDepth ? parseBlocks(own.joined(separator: "\n"), depth: depth + 1, &budget) : [])
                }
                blocks.append(.list(ordered: ordered, items: items))
                continue
            }
            para.append(line)
            i += 1
        }
        endPara()
        return blocks
    }

    // MARK: Plain text

    private static func inlineText(_ nodes: [MarkdownInline]) -> String {
        nodes.map { node -> String in
            switch node {
            case .lineBreak: " "
            case .text(let s), .code(let s): s
            case .strong(let c), .emphasis(let c), .strike(let c), .link(_, let c): inlineText(c)
            }
        }.joined()
    }

    private static func blockText(_ block: MarkdownBlock) -> String {
        switch block {
        case .paragraph(let c), .heading(_, let c): inlineText(c)
        case .code(let text, _): text
        case .quote(let children): children.map(blockText).joined(separator: " ")
        case .list(_, let items): items.map { $0.map(blockText).joined(separator: " ") }.joined(separator: " ")
        case .rule: ""
        }
    }

    /// The text on one line without its marks: a link is its words, a list its items, a rule nothing.
    public static func plainText(_ markdown: String) -> String {
        blocks(markdown).map(blockText).joined(separator: " ")
            .split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }
}
