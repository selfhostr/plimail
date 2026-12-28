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

    /// The signature as it reads in the message, its images where they stand: what the composer shows under the
    /// text (the web's `signatureParts`). Only the images a preview may draw are kept (`SignatureImageSource`).
    public var parts: [SignaturePart] { HTMLText.parts(html) }

    /// The HTML the API stores for text typed on the phone.
    public static func html(fromPlain text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .map { "<div>" + (($0.isEmpty) ? "<br>" : HTMLText.escape(String($0))) + "</div>" }
            .joined()
    }
}

/// Where a signature image comes from: one of this server's uploads (`/api/signature-images/<uuid>`, loaded with
/// the app's credential), a raster `data:` picture kept in the HTML, or an `https:` address. The server sends
/// all three with the message; anything else is left out of the signature, here as on the web.
public enum SignatureImageSource: Sendable, Hashable {
    case uploaded(id: String)
    case data(Data)
    case remote(URL)

    public init?(src: String) {
        let src = src.trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = src.lowercased()
        let uploaded = "/api/signature-images/"
        if lower.hasPrefix(uploaded) {
            let id = String(src.dropFirst(uploaded.count))
            guard Self.isUUID(id) else { return nil }
            self = .uploaded(id: id.lowercased())
        } else if lower.hasPrefix("data:") {
            // Raster kinds only, never SVG (it can carry script), as `isRasterDataUrl` on the web.
            guard let comma = src.firstIndex(of: ","),
                src[..<comma].lowercased().range(
                    of: "^data:image/(png|jpe?g|gif|webp);base64$", options: .regularExpression) != nil,
                let data = Data(base64Encoded: String(src[src.index(after: comma)...]), options: .ignoreUnknownCharacters),
                !data.isEmpty
            else { return nil }
            self = .data(data)
        } else if lower.hasPrefix("https://"), !src.contains(where: \.isWhitespace), let url = URL(string: src),
            url.host()?.isEmpty == false
        {
            self = .remote(url)
        } else {
            return nil
        }
    }

    static func isUUID(_ text: String) -> Bool {
        text.range(
            of: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
            options: .regularExpression) != nil
    }
}

/// A piece of a signature as the composer shows it: lines of text, or an image at the size it goes at.
public enum SignaturePart: Sendable, Hashable {
    case text(String)
    /// `width` and `height` are the pixels its attributes give, nil when they give none.
    case image(SignatureImageSource, alt: String, width: Int?, height: Int?)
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

/// The hours the agenda counts as work (`workingHours`): whole hours, `0 <= start < end <= 24`, in the calendar's
/// time zone. Saturday and Sunday are never worked.
public struct WorkingHours: Sendable, Hashable {
    public var start: Int
    public var end: Int

    public static let standard = WorkingHours(start: 8, end: 18)

    /// Out of range or `start >= end`: the standard hours (the server refuses such a value too).
    public init(start: Int, end: Int) {
        if (0..<24).contains(start), (1...24).contains(end), start < end {
            self.start = start
            self.end = end
        } else {
            self.start = 8
            self.end = 18
        }
    }

    /// Saturday and Sunday (`Calendar.component(.weekday)`: 1 is Sunday, 7 Saturday): never worked.
    public static func isWeekend(weekday: Int) -> Bool { weekday == 1 || weekday == 7 }

    /// The hours of a day the grid tints: the whole day at the weekend, else before the start and from the end.
    public func offHours(weekday: Int) -> [Range<Int>] {
        if Self.isWeekend(weekday: weekday) { return [0..<24] }
        return [0..<start, end..<24].filter { !$0.isEmpty }
    }

    /// The hours of a day where the grid draws a thin line, the limits of the work: none at the weekend, nor at
    /// the top or bottom of the day.
    public func limits(weekday: Int) -> [Int] {
        if Self.isWeekend(weekday: weekday) { return [] }
        return [start, end].filter { $0 > 0 && $0 < 24 }
    }

    /// The start can go up to one hour before the end, the end down to one hour after the start.
    public var startChoices: ClosedRange<Int> { 0...(end - 1) }
    public var endChoices: ClosedRange<Int> { (start + 1)...24 }
}

/// What the mail screens follow of the user's preferences, as the web does.
public struct MailPreferences: Sendable, Hashable {
    /// The clock of every time shown (`timeFormat`): the phone's, 24 or 12 hours.
    public var timeFormat: TimeFormat
    /// « Garder les conversations ensemble » (`keepConversationsTogether`): a frame per conversation in the list, a row
    /// per mail. Absent reads as on; a server that does not know it sends no conversations, and the list stays flat.
    public var keepConversationsTogether: Bool
    public var workingHours: WorkingHours
    /// The reminder every event gets (`eventReminderMinutes`), in minutes before its start; 0 off.
    public var eventReminderMinutes: Int

    /// The choices of Réglages › Agenda › Rappel par défaut, as the server takes them.
    public static let eventReminderChoices = [0, 5, 10, 15, 30, 60, 120, 1440]
    /// What a user who never chose gets: an hour before.
    public static let defaultEventReminderMinutes = 60

    /// "Aucun", "15 min avant", "1 h avant", "1 jour avant".
    public static func eventReminderLabel(_ minutes: Int) -> String {
        minutes <= 0 ? String(localized: "Aucun", bundle: .module) : EventReminder.offsetLabel(minutes)
    }

    public init(
        timeFormat: TimeFormat = .auto, keepConversationsTogether: Bool = true, workingHours: WorkingHours = .standard,
        eventReminderMinutes: Int = MailPreferences.defaultEventReminderMinutes
    ) {
        self.eventReminderMinutes = eventReminderMinutes
        self.timeFormat = timeFormat
        self.keepConversationsTogether = keepConversationsTogether
        self.workingHours = workingHours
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
                    timeFormat: TimeFormat(preference: preferences.timeFormat?.rawValue),
                    keepConversationsTogether: preferences.keepConversationsTogether ?? true,
                    workingHours: preferences.workingHours.map {
                        WorkingHours(start: Int($0.start), end: Int($0.end))
                    } ?? .standard,
                    eventReminderMinutes: preferences.eventReminderMinutes.map { Int($0) }
                        ?? MailPreferences.defaultEventReminderMinutes)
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

    public func setKeepConversationsTogether(_ together: Bool) async throws {
        try await patchPreferences(["keepConversationsTogether": together])
    }

    /// Written as one block, as the server takes it.
    public func setWorkingHours(_ hours: WorkingHours) async throws {
        let value: [String: any Sendable] = ["start": hours.start, "end": hours.end]
        try await patchPreferences(["workingHours": value])
    }

    /// 0 turns the default reminder off; the server refuses a value that is not one of the choices.
    public func setEventReminderMinutes(_ minutes: Int) async throws {
        try await patchPreferences(["eventReminderMinutes": minutes])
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

    /// Stands for an image in the text while its lines are read; the signature's own are dropped first.
    static let slot = "\u{FFFC}"

    /// The signature's text with its images where they stand: each image the preview may draw becomes a slot,
    /// the others vanish, the text is read as `plain`, then cut at the slots.
    static func parts(_ html: String) -> [SignaturePart] {
        let source = html.replacingOccurrences(of: slot, with: "")
        guard let tags = try? NSRegularExpression(pattern: "<img\\b[^>]*>", options: .caseInsensitive) else {
            return [.text(plain(source))]
        }
        var images: [SignaturePart] = []
        var marked = ""
        var last = source.startIndex
        for match in tags.matches(in: source, range: NSRange(source.startIndex..., in: source)) {
            guard let range = Range(match.range, in: source) else { continue }
            marked += source[last..<range.lowerBound]
            last = range.upperBound
            let tag = String(source[range])
            guard let src = attribute("src", of: tag), let image = SignatureImageSource(src: unescape(src)) else {
                continue
            }
            images.append(
                .image(
                    image, alt: unescape(attribute("alt", of: tag) ?? ""), width: pixels(attribute("width", of: tag)),
                    height: pixels(attribute("height", of: tag))))
            marked += slot
        }
        marked += source[last...]
        var out: [SignaturePart] = []
        for (index, piece) in plain(marked).components(separatedBy: slot).enumerated() {
            if index > 0, index - 1 < images.count { out.append(images[index - 1]) }
            let text = piece.trimmingCharacters(in: .whitespacesAndNewlines)
            if !text.isEmpty { out.append(.text(text)) }
        }
        return out
    }

    /// The value of `name` in one tag: double-quoted, single-quoted or bare.
    static func attribute(_ name: String, of tag: String) -> String? {
        let pattern = "\\s" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))"
        guard let regex = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive),
            let match = regex.firstMatch(in: tag, range: NSRange(tag.startIndex..., in: tag))
        else { return nil }
        for group in 1...3 {
            if let range = Range(match.range(at: group), in: tag) { return String(tag[range]) }
        }
        return nil
    }

    /// A `width` or `height` attribute as the pixels it gives (`120`, `120px`), nil when it gives none.
    static func pixels(_ value: String?) -> Int? {
        guard let value else { return nil }
        var digits = value.trimmingCharacters(in: .whitespaces)
        if digits.lowercased().hasSuffix("px") { digits.removeLast(2) }
        guard digits.count <= 4, let n = Int(digits), n > 0 else { return nil }
        return n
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
