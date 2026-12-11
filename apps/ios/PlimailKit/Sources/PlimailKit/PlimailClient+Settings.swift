public import Foundation
internal import OpenAPIRuntime
public import PlimailWidgetData

// The calls of the settings screens: signatures, the lock PIN and the user's preferences (quiet hours, the
// delay of the automatic lock).

/// One of the user's signatures (`Signature`): a name and its HTML.
public struct MailSignature: Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var html: String

    public init(id: String, name: String, html: String) {
        self.id = id
        self.name = name
        self.html = html
    }

    /// The text of the signature, one line per block; what the app edits.
    public var plainText: String { HTMLText.plain(html) }

    /// Whether the app can edit it without losing anything: paragraphs and breaks only, no image, link or style.
    public var isSimple: Bool { HTMLText.isSimple(html) }

    /// The HTML the API stores for text typed on the phone.
    public static func html(fromPlain text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .map { "<div>" + (($0.isEmpty) ? "<br>" : HTMLText.escape(String($0))) + "</div>" }
            .joined()
    }
}

/// The hours when the user wants no notification (`QuietHours`).
public struct QuietHours: Sendable, Hashable {
    public var enabled: Bool
    /// `HH:mm`.
    public var start: String
    public var end: String
    /// 0 (Sunday) to 6.
    public var days: [Int]
    public var timezone: String

    public init(
        enabled: Bool = false, start: String = "22:00", end: String = "07:00", days: [Int] = Array(0...6),
        timezone: String = TimeZone.current.identifier
    ) {
        self.enabled = enabled
        self.start = start
        self.end = end
        self.days = days
        self.timezone = timezone
    }
}

/// The preferences the apps show.
public struct UserSettings: Sendable, Hashable {
    /// Minutes of inactivity before the lock; 0 or nil: never. The API may hold it as text (`"30"`).
    public var autoLockMinutes: Int?
    public var quietHours: QuietHours

    public init(autoLockMinutes: Int? = nil, quietHours: QuietHours = QuietHours()) {
        self.autoLockMinutes = autoLockMinutes
        self.quietHours = quietHours
    }
}

/// What the mail screens follow of the user's preferences, as the web does.
public struct MailPreferences: Sendable, Hashable {
    /// The sender's address beside their name, in the list and in the reader, so that a display name cannot pass
    /// for someone else's (`showSenderAddress`, on unless the user turned it off).
    public var showSenderAddress: Bool
    /// The clock of every time shown (`timeFormat`): the phone's, 24 or 12 hours.
    public var timeFormat: TimeFormat

    public init(showSenderAddress: Bool = true, timeFormat: TimeFormat = .auto) {
        self.showSenderAddress = showSenderAddress
        self.timeFormat = timeFormat
    }
}

extension PlimailClient {
    // MARK: Signatures

    public func signatures() async throws -> [MailSignature] {
        try await signedIn {
            switch try await client.signaturesList() {
            case .ok(let ok): return try ok.body.json.map { MailSignature(id: $0.id, name: $0.name, html: $0.html) }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func createSignature(name: String, html: String) async throws -> MailSignature {
        try await signedIn {
            switch try await client.signaturesCreate(body: .json(.init(name: name, html: html))) {
            case .created(let r):
                let s = try r.body.json
                return MailSignature(id: s.id, name: s.name, html: s.html)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case .conflict(let r): throw PlimailError.rejected("conflict", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Renames it and/or replaces its HTML (nil leaves it as it is).
    public func updateSignature(id: String, name: String? = nil, html: String? = nil) async throws {
        try await signedIn {
            switch try await client.signaturesUpdate(path: .init(id: id), body: .json(.init(name: name, html: html))) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func deleteSignature(id: String) async throws {
        try await signedIn {
            switch try await client.signaturesDelete(path: .init(id: id)) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The signature an account (or one of its aliases) writes with; nil: none.
    public func assignSignature(accountId: String, aliasId: String? = nil, signatureId: String?) async throws {
        try await signedIn {
            let body = Components.Schemas.AssignSignatureBody(
                accountId: accountId, aliasId: aliasId, signatureId: signatureId)
            switch try await client.signaturesAssign(body: .json(body)) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    // MARK: Preferences

    public func settings() async throws -> UserSettings {
        try await signedIn {
            switch try await client.authGetPreferences() {
            case .ok(let ok):
                let preferences = try ok.body.json
                let quiet = preferences.quietHours.map {
                    QuietHours(enabled: $0.enabled, start: $0.start, end: $0.end, days: $0.days, timezone: $0.timezone)
                }
                return UserSettings(
                    autoLockMinutes: preferences.autoLockMinutes.flatMap { Int($0.trimmingCharacters(in: .whitespaces)) },
                    quietHours: quiet ?? QuietHours())
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func mailPreferences() async throws -> MailPreferences {
        try await signedIn {
            switch try await client.authGetPreferences() {
            case .ok(let ok):
                let preferences = try ok.body.json
                return MailPreferences(
                    showSenderAddress: preferences.showSenderAddress ?? true,
                    timeFormat: TimeFormat(preference: preferences.timeFormat?.rawValue))
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func setAutoLock(minutes: Int) async throws {
        try await patchPreferences(["autoLockMinutes": minutes])
    }

    public func setTimeFormat(_ format: TimeFormat) async throws {
        try await patchPreferences(["timeFormat": format.rawValue])
    }

    public func setQuietHours(_ hours: QuietHours) async throws {
        let value: [String: any Sendable] = [
            "enabled": hours.enabled, "start": hours.start, "end": hours.end, "days": hours.days,
            "timezone": hours.timezone,
        ]
        try await patchPreferences(["quietHours": value])
    }

    func patchPreferences(_ values: [String: any Sendable]) async throws {
        try await signedIn {
            let patch = try Components.Schemas.PreferencesPatch(
                additionalProperties: values.mapValues { try OpenAPIValueContainer(unvalidatedValue: $0) })
            switch try await client.authPatchPreferences(body: .json(patch)) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    // MARK: Notifications per account

    /// The accounts whose new mail notifies nowhere (`notifications_muted`, the switch the web shows in
    /// Réglages › Notifications). The server reads it before every push, so it holds for the phone and the computer.
    public func mutedAccountIds() async throws -> Set<String> {
        try await signedIn {
            switch try await client.accountsList() {
            case .ok(let ok): return Set(try ok.body.json.filter(\.notificationsMuted).map(\.id))
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Turns the account's notifications on or off. A partial update: only `notifications_muted` is sent.
    public func setNotifications(accountId: String, on: Bool) async throws {
        try await signedIn {
            switch try await client.accountsUpdate(
                path: .init(id: accountId), body: .json(.init(notificationsMuted: !on)))
            {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    // MARK: Lock PIN

    /// Sets or changes the PIN of the server-side screen lock; `currentPin` when one is already set.
    public func setLockPin(_ pin: String, currentPin: String? = nil) async throws {
        try await signedIn {
            switch try await client.authSetLockPin(body: .json(.init(pin: pin, currentPin: currentPin))) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case .forbidden(let r): throw PlimailError.rejected("forbidden", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func removeLockPin(currentPin: String?) async throws {
        try await signedIn {
            switch try await client.authRemoveLockPin(body: .json(.init(currentPin: currentPin))) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .forbidden(let r): throw PlimailError.rejected("forbidden", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }
}

/// Just enough HTML to show and write a signature as text.
enum HTMLText {
    static func escape(_ text: String) -> String {
        text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
    }

    static func unescape(_ text: String) -> String {
        [("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&nbsp;", " "), ("&amp;", "&")]
            .reduce(text) { $0.replacingOccurrences(of: $1.0, with: $1.1) }
    }

    /// Block ends and `<br>` become line breaks, other tags vanish.
    static func plain(_ html: String) -> String {
        // The `<br>` that only holds an empty block open is not a second break.
        var text = html.replacingOccurrences(
            of: "<br\\s*/?>\\s*(</(?:div|p)>)", with: "$1", options: [.regularExpression, .caseInsensitive])
        for pattern in ["<br\\s*/?>", "</(div|p|li|tr|h[1-6])>"] {
            text = text.replacingOccurrences(of: pattern, with: "\n", options: [.regularExpression, .caseInsensitive])
        }
        text = text.replacingOccurrences(of: "<[^>]*>", with: "", options: .regularExpression)
        text = unescape(text)
        while text.hasSuffix("\n") { text.removeLast() }
        return text
    }

    /// Only div, p and br without attributes: nothing the text editor would drop.
    static func isSimple(_ html: String) -> Bool {
        let allowed: Set<String> = ["div", "p", "br"]
        guard let tags = try? NSRegularExpression(pattern: "</?([a-zA-Z][a-zA-Z0-9]*)([^>]*)>") else { return false }
        let range = NSRange(html.startIndex..., in: html)
        for match in tags.matches(in: html, range: range) {
            guard let name = Range(match.range(at: 1), in: html) else { return false }
            if !allowed.contains(html[name].lowercased()) { return false }
            if let rest = Range(match.range(at: 2), in: html),
                !["", "/"].contains(html[rest].trimmingCharacters(in: .whitespaces))
            { return false }
        }
        return true
    }
}
