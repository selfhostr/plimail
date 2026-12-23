public import Foundation

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// The settings the web alone had: adding, editing and removing mail accounts, the sorting rules, the labels and
// the out-of-office reply. Plain JSON calls (as `senderFavicon`), so that the generated client does not grow.

/// A JSON value kept as it came, so that a rule row can be sent back whole.
public enum JSONValue: Sendable, Hashable, Codable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: any Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() {
            self = .null
        } else if let v = try? c.decode(Bool.self) {
            self = .bool(v)
        } else if let v = try? c.decode(Double.self) {
            self = .number(v)
        } else if let v = try? c.decode(String.self) {
            self = .string(v)
        } else if let v = try? c.decode([JSONValue].self) {
            self = .array(v)
        } else {
            self = .object(try c.decode([String: JSONValue].self))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let v): try c.encode(v)
        case .number(let v): try c.encode(v)
        case .string(let v): try c.encode(v)
        case .array(let v): try c.encode(v)
        case .object(let v): try c.encode(v)
        }
    }

    public var stringValue: String? {
        if case .string(let v) = self { return v }
        return nil
    }

    public subscript(key: String) -> JSONValue? {
        if case .object(let o) = self { return o[key] }
        return nil
    }
}

/// What the form of an account sends (`POST /api/accounts`, `PUT /api/accounts/:id`).
public struct AccountForm: Sendable, Hashable {
    public var name: String = ""
    public var email: String = ""
    public var senderName: String = ""
    public var imapHost: String = ""
    public var imapPort: Int = 993
    /// `SSL` or `STARTTLS`.
    public var imapSecurity: String = "SSL"
    public var smtpHost: String = ""
    public var smtpPort: Int = 465
    public var smtpSecurity: String = "SSL"
    /// The login; empty: the address.
    public var user: String = ""
    public var smtpUser: String = ""
    /// Empty when editing: the password stays as it is.
    public var password: String = ""
    public var smtpPassword: String = ""
    public var skipTLSVerify: Bool = false
    /// An OAuth account: the servers and the login are not sent back.
    public var serversLocked: Bool = false

    public init() {}
}

/// The IMAP and SMTP settings the server guesses from an address (`POST /api/accounts/autodiscover`).
public struct DiscoveredServers: Sendable, Hashable {
    public var imapHost: String
    public var imapPort: Int
    public var imapSecurity: String
    public var smtpHost: String
    public var smtpPort: Int
    public var smtpSecurity: String
    public var username: String
    public var smtpUsername: String?
    /// `google` or `microsoft` when the provider asks for OAuth, which the phone does not do.
    public var oauth: String?
}

/// A line of an account the form edits, from `GET /api/accounts`.
public struct AccountDetails: Sendable, Hashable {
    public var id: String
    public var name: String
    public var email: String
    public var senderName: String?
    public var imapHost: String?
    public var imapPort: Int?
    public var imapTLS: Bool?
    public var smtpHost: String?
    public var smtpPort: Int?
    public var smtpTLS: String?
    public var authUser: String?
    public var smtpAuthUser: String?
    public var skipTLSVerify: Bool
    /// `google` or `microsoft`: connected by OAuth, edited on the computer.
    public var oauthProvider: String?

    public var form: AccountForm {
        var f = AccountForm()
        f.name = name
        f.email = email
        f.senderName = senderName ?? ""
        f.imapHost = imapHost ?? ""
        f.imapPort = imapPort ?? 993
        f.imapSecurity = imapTLS == false ? "STARTTLS" : "SSL"
        f.smtpHost = smtpHost ?? ""
        f.smtpPort = smtpPort ?? 465
        f.smtpSecurity = smtpTLS == "STARTTLS" ? "STARTTLS" : "SSL"
        f.user = authUser ?? ""
        f.smtpUser = smtpAuthUser ?? ""
        f.skipTLSVerify = skipTLSVerify
        f.serversLocked = oauthProvider != nil
        return f
    }
}

/// The result of trying the servers of an account.
public struct ConnectionTest: Sendable, Hashable {
    public var imapOK: Bool
    public var smtpOK: Bool?
    public var message: String?
}

/// A sorting rule (`GET /api/rules`).
public struct SortRule: Sendable, Hashable, Identifiable, Codable {
    public var id: String
    public var accountId: String?
    public var name: String
    public var enabled: Bool
    public var stopProcessing: Bool
    /// `AND` or `OR`.
    public var conditionLogic: String
    public var conditions: [JSONValue]
    public var actions: [JSONValue]

    enum CodingKeys: String, CodingKey {
        case id, name, enabled, conditions, actions
        case accountId = "account_id"
        case stopProcessing = "stop_processing"
        case conditionLogic = "condition_logic"
    }

    public init(
        id: String = "", accountId: String? = nil, name: String = "", enabled: Bool = true,
        stopProcessing: Bool = false, conditionLogic: String = "AND", conditions: [JSONValue] = [],
        actions: [JSONValue] = []
    ) {
        self.id = id
        self.accountId = accountId
        self.name = name
        self.enabled = enabled
        self.stopProcessing = stopProcessing
        self.conditionLogic = conditionLogic
        self.conditions = conditions
        self.actions = actions
    }
}

/// The out-of-office reply of an account.
public struct AutoReply: Sendable, Hashable {
    public var enabled: Bool = false
    /// `yyyy-MM-dd`, or nil.
    public var startDate: String?
    public var endDate: String?
    public var timeZone: String = TimeZone.current.identifier
    /// `custom` or `reply` (the subject of the incoming mail, prefixed).
    public var subjectMode: String = "custom"
    public var subject: String = ""
    public var bodyText: String = ""
    public var intervalDays: Int = 4
    /// Where it is already saved: `updatedAt` is nil for a reply never set up.
    public var isNew: Bool = true
    /// The server's reason when the reply cannot be turned on (`engineReason`).
    public var engineReason: String?
    /// Kept as it is on save (`auto`, `sieve` or `plimail`).
    public var mode: String = "auto"

    public init() {}
}

private struct APIFailure: Decodable {
    var error: String?
    var code: String?
    /// `decoration_taken`: who has it (`{ userId }`, or null); never fails the decoding of the rest.
    var takenBy: TakenBy?

    struct TakenBy: Decodable { var userId: String? }

    private enum Keys: String, CodingKey { case error, code, takenBy }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        error = (try? c.decodeIfPresent(String.self, forKey: .error)) ?? nil
        code = (try? c.decodeIfPresent(String.self, forKey: .code)) ?? nil
        takenBy = (try? c.decodeIfPresent(TakenBy.self, forKey: .takenBy)) ?? nil
    }
}

extension PlimailClient {
    /// One JSON call with the credential; returns the body of a 2xx, throws the server's message otherwise.
    func manageCall(
        _ method: String, _ path: [String], query: [URLQueryItem] = [], body: (any Encodable & Sendable)? = nil,
        raw: RawBody? = nil, accept: String = "application/json", coded: Bool = false,
        root: Bool = false
    ) async throws -> Data {
        try await signedIn {
            guard let credential = store.load() else { throw PlimailError.unauthorized(nil) }
            var url = serverURL
            for part in (root ? [] : ["api"]) + path { url.appendPathComponent(part) }
            if !query.isEmpty, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) {
                parts.queryItems = query
                url = parts.url ?? url
            }
            var request = URLRequest(url: url)
            request.httpMethod = method
            request.setValue(accept, forHTTPHeaderField: "Accept")
            switch credential {
            case .sessionCookie(let value):
                request.setValue("\(AuthMiddleware.sessionCookieName)=\(value)", forHTTPHeaderField: "Cookie")
            case .deviceToken(let token, _):
                request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            }
            if method != "GET" { request.setValue("Plimail", forHTTPHeaderField: "X-Requested-With") }
            if let body {
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = try JSONEncoder().encode(body)
            }
            let data: Data
            let response: URLResponse
            if let raw {
                // A file or a photo: the bytes as they are, with their own type and headers.
                request.setValue(raw.contentType, forHTTPHeaderField: "Content-Type")
                for (name, value) in raw.headers { request.setValue(value, forHTTPHeaderField: name) }
                request.timeoutInterval = 300
                (data, response) = try await Self.manageSession.upload(
                    for: request, from: raw.data, delegate: raw.progress.map(UploadProgress.init))
            } else {
                (data, response) = try await Self.manageSession.data(for: request)
            }
            guard let http = response as? HTTPURLResponse else { throw PlimailError.rejected("response", message: nil) }
            switch http.statusCode {
            case 200..<300: return data
            case 401: throw PlimailError.unauthorized((try? JSONDecoder().decode(APIFailure.self, from: data))?.error)
            default:
                let failure = try? JSONDecoder().decode(APIFailure.self, from: data)
                // The chat's calls read the server's `code` to say what went wrong.
                if coded {
                    throw ChatAPIError(
                        status: http.statusCode, code: failure?.code, message: failure?.error,
                        takenBy: failure?.takenBy?.userId)
                }
                throw PlimailError.rejected("status\(http.statusCode)", message: failure?.error)
            }
        }
    }

    /// The bytes of an upload (a chat file, a profile photo) with the type and headers it goes with, and a callback for
    /// the share sent so far (0 to 1).
    struct RawBody: Sendable {
        var data: Data
        var contentType: String
        var headers: [String: String] = [:]
        var progress: (@Sendable (Double) -> Void)?
    }

    private final class UploadProgress: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        let report: @Sendable (Double) -> Void
        init(_ report: @escaping @Sendable (Double) -> Void) { self.report = report }

        func urlSession(
            _ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64,
            totalBytesExpectedToSend: Int64
        ) {
            guard totalBytesExpectedToSend > 0 else { return }
            report(Double(totalBytesSent) / Double(totalBytesExpectedToSend))
        }
    }

    private static let manageSession = PlimailClient.urlSession()

    // MARK: Accounts

    public func accountDetails() async throws -> [AccountDetails] {
        struct Row: Decodable {
            var id: String
            var name: String
            var email_address: String
            var sender_name: String?
            var imap_host: String?
            var imap_port: Int?
            var imap_tls: Bool?
            var smtp_host: String?
            var smtp_port: Int?
            var smtp_tls: String?
            var auth_user: String?
            var smtp_auth_user: String?
            var imap_skip_tls_verify: Bool?
            var oauth_provider: String?
        }
        let data = try await manageCall("GET", ["accounts"])
        return try JSONDecoder().decode([Row].self, from: data).map {
            AccountDetails(
                id: $0.id, name: $0.name, email: $0.email_address, senderName: $0.sender_name,
                imapHost: $0.imap_host, imapPort: $0.imap_port, imapTLS: $0.imap_tls, smtpHost: $0.smtp_host,
                smtpPort: $0.smtp_port, smtpTLS: $0.smtp_tls, authUser: $0.auth_user,
                smtpAuthUser: $0.smtp_auth_user, skipTLSVerify: $0.imap_skip_tls_verify ?? false,
                oauthProvider: $0.oauth_provider)
        }
    }

    public func discoverServers(email: String) async throws -> DiscoveredServers {
        struct Body: Encodable { var email: String }
        struct Side: Decodable {
            var host: String
            var port: Int
            var tls: String
        }
        struct Reply: Decodable {
            var imap: Side
            var smtp: Side
            var username: String
            var smtpUsername: String?
            var oauth: String?
        }
        let data = try await manageCall("POST", ["accounts", "autodiscover"], body: Body(email: email))
        let r = try JSONDecoder().decode(Reply.self, from: data)
        return DiscoveredServers(
            imapHost: r.imap.host, imapPort: r.imap.port, imapSecurity: r.imap.tls, smtpHost: r.smtp.host,
            smtpPort: r.smtp.port, smtpSecurity: r.smtp.tls, username: r.username, smtpUsername: r.smtpUsername,
            oauth: r.oauth)
    }

    /// Tries the IMAP and SMTP login; `accountId` to test a saved account with the password it holds.
    public func testAccount(_ form: AccountForm, accountId: String? = nil) async throws -> ConnectionTest {
        struct Reply: Decodable {
            struct Part: Decodable {
                var ok: Bool?
                var error: String?
            }
            var ok: Bool
            var imap: Part?
            var smtp: Part?
        }
        let data = try await manageCall("POST", ["accounts", "test"], body: AccountBody(form, kind: .test, accountId: accountId))
        let r = try JSONDecoder().decode(Reply.self, from: data)
        return ConnectionTest(
            imapOK: r.imap?.ok ?? r.ok, smtpOK: r.smtp?.ok, message: r.imap?.error ?? r.smtp?.error)
    }

    public func addAccount(_ form: AccountForm) async throws {
        _ = try await manageCall("POST", ["accounts"], body: AccountBody(form, kind: .create))
    }

    public func updateAccount(id: String, _ form: AccountForm) async throws {
        _ = try await manageCall("PUT", ["accounts", id], body: AccountBody(form, kind: .update))
    }

    public func deleteAccount(id: String) async throws {
        _ = try await manageCall("DELETE", ["accounts", id])
    }

    // MARK: Rules

    public func sortRules() async throws -> [SortRule] {
        try JSONDecoder().decode([SortRule].self, from: try await manageCall("GET", ["rules"]))
    }

    /// Creates the rule (empty `id`) or replaces it.
    public func saveSortRule(_ rule: SortRule) async throws {
        let path = rule.id.isEmpty ? ["rules"] : ["rules", rule.id]
        _ = try await manageCall(rule.id.isEmpty ? "POST" : "PUT", path, body: RuleBody(rule))
    }

    public func deleteSortRule(id: String) async throws {
        _ = try await manageCall("DELETE", ["rules", id])
    }

    // MARK: Labels

    // `labels()` is in PlimailClient+Labels.swift.

    public func createLabel(name: String, color: String) async throws {
        struct Body: Encodable, Sendable {
            var name: String
            var color: String
        }
        _ = try await manageCall("POST", ["labels"], body: Body(name: name, color: color))
    }

    public func updateLabel(id: String, name: String, color: String) async throws {
        struct Body: Encodable, Sendable {
            var name: String
            var color: String
        }
        _ = try await manageCall("PATCH", ["labels", id], body: Body(name: name, color: color))
    }

    public func deleteLabel(id: String) async throws {
        _ = try await manageCall("DELETE", ["labels", id])
    }

    // MARK: Out of office

    public func autoReply(accountId: String) async throws -> AutoReply {
        struct Reply: Decodable {
            var enabled: Bool
            var startDate: String?
            var endDate: String?
            var timeZone: String
            var subjectMode: String
            var subject: String
            var bodyText: String
            var intervalDays: Int
            var mode: String
            var engineReason: String?
            var updatedAt: String?
        }
        let r = try JSONDecoder().decode(Reply.self, from: try await manageCall("GET", ["autoreply", accountId]))
        var out = AutoReply()
        out.enabled = r.enabled
        out.startDate = r.startDate
        out.endDate = r.endDate
        out.timeZone = r.timeZone
        out.subjectMode = r.subjectMode
        out.subject = r.subject
        out.bodyText = r.bodyText
        out.intervalDays = r.intervalDays
        out.mode = r.mode
        out.engineReason = r.engineReason
        out.isNew = r.updatedAt == nil
        return out
    }

    public func saveAutoReply(accountId: String, _ reply: AutoReply) async throws {
        _ = try await manageCall("PUT", ["autoreply", accountId], body: AutoReplyBody(reply))
    }
}

/// The body of an account call: only what is filled, as the web sends it.
private struct AccountBody: Encodable, Sendable {
    enum Kind: Sendable { case create, update, test }
    var form: AccountForm
    var kind: Kind
    var accountId: String?

    init(_ form: AccountForm, kind: Kind, accountId: String? = nil) {
        self.form = form
        self.kind = kind
        self.accountId = accountId
    }

    enum Keys: String, CodingKey {
        case accountId, name, email_address, sender_name, imap_host, imap_port, imap_skip_tls_verify
        case smtp_host, smtp_port, smtp_tls, auth_user, auth_pass, smtp_auth_user, smtp_auth_pass
    }

    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        let email = form.email.trimmingCharacters(in: .whitespaces)
        let smtpHost = form.smtpHost.trimmingCharacters(in: .whitespaces)
        let sender = form.senderName.trimmingCharacters(in: .whitespaces)
        let user = form.user.trimmingCharacters(in: .whitespaces)
        let smtpUser = form.smtpUser.trimmingCharacters(in: .whitespaces)
        if kind == .test, let accountId { try c.encode(accountId, forKey: .accountId) }
        if kind != .test { try c.encode(form.name.trimmingCharacters(in: .whitespaces), forKey: .name) }
        if kind != .update { try c.encode(email, forKey: .email_address) }
        if kind != .test { try c.encode(sender.isEmpty ? nil : sender, forKey: .sender_name) }
        if form.serversLocked { return }
        try c.encode(form.imapHost.trimmingCharacters(in: .whitespaces), forKey: .imap_host)
        try c.encode(form.imapPort, forKey: .imap_port)
        try c.encode(form.skipTLSVerify, forKey: .imap_skip_tls_verify)
        if !smtpHost.isEmpty {
            try c.encode(smtpHost, forKey: .smtp_host)
            try c.encode(form.smtpPort, forKey: .smtp_port)
            try c.encode(form.smtpSecurity, forKey: .smtp_tls)
        } else if kind == .update {
            try c.encode(String?.none, forKey: .smtp_host)
        }
        try c.encode(user.isEmpty ? email : user, forKey: .auth_user)
        if !form.password.isEmpty { try c.encode(form.password, forKey: .auth_pass) }
        try c.encode(smtpUser.isEmpty ? nil : smtpUser, forKey: .smtp_auth_user)
        if !form.smtpPassword.isEmpty { try c.encode(form.smtpPassword, forKey: .smtp_auth_pass) }
    }
}

private struct RuleBody: Encodable, Sendable {
    var rule: SortRule

    init(_ rule: SortRule) { self.rule = rule }

    enum Keys: String, CodingKey { case name, accountId, conditionLogic, conditions, actions, enabled, stopProcessing }

    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encode(rule.name, forKey: .name)
        try c.encode(rule.accountId, forKey: .accountId)
        try c.encode(rule.conditionLogic, forKey: .conditionLogic)
        try c.encode(rule.conditions, forKey: .conditions)
        try c.encode(rule.actions, forKey: .actions)
        try c.encode(rule.enabled, forKey: .enabled)
        try c.encode(rule.stopProcessing, forKey: .stopProcessing)
    }
}

private struct AutoReplyBody: Encodable, Sendable {
    var reply: AutoReply

    init(_ reply: AutoReply) { self.reply = reply }

    enum Keys: String, CodingKey {
        case enabled, startDate, endDate, timeZone, subjectMode, subject, bodyText, intervalDays, mode
    }

    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encode(reply.enabled, forKey: .enabled)
        try c.encode(reply.startDate, forKey: .startDate)
        try c.encode(reply.endDate, forKey: .endDate)
        try c.encode(reply.timeZone, forKey: .timeZone)
        try c.encode(reply.subjectMode, forKey: .subjectMode)
        try c.encode(reply.subject, forKey: .subject)
        try c.encode(reply.bodyText, forKey: .bodyText)
        try c.encode(reply.intervalDays, forKey: .intervalDays)
        try c.encode(reply.mode, forKey: .mode)
    }
}
