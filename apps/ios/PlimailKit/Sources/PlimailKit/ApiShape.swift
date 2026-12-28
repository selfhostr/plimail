public import Foundation
import HTTPTypes
internal import OpenAPIRuntime

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// "The server answers" means a JSON answer of our API, in the expected shape, on a valid certificate
/// (specs/mobile-offline.md). The sign-in page of an airport Wi-Fi answers in its place: a redirect, a `200` or a `401`
/// in HTML. None of those is the server, so none of them ends a session, counts as a refused PIN or is taken for a mail
/// or a file: each is a network failure (`URLError.badServerResponse`), like a timeout.
///
/// Innermost in the chain, so that nothing upstream (the session cookie of `AuthMiddleware`, the signals) reads it.
struct ApiShapeMiddleware: ClientMiddleware {
    func intercept(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String,
        next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        let (response, responseBody) = try await next(request, body, baseURL)
        try Self.verify(response, operationID: operationID)
        return (response, responseBody)
    }

    /// Throws `URLError.badServerResponse` for an answer that is not of our API. Also used where the transport is called raw.
    static func verify(_ response: HTTPResponse, operationID: String) throws {
        try verify(code: response.status.code, type: response.headerFields[.contentType], operationID: operationID)
        // Our server always names a downloaded attachment (`Content-Disposition`); a captive Wi-Fi's page never does, whatever
        // type it declares. The file itself is kept as it is: a real `report.html` still opens.
        if operationID == "mail_getAttachment", response.status.code == 200, response.headerFields[.contentDisposition] == nil {
            throw URLError(.badServerResponse)
        }
    }

    static func verify(code: Int, type: String?, operationID: String = "") throws {
        let type = type?.lowercased() ?? ""
        // Our API redirects nowhere (but the browser steps of the sign-in with a provider, which the app opens elsewhere).
        if (300..<400).contains(code), code != 304, !operationID.hasPrefix("oauth_") { throw URLError(.badServerResponse) }
        // Our own 401 is JSON: anything else that says 401 is not us, and must not sign this phone out.
        if code == 401, !type.contains("json") { throw URLError(.badServerResponse) }
        if type.contains("html"), !servesFiles(operationID) { throw URLError(.badServerResponse) }
        // A server that fails (5xx) is no server for the PIN either: the phone's own check serves, not an error message.
        if operationID == "auth_unlock", code >= 500 { throw URLError(.badServerResponse) }
    }

    /// The operations whose answer is a file the server sends as it is, an HTML one included.
    static func servesFiles(_ operationID: String) -> Bool {
        let id = operationID.lowercased()
        return ["attachment", "image", "photo", "file", "download", "favicon", "export"].contains { id.contains($0) }
    }
}

extension PlimailClient {
    /// The failure of a call that got no answer from the server: no network, a timeout, a certificate that does not hold,
    /// or an answer that is not of our API (a captive Wi-Fi's page, a JSON of another shape). Never a refused session.
    public static func isNoServer(_ error: any Error) -> Bool {
        if case PlimailError.unauthorized = error { return false }
        if networkError(error) != nil { return true }
        if error is DecodingError { return true }
        // The generated client wraps what it could not read (an unexpected content type, a body of another shape).
        return error is ClientError
    }
}
