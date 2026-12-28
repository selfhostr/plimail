public import Foundation
import PlimailShare

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

extension PlimailClient {
    /// Who wears which decoration (`chat.decorationDirectory`). A server without decorations answers 404
    /// `decorations_unavailable`, which is an error here: the caller shows no decoration.
    public func chatDecorationDirectory() async throws -> DecorationDirectory {
        let data = try await manageCall("GET", ["chat", "decorations", "directory"], coded: true)
        return DecorationDirectory.parse(data)
    }
}

extension PlimailClient {
    /// Wears a decoration, or none (`nil`): `PUT /api/chat/profile/decoration`. Returns what the server says is worn. Throws
    /// a `ChatAPIError`: 409 `decoration_taken` (with `takenBy`), 404 `decorations_unavailable`, 400.
    public func chatWearDecoration(_ id: String?) async throws -> String? {
        let data = try await manageCall(
            "PUT", ["chat", "profile", "decoration"], body: DecorationChoice(decoration: id), coded: true)
        return DecorationWear.worn(in: data)
    }

    /// A file of the instance's site root, not of its API: the animated emoji (`/emoji-anim/<name>.webp`, `index.json`).
    /// Nil when the server has no such file; throws for anything else (no network, a server in trouble).
    public func siteFetch(path: String) async throws -> Data? {
        try await SiteFile.fetch(path, server: serverURL, over: ShareURLSession())
    }
}

/// The public files of the instance. They need no session, so none is sent, and a redirection is not followed
/// (`ShareURLSession`): the request goes to the instance and nowhere else. A 401 of a proxy does not sign the user out.
enum SiteFile {
    static func request(_ path: String, server: URL) -> URLRequest {
        var url = server
        for part in path.split(separator: "/") { url.appendPathComponent(String(part)) }
        return URLRequest(url: url, timeoutInterval: 30)
    }

    static func fetch(_ path: String, server: URL, over transport: any ShareTransport) async throws -> Data? {
        let (data, status) = try await transport.send(request(path, server: server), file: nil) { _ in }
        switch status {
        case 200: return data
        case 404, 410: return nil
        default: throw PlimailError.rejected("status\(status)", message: nil)
        }
    }
}

/// The body of the choice: `decoration` is always sent, `null` for none (a synthesized encoder would leave it out).
struct DecorationChoice: Encodable, Sendable {
    var decoration: String?

    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encode(decoration, forKey: .decoration)
    }

    private enum Keys: String, CodingKey { case decoration }
}
