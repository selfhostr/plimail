public import Foundation
import HTTPTypes
internal import OpenAPIRuntime

// What the server knows and says beside the generated schemas: the live sync state of an account (`sync_status`),
// the trackers kept from a body (`trackersBlocked`, `trackersBlockedByKind`) and the replied, replied-all and
// forwarded marks of a message (`is_answered`, `is_replied_all`, `is_forwarded`). The OpenAPI document the client
// is generated from may predate them, so they are read from the answer's JSON beside the generated decoding, and
// every one of them is optional: a server that does not send them reads as "nothing to show".

/// The engine's live view of an account's sync (`sync_status`, specs/api/accounts.md#sync-status). Only the reason
/// code is kept, never the server's text: the app says it in its own words (`Reason.text`).
public struct AccountSyncStatus: Sendable, Hashable, Codable {
    /// The fixed reason codes of the contract (`SyncErrorReason`). A code this app does not know reads as `unknown`.
    public enum Reason: String, Sendable, Hashable, Codable, CaseIterable {
        case authRefused = "auth_refused"
        case oauthSignIn = "oauth_sign_in"
        case oauthApp = "oauth_app"
        case imapDisabled = "imap_disabled"
        case unreachable
        case connectionLost = "connection_lost"
        case timeout
        case tls
        case serverBusy = "server_busy"
        case unknown

        public init(code: String) { self = Reason(rawValue: code) ?? .unknown }

        /// What the app says of the failure.
        public var text: String {
            switch self {
            case .authRefused: String(localized: "Le serveur a refusé la connexion : vérifiez l'identifiant et le mot de passe.", bundle: .module)
            case .oauthSignIn: String(localized: "La connexion avec le fournisseur ne fonctionne plus : reconnectez le compte.", bundle: .module)
            case .oauthApp: String(localized: "Le fournisseur refuse l'application elle-même : un administrateur doit corriger sa configuration.", bundle: .module)
            case .imapDisabled: String(localized: "Le fournisseur accepte la connexion, mais l'accès IMAP est désactivé pour cette boîte.", bundle: .module)
            case .unreachable: String(localized: "Le serveur est injoignable : hôte inconnu, connexion refusée ou réseau indisponible.", bundle: .module)
            case .connectionLost: String(localized: "La connexion au serveur a été fermée ou interrompue.", bundle: .module)
            case .timeout: String(localized: "Le serveur n'a pas répondu à temps.", bundle: .module)
            case .tls: String(localized: "La connexion sécurisée a échoué : certificat ou protocole TLS.", bundle: .module)
            case .serverBusy: String(localized: "Le serveur refuse la connexion pour l'instant : trop de connexions ou limite atteinte.", bundle: .module)
            case .unknown: String(localized: "La synchronisation a échoué pour une autre raison.", bundle: .module)
            }
        }
    }

    /// The last successful sync.
    public var lastSuccessAt: Date?
    /// When the last sync failed; nil when the engine does not know, or when there is no error.
    public var lastErrorAt: Date?
    /// Why the last sync failed; nil once a sync succeeded again.
    public var lastErrorReason: Reason?

    public var hasError: Bool { lastErrorReason != nil }

    public init(lastSuccessAt: Date? = nil, lastErrorAt: Date? = nil, lastErrorReason: Reason? = nil) {
        self.lastSuccessAt = lastSuccessAt
        self.lastErrorAt = lastErrorAt
        self.lastErrorReason = lastErrorReason
    }

    /// From the `sync_status` object of an account; `last_error_message` (English) is left aside.
    init(json: [String: Any]) {
        let date = { (key: String) in (json[key] as? String).flatMap(PlimailClient.instant) }
        let reason = (json["last_error_reason"] as? String).map(Reason.init(code:))
        self.init(lastSuccessAt: date("last_success_at"), lastErrorAt: reason == nil ? nil : date("last_error_at"),
            lastErrorReason: reason)
    }
}

/// A reply, a reply to all or a forward of the message left (`\Answered`, `$ReplyAll`, `$Forwarded`).
public struct ReplyMarks: Sendable, Hashable, Codable {
    public var answered: Bool
    public var repliedAll: Bool
    public var forwarded: Bool

    public init(answered: Bool = false, repliedAll: Bool = false, forwarded: Bool = false) {
        self.answered = answered
        self.repliedAll = repliedAll
        self.forwarded = forwarded
    }

    /// Replied (to the sender or to all).
    public var replied: Bool { answered || repliedAll }
    public var isEmpty: Bool { !replied && !forwarded }

    /// The SF Symbols of the row, in reading order: the reply first, then the forward.
    public var symbols: [String] {
        var out: [String] = []
        if repliedAll {
            out.append("arrowshape.turn.up.left.2")
        } else if answered {
            out.append("arrowshape.turn.up.left")
        }
        if forwarded { out.append("arrowshape.turn.up.right") }
        return out
    }

    /// "Répondu", "Répondu à tous", "Transféré", "Répondu et transféré"...; nil for none.
    public var label: String? {
        let reply: String? = repliedAll ? String(localized: "Répondu à tous", bundle: .module) : answered ? String(localized: "Répondu", bundle: .module) : nil
        switch (reply, forwarded) {
        case (let reply?, true): return reply + String(localized: " et transféré", bundle: .module)
        case (let reply?, false): return reply
        case (nil, true): return String(localized: "Transféré", bundle: .module)
        case (nil, false): return nil
        }
    }

    /// From a message row (or a `message_flags` change): nil when it carries none of the three fields.
    init?(json: [String: Any]) {
        let answered = json["is_answered"] as? Bool
        let repliedAll = json["is_replied_all"] as? Bool
        let forwarded = json["is_forwarded"] as? Bool
        guard answered != nil || repliedAll != nil || forwarded != nil else { return nil }
        self.init(answered: answered ?? false, repliedAll: repliedAll ?? false, forwarded: forwarded ?? false)
    }

    /// The marks after a live change: only the fields it carries move.
    func applying(answered: Bool?, repliedAll: Bool?, forwarded: Bool?) -> ReplyMarks {
        var next = self
        if let answered { next.answered = answered }
        if let repliedAll { next.repliedAll = repliedAll }
        if let forwarded { next.forwarded = forwarded }
        return next
    }
}

/// The trackers kept from a body: open-tracking images never loaded and links stripped of their click-tracking
/// parameters. `pixels` and `links` are nil from a server that only gives the total.
public struct TrackerCount: Sendable, Hashable, Codable {
    public var total: Int
    public var pixels: Int?
    public var links: Int?

    public init(total: Int, pixels: Int? = nil, links: Int? = nil) {
        self.total = total
        self.pixels = pixels
        self.links = links
    }

    /// "1 traceur bloqué", "3 traceurs bloqués"; nil for none.
    public var label: String? {
        guard total > 0 else { return nil }
        return total == 1 ? String(localized: "1 traceur bloqué", bundle: .module) : String(localized: "\(total) traceurs bloqués", bundle: .module)
    }

    /// The split, when the server gives it: "2 images espions, 1 lien de suivi".
    public var detail: String? {
        guard let pixels, let links, pixels + links > 0 else { return nil }
        var parts: [String] = []
        if pixels > 0 { parts.append(pixels == 1 ? String(localized: "1 image espion", bundle: .module) : String(localized: "\(pixels) images espions", bundle: .module)) }
        if links > 0 { parts.append(links == 1 ? String(localized: "1 lien de suivi", bundle: .module) : String(localized: "\(links) liens de suivi", bundle: .module)) }
        return parts.joined(separator: ", ")
    }
}

/// What one answer said beside its generated schema.
struct ServerSignals: Sendable, Equatable {
    var syncStatus: [String: AccountSyncStatus] = [:]
    var marks: [String: ReplyMarks] = [:]
    var trackerKinds: (pixels: Int, links: Int)?
    /// `senderWarning` of a body (specs/api/mail-sender-verified.md).
    var senderWarning: Bool?

    static func == (a: ServerSignals, b: ServerSignals) -> Bool {
        a.syncStatus == b.syncStatus && a.marks == b.marks && a.trackerKinds?.pixels == b.trackerKinds?.pixels
            && a.trackerKinds?.links == b.trackerKinds?.links && a.senderWarning == b.senderWarning
    }

    /// The rows with the marks the answer gave them.
    func marked(_ rows: [MessageSummary]) -> [MessageSummary] {
        rows.map { row in
            var row = row
            row.replyMarks = marks[row.id]
            return row
        }
    }

    /// The operations whose answers carry them.
    static let operations: Set<String> = [
        "accounts_list", "mail_listMessages", "mail_getThread", "search_messages", "mail_getMessage", "mail_getBody",
    ]

    /// Pure, so it is tested on Linux too. Anything unreadable is left out, never an error.
    static func parse(_ data: Data, operationID: String) -> ServerSignals {
        var out = ServerSignals()
        guard let json = try? JSONSerialization.jsonObject(with: data) else { return out }
        switch operationID {
        case "accounts_list":
            for account in json as? [[String: Any]] ?? [] {
                guard let id = account["id"] as? String, let status = account["sync_status"] as? [String: Any] else {
                    continue
                }
                out.syncStatus[id] = AccountSyncStatus(json: status)
            }
        case "mail_getBody":
            if let kinds = (json as? [String: Any])?["trackersBlockedByKind"] as? [String: Any],
                let pixels = kinds["pixels"] as? Int, let links = kinds["links"] as? Int
            {
                out.trackerKinds = (pixels, links)
            }
            out.senderWarning = (json as? [String: Any])?["senderWarning"] as? Bool
        default:
            collectMarks(json, into: &out.marks, depth: 0)
        }
        return out
    }

    /// The message rows of a list, a thread, a search or one message: any object with an `id` and `is_read`.
    private static func collectMarks(_ value: Any, into marks: inout [String: ReplyMarks], depth: Int) {
        guard depth < 4 else { return }
        if let object = value as? [String: Any] {
            if let id = object["id"] as? String, object["is_read"] != nil {
                if let found = ReplyMarks(json: object) { marks[id] = found }
                return
            }
            for child in object.values { collectMarks(child, into: &marks, depth: depth + 1) }
        } else if let array = value as? [Any] {
            for child in array { collectMarks(child, into: &marks, depth: depth + 1) }
        }
    }
}

/// Where the answers of one call put what they say: the middleware writes only while a call listens.
final class SignalCapture: @unchecked Sendable {
    @TaskLocal static var current: SignalCapture?

    private let lock = NSLock()
    private var collected = ServerSignals()

    var signals: ServerSignals { lock.withLock { collected } }

    func record(_ signals: ServerSignals) {
        lock.withLock {
            collected.syncStatus.merge(signals.syncStatus) { _, new in new }
            collected.marks.merge(signals.marks) { _, new in new }
            if let kinds = signals.trackerKinds { collected.trackerKinds = kinds }
            if let warning = signals.senderWarning { collected.senderWarning = warning }
        }
    }
}

/// Reads the answer's JSON once more for `ServerSignals`, when a call listens (`PlimailClient.withSignals`), and
/// hands the same bytes on to the generated decoding.
struct SignalsMiddleware: ClientMiddleware {
    func intercept(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String,
        next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        let (response, responseBody) = try await next(request, body, baseURL)
        guard let capture = SignalCapture.current, ServerSignals.operations.contains(operationID),
            response.status.code == 200, let responseBody
        else { return (response, responseBody) }
        let data = try await Data(collecting: responseBody, upTo: .max)
        capture.record(ServerSignals.parse(data, operationID: operationID))
        return (response, HTTPBody(data))
    }
}

extension PlimailClient {
    /// Runs a generated call and returns what its answer said beside the schema.
    func withSignals<T>(_ call: () async throws -> T) async throws -> (T, ServerSignals) {
        let capture = SignalCapture()
        let value = try await SignalCapture.$current.withValue(capture) { try await call() }
        return (value, capture.signals)
    }
}

extension MessageSummary {
    /// Applies a live change of the server (`message_flags`): only the fields it carries move.
    public mutating func apply(_ change: LiveEvent.FlagChange) {
        if let read = change.isRead { isRead = read }
        if let starred = change.isStarred { isStarred = starred }
        if let labels = change.labels { self.labels = labels }
        if change.changesReplyMarks {
            replyMarks = (replyMarks ?? ReplyMarks()).applying(
                answered: change.isAnswered, repliedAll: change.isRepliedAll, forwarded: change.isForwarded)
        }
    }
}

extension MessageDetail {
    /// Applies a live change of the server (`message_flags`) to the reader's headers.
    public mutating func apply(_ change: LiveEvent.FlagChange) {
        if let read = change.isRead { isRead = read }
        if let starred = change.isStarred { isStarred = starred }
        if let labels = change.labels { self.labels = labels }
        if change.changesReplyMarks {
            replyMarks = (replyMarks ?? ReplyMarks()).applying(
                answered: change.isAnswered, repliedAll: change.isRepliedAll, forwarded: change.isForwarded)
        }
    }
}

extension LiveEvent.FlagChange {
    var changesReplyMarks: Bool { isAnswered != nil || isRepliedAll != nil || isForwarded != nil }
}
