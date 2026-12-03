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
}
