public import Foundation
import PlimailShare

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

extension PlimailClient {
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
