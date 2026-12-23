public import Foundation

extension PlimailClient {
    /// Who wears which decoration (`chat.decorationDirectory`). A server without decorations answers 404
    /// `decorations_unavailable`, which is an error here: the caller shows no decoration.
    public func chatDecorationDirectory() async throws -> DecorationDirectory {
        let data = try await manageCall("GET", ["chat", "decorations", "directory"], coded: true)
        return DecorationDirectory.parse(data)
    }
}
