import Foundation
// Apple only: under Linux (the package's tests there) no type is known by its name or MIME type.
#if canImport(UniformTypeIdentifiers)
import UniformTypeIdentifiers
#endif

/// Where a downloaded attachment lands so QuickLook and the share sheet can open it: a file whose name carries the
/// right extension. QuickLook picks its viewer from the extension, so a name without one ("Facture", or a part
/// sent as application/octet-stream) opened nothing.
public enum AttachmentFile {
    /// The file name to give the attachment: the one the mail carries, with an extension added when it lacks a
    /// known one, from the MIME type first, then from the first bytes of the data.
    public static func name(for attachment: Attachment, data: Data) -> String {
        var name = attachment.filename
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: ":", with: "_")
            .replacingOccurrences(of: "\0", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        while name.hasPrefix(".") { name.removeFirst() }
        if name.isEmpty { name = "piece-jointe" }
        let ext = (name as NSString).pathExtension
        if !ext.isEmpty, isKnown(ext) { return name }
        guard let found = extensionFor(type: attachment.type, data: data) else { return name }
        return name + "." + found
    }

    /// Writes the data under `directory/attachments/<message>/<part>/<name>`; each part has its own folder, so two
    /// attachments of one name never overwrite each other.
    public static func write(
        _ data: Data, for attachment: Attachment, messageId: String, in directory: URL
    ) throws -> URL {
        let folder = directory
            .appending(path: "attachments", directoryHint: .isDirectory)
            .appending(path: safe(messageId), directoryHint: .isDirectory)
            .appending(path: safe(attachment.part), directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appending(path: name(for: attachment, data: data), directoryHint: .notDirectory)
        // Not `.completeFileProtection`: the QuickLook extension reads the file from its own process.
        try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        return file
    }

    /// The copies this app made in `directory` (the system's temporary folder) to open a file: attachments of mail, of the
    /// chat, and decrypted ones. Only those folders; whatever else is there is not Plimail's to remove.
    public static func removeCopies(in directory: URL) {
        for name in ["attachments", "chat-files", "decrypted"] {
            try? FileManager.default.removeItem(at: directory.appending(path: name, directoryHint: .isDirectory))
        }
        // The voice notes recorded here, sent or not.
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.lastPathComponent.hasPrefix("voice-") && file.pathExtension == "m4a" {
            try? FileManager.default.removeItem(at: file)
        }
    }

    /// The copy a preview showed, once it is closed: with its own folder.
    public static func remove(_ copy: URL) {
        try? FileManager.default.removeItem(at: copy.deletingLastPathComponent())
    }

    /// The same as `write`, for a file of the chat.
    public static func writeChatFile(_ data: Data, named filename: String, id: String, in directory: URL) throws -> URL {
        let folder = directory
            .appending(path: "chat-files", directoryHint: .isDirectory)
            .appending(path: safe(id), directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let name = FileNames.shown(filename).replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
        let file = folder.appending(path: name, directoryHint: .notDirectory)
        try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        return file
    }

    private static func safe(_ text: String) -> String {
        let cleaned = text.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" ? $0 : "_" }
        let result = String(cleaned)
        return result.isEmpty ? "_" : result
    }

    private static func extensionFor(type: String, data: Data) -> String? {
        let mime = type.split(separator: ";").first.map { $0.trimmingCharacters(in: .whitespaces).lowercased() } ?? ""
        if !mime.isEmpty, mime != "application/octet-stream", let ext = preferredExtension(mime) {
            return ext
        }
        return sniff(data)
    }

    private static func isKnown(_ ext: String) -> Bool {
        #if canImport(UniformTypeIdentifiers)
        UTType(filenameExtension: ext) != nil
        #else
        false
        #endif
    }

    private static func preferredExtension(_ mime: String) -> String? {
        #if canImport(UniformTypeIdentifiers)
        UTType(mimeType: mime)?.preferredFilenameExtension
        #else
        nil
        #endif
    }

    private static func sniff(_ data: Data) -> String? {
        let head = [UInt8](data.prefix(8))
        func starts(_ bytes: [UInt8]) -> Bool { head.starts(with: bytes) }
        if starts(Array("%PDF".utf8)) { return "pdf" }
        if starts([0x89, 0x50, 0x4E, 0x47]) { return "png" }
        if starts([0xFF, 0xD8, 0xFF]) { return "jpg" }
        if starts(Array("GIF8".utf8)) { return "gif" }
        if starts([0x50, 0x4B, 0x03, 0x04]) { return "zip" }
        return nil
    }
}
