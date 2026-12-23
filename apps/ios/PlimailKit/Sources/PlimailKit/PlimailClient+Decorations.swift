import Foundation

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

    /// A file of the instance's site root, not of its API: the animated emoji (`/emoji-anim/<name>.webp`, `index.json`). A
    /// 404 (an older server) throws.
    public func siteFetch(path: String) async throws -> Data {
        let segments = path.split(separator: "/").map(String.init)
        return try await manageCall("GET", segments, accept: "*/*", root: true)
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
