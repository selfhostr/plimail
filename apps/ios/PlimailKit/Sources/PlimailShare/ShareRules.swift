public import Foundation

// What the share extension accepts and how it cleans it. What comes from another app is untrusted: its names, its types
// and its links are read here, in plain functions, tested without a phone.

/// The limits of a share: those of the app's own chat and composer.
public enum ShareLimits {
    /// Files in one share: what one chat message takes (CHAT_ATTACHMENTS_MAX).
    public static let maxFiles = 10
    /// The chat's text, in UTF-16 units (CHAT_TEXT_MAX).
    public static let maxChatText = 4000
    /// The text of a mail draft made from a share.
    public static let maxMailText = 200_000
    /// The files of one mail, together, as in the composer.
    public static let maxMailBytes = 25 << 20
    /// The largest chat file when the server has not said (`features.maxAttachmentBytes`), its default.
    public static let defaultFileBytes = 25 << 20
    /// Shares kept at once: past that, the app has to be opened first.
    public static let maxWaiting = 20
    /// What was not sent is erased after a day.
    public static let lifetime: TimeInterval = 24 * 3600

    /// The largest file worth copying: no destination takes a bigger one.
    public static func largestCopy(chatFileBytes: Int?) -> Int { max(maxMailBytes, chatFileBytes ?? defaultFileBytes) }
}

/// What one shared item is taken as.
public enum ShareItemKind: Equatable, Sendable {
    case file, link, text, unsupported

    /// From what the item offers. A file comes first (a text file shared by Fichiers also offers its text, and a file URL
    /// is a URL too), then a picture or a film, a link, plain text, and any other data as a file.
    public static func of(
        fileURL: Bool, media: Bool, url: Bool, plainText: Bool, data: Bool
    ) -> ShareItemKind {
        if fileURL || media { return .file }
        if url { return .link }
        if plainText { return .text }
        return data ? .file : .unsupported
    }
}

public enum SharedLink {
    /// The address when it is a web link: `http` or `https`, with a host. Anything else is not a link.
    public static func web(_ text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.utf16.count <= 4000, !trimmed.unicodeScalars.contains(where: { ShareName.isUnsafe($0) || $0 == " " }),
            let parts = URLComponents(string: trimmed), let scheme = parts.scheme?.lowercased(),
            scheme == "http" || scheme == "https", let host = parts.host, !host.isEmpty
        else { return nil }
        return trimmed
    }

    /// What a shared URL that is not a web link becomes: its text (`tel:…`), nothing for a file's path.
    public static func text(_ address: String) -> String? {
        let cleaned = ShareText.clean(address)
        return cleaned.isEmpty || cleaned.lowercased().hasPrefix("file:") ? nil : cleaned
    }
}

public enum ShareText {
    /// What a server written in JavaScript trims besides the spaces: a text that keeps it would not be recognised once sent.
    private static let edges = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}"))

    /// Line breaks as `\n`, no other control character, nothing around.
    public static func clean(_ text: String) -> String {
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        let kept = lines.unicodeScalars.filter { $0 == "\n" || $0 == "\t" || $0.properties.generalCategory != .control }
        return String(String.UnicodeScalarView(kept)).trimmingCharacters(in: edges)
    }

    /// The title of a shared page as a subject: one line, at most 200 UTF-16 units (CHAT_POST_TITLE_MAX); nil when nothing is left.
    public static func title(_ text: String?) -> String? {
        guard let text else { return nil }
        let safe = text.unicodeScalars.map { ShareName.isUnsafe($0) || $0.properties.isWhitespace ? " " : $0 }
        let line = String(String.UnicodeScalarView(safe)).split(separator: " ").joined(separator: " ")
        var title = String(line.prefix(200))
        while title.utf16.count > 200 { title.removeLast() }
        return title.isEmpty ? nil : title
    }

    /// The title among what the other app gave with a link: its own title, else its text when that is one short line (what
    /// Safari puts there). Without a link the text is the content, never a title.
    public static func pageTitle(title given: String?, text: String?, hasLink: Bool) -> String? {
        if let given = title(given) { return given }
        guard hasLink, let text = text.map(clean), !text.isEmpty, !text.contains("\n"), text.count <= 200, SharedLink.web(text) == nil
        else { return nil }
        return title(text)
    }
}

public enum ShareName {
    public static let maxLength = 120

    /// Control characters, line separators and the marks that turn the text around (`photo\u{202E}gpj.exe`).
    static func isUnsafe(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.properties.generalCategory {
        case .control, .format, .lineSeparator, .paragraphSeparator, .surrogate, .privateUse, .unassigned:
            // Two emoji joined by U+200D stay one.
            return scalar != "\u{200D}"
        default: return false
        }
    }

    /// A name that can be shown, sent and written: its last component, no unsafe character, no leading dot, at most 120
    /// UTF-16 units with its extension kept. One without an extension gets that of its type.
    public static func clean(_ name: String?, contentType: String) -> String {
        let last = (name ?? "").split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
        let scalars = last.unicodeScalars.filter { !isUnsafe($0) }.map { $0 == ":" ? "_" : $0 }
        var cleaned = String(String.UnicodeScalarView(scalars)).trimmingCharacters(in: .whitespacesAndNewlines)
        while cleaned.hasPrefix(".") { cleaned.removeFirst() }
        cleaned = cleaned.trimmingCharacters(in: .whitespaces)
        if cleaned.isEmpty { cleaned = "fichier" }
        var (stem, ext) = split(cleaned)
        if ext.isEmpty, let known = ShareType.fileExtension(of: contentType) { ext = "." + known }
        while stem.utf16.count + ext.utf16.count > maxLength, !stem.isEmpty { stem.removeLast() }
        return stem + ext
    }

    /// The names of one share, each once: « photo.jpg », « photo 2.jpg ».
    public static func unique(_ names: [String]) -> [String] {
        var taken = Set<String>()
        return names.map { name in
            var candidate = name
            var number = 2
            let (stem, ext) = split(name)
            while !taken.insert(candidate.lowercased()).inserted {
                candidate = "\(stem) \(number)\(ext)"
                number += 1
            }
            return candidate
        }
    }

    /// The name and its extension with the dot; what follows a dot is no extension when long or with a space.
    private static func split(_ name: String) -> (String, String) {
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return (name, "") }
        let ext = name[name.index(after: dot)...]
        guard !ext.isEmpty, ext.utf16.count <= 12, !ext.contains(" ") else { return (name, "") }
        return (String(name[..<dot]), "." + ext)
    }
}

/// The type a shared file goes with: what its first bytes say, before what the other app says.
public enum ShareType {
    public static let unknown = "application/octet-stream"
    /// How many of the first bytes `resolve` reads.
    public static let headLength = 32

    public static func resolve(declared: String?, head: Data) -> String {
        let claim = wellFormed(declared)
        let bytes = [UInt8](head.prefix(headLength))
        if let found = sniff(bytes) {
            // A Word file, a Pages document, a JAR… are ZIP archives, and M4A audio is an MP4: the claim says more.
            if found == "application/zip" { return claim.flatMap { isSniffable($0) ? nil : $0 } ?? found }
            if found == "video/mp4", let claim, ["audio/mp4", "audio/x-m4a", "audio/m4a", "video/x-m4v"].contains(claim) { return claim }
            return found
        }
        // A picture, a film or a PDF whose bytes are not one.
        guard let claim, !isSniffable(claim) else { return unknown }
        return claim
    }

    /// `type/subtype` in lower case without its parameters, nil when it is anything else.
    static func wellFormed(_ type: String?) -> String? {
        guard let head = type?.split(separator: ";").first else { return nil }
        let value = head.trimmingCharacters(in: .whitespaces).lowercased()
        let halves = value.split(separator: "/", omittingEmptySubsequences: false)
        let allowed = { (c: Character) in c.isASCII && (c.isLetter || c.isNumber || "!#$&^_.+-".contains(c)) }
        guard halves.count == 2, value.count <= 127, halves.allSatisfy({ !$0.isEmpty && $0.allSatisfy(allowed) }) else { return nil }
        return value
    }

    /// The types whose first bytes are known here: a claim of one that the bytes deny is not believed.
    private static func isSniffable(_ type: String) -> Bool { signatures.contains(type) }
    private static let signatures: Set<String> = [
        "image/png", "image/jpeg", "image/gif", "image/webp", "image/heic", "image/heif", "application/pdf",
        "video/mp4", "video/quicktime",
    ]

    private static func sniff(_ b: [UInt8]) -> String? {
        func at(_ offset: Int, _ text: String) -> Bool { b.count >= offset + text.utf8.count && b[offset...].starts(with: Array(text.utf8)) }
        if b.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) { return "image/png" }
        if b.starts(with: [0xFF, 0xD8, 0xFF]) { return "image/jpeg" }
        if at(0, "GIF87a") || at(0, "GIF89a") { return "image/gif" }
        if at(0, "RIFF"), at(8, "WEBP") { return "image/webp" }
        if at(0, "%PDF-") { return "application/pdf" }
        if b.starts(with: [0x50, 0x4B, 0x03, 0x04]) { return "application/zip" }
        if at(4, "ftyp") {
            if at(8, "qt  ") { return "video/quicktime" }
            if ["heic", "heix", "hevc", "hevx", "heim", "heis"].contains(where: { at(8, $0) }) { return "image/heic" }
            if at(8, "mif1") || at(8, "msf1") { return "image/heif" }
            if at(8, "avif") { return "image/avif" }
            return "video/mp4"
        }
        // The older QuickTime films have no `ftyp`.
        if at(4, "moov") || at(4, "wide") || at(4, "mdat") { return "video/quicktime" }
        return nil
    }

    static func fileExtension(of type: String) -> String? {
        [
            "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/heic": "heic",
            "image/heif": "heif", "image/avif": "avif", "application/pdf": "pdf", "application/zip": "zip", "video/mp4": "mp4",
            "video/quicktime": "mov", "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/mpeg": "mp3", "text/plain": "txt",
            "text/vcard": "vcf", "text/csv": "csv", "text/calendar": "ics", "text/html": "html", "text/rtf": "rtf",
        ][type]
    }
}

/// The notification the extension leaves to bring the user to the app, which removes it.
public enum ShareNotice {
    public static let prefix = "share-"
    public static func identifier(_ id: UUID) -> String { prefix + id.uuidString }
}
