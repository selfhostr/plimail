public import Foundation
import HTTPTypes
package import OpenAPIRuntime

/// How the app proves who it is. The API knows only the session cookie today; the long-lived, revocable
/// device token (#49) arrives either from a sign-in or from pairing with a signed-in browser (QR code).
public enum Credential: Sendable, Equatable, Codable {
    /// The `connect.sid` cookie of a password (and 2FA) sign-in.
    case sessionCookie(String)
    /// A device token, sent as `Authorization: Bearer`.
    case deviceToken(String, origin: DeviceTokenOrigin)
}

public enum DeviceTokenOrigin: String, Sendable, Codable {
    case signIn
    case pairing
}

/// Where the credential lives between launches (the Keychain on a device).
public protocol CredentialStore: Sendable {
    func load() -> Credential?
    func save(_ credential: Credential?)
    /// The same one for every store over the same place.
    var session: SessionMark { get }
}

public final class InMemoryCredentialStore: CredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var credential: Credential?
    public let session = SessionMark()

    public init(_ credential: Credential? = nil) { self.credential = credential }

    public func load() -> Credential? { lock.withLock { credential } }
    public func save(_ credential: Credential?) { lock.withLock { self.credential = credential } }
}

/// Puts the credential on every request and keeps the session cookie the server sets. Cookies are handled
/// here rather than by URLSession, so that the store is the one place that holds them. Nothing leaves for a session that is over.
struct AuthMiddleware: ClientMiddleware {
    static let sessionCookieName = "connect.sid"
    let store: ClientSession

    func intercept(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String,
        next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        try store.check()
        // As the server would answer.
        if store.isEnded { return Self.refusal }
        var request = request
        switch store.load() {
        case .sessionCookie(let value)?:
            request.headerFields[.cookie] = "\(Self.sessionCookieName)=\(value)"
        case .deviceToken(let token, _)?:
            request.headerFields[.authorization] = "Bearer \(token)"
        case nil:
            break
        }
        // The API refuses a mutating request without it (CSRF guard of the cookie session).
        if request.method != .get && request.method != .head {
            request.headerFields[.xRequestedWith] = "Plimail"
        }
        let (response, responseBody) = try await next(request, body, baseURL)
        try store.check()
        if let value = Self.sessionCookie(in: response) {
            store.save(.sessionCookie(value))
        }
        return (response, responseBody)
    }

    private static var refusal: (HTTPResponse, HTTPBody?) {
        (HTTPResponse(status: .unauthorized, headerFields: [.contentType: "application/json"]), HTTPBody(#"{"error":"Not authenticated"}"#))
    }

    /// The `connect.sid` value of a `Set-Cookie` header, if the response sets one.
    static func sessionCookie(in response: HTTPResponse) -> String? {
        for header in response.headerFields[values: .setCookie] {
            guard let pair = header.split(separator: ";", maxSplits: 1).first else { continue }
            let parts = pair.split(separator: "=", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
            if parts.count == 2, parts[0] == sessionCookieName, !parts[1].isEmpty { return parts[1] }
        }
        return nil
    }
}

extension HTTPField.Name {
    static let xRequestedWith = HTTPField.Name("X-Requested-With")!
}
