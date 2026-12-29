import Foundation

/// The lengths of an email that follow the height of its window (`vh` and its variants, `vmax`). The app's window is as tall as
/// the email: an email that is as tall as its window and a little more would grow both without end, until iOS stops the app.
public enum WindowHeightUnits {
    /// The height, in CSS pixels, an email is laid out for.
    public static let windowHeight = 700.0

    /// `html` with those lengths in pixels, in its style sheets and its `style` attributes; its text is left alone.
    public static func fixed(inHTML html: String) -> String {
        guard mayHold(html) else { return html }
        return replace(styles, in: html) { fixed(inCSS: $0) }
    }

    public static func fixed(inCSS css: String) -> String {
        guard mayHold(css) else { return css }
        return replace(length, in: css) { found in
            guard let value = Double(found.prefix { !$0.isLetter }) else { return found }
            return String(format: "%.2fpx", locale: Locale(identifier: "en_US_POSIX"), value / 100 * windowHeight)
        }
    }

    private static func mayHold(_ text: String) -> Bool {
        text.range(of: "vh", options: .caseInsensitive) != nil || text.range(of: "vmax", options: .caseInsensitive) != nil
            || text.range(of: "vb", options: .caseInsensitive) != nil
    }

    private static let styles = try? NSRegularExpression(
        pattern: #"<style\b[^>]*>.*?</style>|\bstyle\s*=\s*(?:"[^"]*"|'[^']*')"#, options: [.caseInsensitive, .dotMatchesLineSeparators])
    private static let length = try? NSRegularExpression(
        pattern: #"(?<![\w.#-])[-+]?(?:\d+\.?\d*|\.\d+)(?:[sld]?vh|[sld]?vb|[sld]?vmax)\b"#, options: .caseInsensitive)

    private static func replace(_ pattern: NSRegularExpression?, in text: String, with change: (String) -> String) -> String {
        guard let pattern else { return text }
        let source = text as NSString
        var out = ""
        var last = 0
        for match in pattern.matches(in: text, range: NSRange(location: 0, length: source.length)) {
            out += source.substring(with: NSRange(location: last, length: match.range.location - last))
            out += change(source.substring(with: match.range))
            last = NSMaxRange(match.range)
        }
        return out + source.substring(from: last)
    }
}
