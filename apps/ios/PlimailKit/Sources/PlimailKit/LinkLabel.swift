import Foundation

/// A link whose text shows another address than the one it opens (`[https://mail.example.org](https://evil.example)`).
/// An ordinary text (« le compte rendu ») promises nothing and opens at once.
public enum LinkLabel {
    /// Where the link really goes, when its text names another place; nil when it opens as it reads.
    public static func otherPlace(label: String, href: String) -> String? {
        guard let target = URL(string: href) else { return nil }
        let shown = clean(label)
        guard !shown.isEmpty, !same(shown, clean(href)) else { return nil }
        if target.scheme?.lowercased() == "mailto" {
            let address = clean(href.dropFirst("mailto:".count).split(separator: "?").first.map(String.init) ?? "")
            guard !address.isEmpty, shown != address else { return nil }
            return places(in: shown).isEmpty ? nil : address
        }
        guard let host = target.host()?.lowercased(), !host.isEmpty else { return nil }
        return places(in: shown).contains { !covers($0, host: host) } ? host : nil
    }

    /// « rapport.zip », « Node.js »: a file or a product, written alone, not a site.
    private static let files: Set<String> = [
        "zip", "js", "ts", "css", "xml", "yml", "yaml", "mov", "mp3", "mp4", "webp", "svg", "eml", "pdf", "txt", "csv", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "html", "htm", "png", "jpg", "jpeg", "gif", "ics", "json", "log",
    ]

    /// The names of sites a text shows: `example.org`, the host of an address, both sides of an `@`.
    static func places(in text: String) -> [String] {
        text.split(whereSeparator: \.isWhitespace).flatMap { word -> [String] in
            var word = Substring(word)
            let isAddress = word.contains("://") || word.contains("@") || word.contains("/")
            if let scheme = word.range(of: "://") { word = word[scheme.upperBound...] }
            word = word.prefix { !"/?#\\".contains($0) }
            let names = word.split(separator: "@").map { part in
                String(part.prefix { $0 != ":" }).trimmingCharacters(in: CharacterSet(charactersIn: ".,;:!()[]<>\"'«»…"))
            }
            return names.filter { name in
                let labels = name.split(separator: ".")
                return isAddress || labels.count != 2 || !files.contains(String(labels[1]))
            }
        }
        .filter { name in
            let labels = name.split(separator: ".", omittingEmptySubsequences: false)
            guard labels.count > 1, labels.allSatisfy({ !$0.isEmpty }), let last = labels.last else { return false }
            // A price or a version number (« 12.50 », « v0.1.36 ») is no site; an IP address is.
            let isIP = labels.count == 4 && labels.allSatisfy { UInt8($0) != nil }
            return isIP || (last.count > 1 && last.allSatisfy { $0.isLetter || $0 == "-" })
        }
    }

    /// The host is the place shown, or one of its subdomains; `www.` counts for nothing.
    private static func covers(_ shown: String, host: String) -> Bool {
        let bare = { (name: String) in name.hasPrefix("www.") ? String(name.dropFirst(4)) : name }
        let place = bare(shown)
        return bare(host) == place || host.hasSuffix("." + place)
    }

    private static func same(_ a: String, _ b: String) -> Bool {
        let bare = { (text: String) in text.hasSuffix("/") ? String(text.dropLast()) : text }
        return bare(a) == bare(b)
    }

    /// Lower case, without what does not show, the full stops and letters of other widths as a browser reads them.
    private static func clean(_ text: String) -> String {
        FileNames.visible(text).precomposedStringWithCompatibilityMapping.replacingOccurrences(of: "\u{3002}", with: ".").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }
}

/// The names of the files other people send.
public enum FileNames {
    /// Without control characters nor the marks that turn a text around: `facture\u{202E}fdp.html` reads « facturelmth.pdf ».
    public static func visible(_ name: String) -> String {
        String(String.UnicodeScalarView(name.unicodeScalars.filter { scalar in
            switch scalar.properties.generalCategory {
            case .control, .lineSeparator, .paragraphSeparator: false
            // Two emoji joined by U+200D stay one.
            case .format: scalar == "\u{200D}"
            default: true
            }
        }))
    }

    /// The name to show for a file of the chat; never empty.
    public static func shown(_ name: String) -> String {
        let cleaned = visible(name).trimmingCharacters(in: .whitespaces)
        return cleaned.isEmpty ? "fichier" : cleaned
    }
}
