import Foundation

// Apple's Foundation only: the Linux toolchain has no `InlinePresentationIntent`, so the Linux tests cover the tree, not this.
#if canImport(Darwin)
/// The address of a link that is not opened before the user has read where it goes: the screen's `openURL` gets it.
public enum MarkdownLink {
    static let scheme = "plimail-link"

    static func asking(_ href: String) -> URL? {
        var parts = URLComponents()
        parts.scheme = scheme
        parts.host = "ask"
        parts.queryItems = [URLQueryItem(name: "to", value: href)]
        return parts.url
    }

    /// The real address behind a URL made by `asking`, nil for any other URL.
    public static func asked(_ url: URL) -> URL? {
        guard url.scheme == scheme, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
            let href = parts.queryItems?.first(where: { $0.name == "to" })?.value
        else { return nil }
        return URL(string: href)
    }
}

extension ChatMarkdown {
    /// The inline runs of one paragraph or heading as one `AttributedString`, so that the text wraps as a whole and can be
    /// selected: bold, italic, strike and code are presentation intents (SwiftUI draws them), a link carries its URL. A line break is a line break of the text.
    public static func attributed(_ nodes: [MarkdownInline]) -> AttributedString {
        attributed(nodes, intent: [])
    }

    private static func attributed(_ nodes: [MarkdownInline], intent: InlinePresentationIntent) -> AttributedString {
        var result = AttributedString()
        for node in nodes {
            switch node {
            case .text(let text):
                var run = AttributedString(text)
                if !intent.isEmpty { run.inlinePresentationIntent = intent }
                result.append(run)
            case .code(let text):
                var run = AttributedString(text)
                run.inlinePresentationIntent = intent.union(.code)
                result.append(run)
            case .lineBreak:
                result.append(AttributedString("\n"))
            case .strong(let children):
                result.append(attributed(children, intent: intent.union(.stronglyEmphasized)))
            case .emphasis(let children):
                result.append(attributed(children, intent: intent.union(.emphasized)))
            case .strike(let children):
                result.append(attributed(children, intent: intent.union(.strikethrough)))
            case .link(let href, let children):
                var run = attributed(children, intent: intent)
                // The href was checked by `safeHref`; a URL that still does not parse is just text.
                if let url = URL(string: href) {
                    // One whose text shows another address is opened by the app, which says first where it goes.
                    run.link = LinkLabel.otherPlace(label: String(run.characters), href: href) == nil ? url : MarkdownLink.asking(href) ?? url
                }
                result.append(run)
            }
        }
        return result
    }

    /// The inline runs as the screen reader should read them: the words, no marks.
    public static func spoken(_ nodes: [MarkdownInline]) -> String { String(attributed(nodes).characters) }
}
#endif
