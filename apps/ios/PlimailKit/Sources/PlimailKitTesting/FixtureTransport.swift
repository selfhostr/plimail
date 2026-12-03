public import Foundation
public import HTTPTypes
public import OpenAPIRuntime

/// The API of `MockServer/server.mjs`, in process: the same fixtures, user `alex` / `demo-password`, TOTP
/// `123456`, and the session in a `connect.sid` cookie. It records every request it answers.
public final class FixtureTransport: ClientTransport, @unchecked Sendable {
    public static let username = "alex"
    public static let password = "demo-password"
    public static let totpCode = "123456"

    /// `apps/ios/MockServer/fixtures`, found from this source file.
    public static let fixturesDirectory = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()  // PlimailKitTesting
        .deletingLastPathComponent()  // Sources
        .deletingLastPathComponent()  // PlimailKit
        .deletingLastPathComponent()  // ios
        .appendingPathComponent("MockServer/fixtures")

    private let lock = NSLock()
    private var recorded: [HTTPRequest] = []
    public var requests: [HTTPRequest] { lock.withLock { recorded } }

    public init() {}

    public static func fixture(_ name: String) throws -> Any {
        let data = try Data(contentsOf: fixturesDirectory.appendingPathComponent("\(name).json"))
        return try JSONSerialization.jsonObject(with: data)
    }

    public func send(
        _ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String
    ) async throws -> (HTTPResponse, HTTPBody?) {
        lock.withLock { recorded.append(request) }
        let components = URLComponents(string: request.path ?? "") ?? URLComponents()
        let query = Dictionary(
            (components.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
        let session = request.headerFields[.cookie].flatMap { cookie in
            cookie.split(separator: ";").map { $0.trimmingCharacters(in: .whitespaces) }
                .first { $0.hasPrefix("connect.sid=") }?.dropFirst("connect.sid=".count)
        }.map(String.init)
        let json: [String: Any]
        if let body {
            let data = try await Data(collecting: body, upTo: 1 << 20)
            json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        } else {
            json = [:]
        }
        let route = "\(request.method.rawValue) \(components.path)"

        if request.method != .get && request.headerFields[.init("X-Requested-With")!] == nil {
            return try reply(403, ["error": "Missing required X-Requested-With header"])
        }
        switch route {
        case "POST /api/auth/login":
            guard json["username"] as? String == Self.username, json["password"] as? String == Self.password else {
                return try reply(401, ["error": "Invalid credentials"])
            }
            return try reply(200, ["requiresTOTP": true, "deviceTrustAvailable": false], cookie: "pending-2fa")
        case "POST /api/auth/2fa/challenge":
            guard session == "pending-2fa", json["code"] as? String == Self.totpCode else {
                return try reply(401, ["error": "Invalid code"])
            }
            return try reply(200, ["user": try Self.fixture("user")], cookie: "signed-in")
        default:
            break
        }
        guard session == "signed-in" else { return try reply(401, ["error": "Not authenticated"]) }
        switch route {
        case "GET /api/auth/me":
            var user = try Self.fixture("user") as? [String: Any] ?? [:]
            user.merge(["hasPassword": true, "hasLockPin": false, "locked": false]) { _, new in new }
            return try reply(200, ["user": user])
        case "POST /api/auth/logout":
            return try reply(200, ["ok": true, "endSessionUrl": NSNull()], cookie: "ended")
        case "GET /api/accounts":
            return try reply(200, try Self.fixture("accounts"))
        case "GET /api/mail/messages":
            let lists = try Self.fixture("messages") as? [String: Any] ?? [:]
            let key = "\(query["accountId"] ?? "")/\(query["folder"] ?? "")"
            return try reply(200, lists[key] ?? ["messages": [], "total": 0, "nextCursor": NSNull()])
        default:
            let parts = components.path.split(separator: "/")
            if request.method == .get, parts.count == 4, parts[1] == "accounts", parts[3] == "folders" {
                let folders = try Self.fixture("folders") as? [String: Any] ?? [:]
                return try reply(200, folders[String(parts[2])] ?? [])
            }
            return try reply(404, ["error": "Not found"])
        }
    }

    private func reply(_ status: Int, _ object: Any, cookie: String? = nil) throws -> (HTTPResponse, HTTPBody?) {
        var fields = HTTPFields()
        fields[.contentType] = "application/json"
        if let cookie { fields[.setCookie] = "connect.sid=\(cookie); Path=/; HttpOnly; SameSite=Lax" }
        let data = try JSONSerialization.data(withJSONObject: object)
        return (HTTPResponse(status: .init(code: status), headerFields: fields), HTTPBody(data))
    }
}
