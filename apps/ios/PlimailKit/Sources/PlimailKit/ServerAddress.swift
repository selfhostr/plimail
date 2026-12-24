public import Foundation

public enum ServerAddress {
    /// The base URL of a Plimail server from what the user typed: `mail.example.org` means HTTPS, a path
    /// prefix is kept (a server behind `/plimail`), and the query, fragment and trailing slash are dropped.
    public static func parse(_ text: String) throws(PlimailError) -> URL {
        var text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !text.contains(" ") else { throw .invalidServerAddress }
        if !text.contains("://") { text = "https://" + text }
        guard var parts = URLComponents(string: text),
            let scheme = parts.scheme?.lowercased(), scheme == "https" || scheme == "http",
            let host = parts.host, !host.isEmpty, parts.user == nil
        else { throw .invalidServerAddress }
        parts.scheme = scheme
        parts.host = host.lowercased()
        parts.query = nil
        parts.fragment = nil
        while parts.path.hasSuffix("/") { parts.path.removeLast() }
        guard let url = parts.url else { throw .invalidServerAddress }
        return url
    }

    /// Whether what is sent to this server can be read on the way: `http`, except to the device itself. iOS refuses it to a
    /// public address anyway, so this is a server on the local network.
    public static func isUnencrypted(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "http" else { return false }
        let host = url.host()?.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]")) ?? ""
        return host != "localhost" && host != "::1" && host != "127.0.0.1"
    }
}
