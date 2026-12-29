public import Foundation
import HTTPTypes
internal import OpenAPIRuntime

// The colour an event may wear of its own instead of its calendar's (iCalendar COLOR, specs/api/calendar.md#event-colour):
// `color` on every occurrence, `eventColors` on each calendar of `calendar.listCalendars`, and `color` on a create or an
// update (null: the calendar's colour again). The OpenAPI document the client is generated from may predate them, so
// they are read from the answer's JSON beside the generated decoding and written into the request's JSON after the
// generated encoding (EventColorMiddleware). Every one of them is optional: a server that does not send them reads as
// "no colour of its own" and "no colour to offer", and the app then sends none.

public enum EventPalette {
    /// The fixed palette of the apps (`CALENDAR_COLORS` of the contract), `#rrggbb`.
    public static let colors = ["#4b6bff", "#2fd17c", "#f2b033", "#ef5b5b", "#a36bff", "#2cc4d6", "#ff7ab8", "#c9cdd3"]

    /// What VoiceOver says of a swatch: the palette's colours by name, any other by its hex.
    public static func name(of hex: String) -> String {
        switch hex.lowercased() {
        case "#4b6bff": String(localized: "Bleu", bundle: .module)
        case "#2fd17c": String(localized: "Vert", bundle: .module)
        case "#f2b033": String(localized: "Jaune", bundle: .module)
        case "#ef5b5b": String(localized: "Rouge", bundle: .module)
        case "#a36bff": String(localized: "Violet", bundle: .module)
        case "#2cc4d6": String(localized: "Turquoise", bundle: .module)
        case "#ff7ab8": String(localized: "Rose", bundle: .module)
        case "#c9cdd3": String(localized: "Gris", bundle: .module)
        default: String(localized: "Couleur \(hex.lowercased())", bundle: .module)
        }
    }

    /// `#rrggbb` in lowercase, else nil.
    static func normalized(_ value: Any?) -> String? {
        guard let text = (value as? String)?.trimmingCharacters(in: .whitespaces).lowercased(), text.count == 7,
            text.hasPrefix("#"), text.dropFirst().allSatisfy(\.isHexDigit)
        else { return nil }
        return text
    }
}

extension NewEvent {
    /// What a create or an update says of the event's own colour.
    public enum ColorChange: Sendable, Hashable, Codable {
        /// Nothing: `color` is left out of the request, the event keeps what it has.
        case unchanged
        /// `color: null`: the event wears its calendar's colour again.
        case calendar
        /// `color: "#rrggbb"`, one of the calendar's `eventColors`.
        case color(String)

        /// The change the editor's choice makes. `offered`: the calendar gave its `eventColors` (a server that knows
        /// event colours); without them nothing is sent. `original`: the event's colour before, nil for a new event
        /// or one wearing its calendar's.
        public static func between(original: String?, chosen: String?, isNew: Bool, offered: Bool) -> ColorChange {
            guard offered else { return .unchanged }
            let chosen = chosen?.lowercased()
            if isNew { return chosen.map(ColorChange.color) ?? .unchanged }
            if chosen == original?.lowercased() { return .unchanged }
            return chosen.map(ColorChange.color) ?? .calendar
        }

        /// The request's JSON with `color` set as the change says; the same bytes for `unchanged` or a body that is
        /// not a JSON object.
        func applied(to body: Data) -> Data {
            guard self != .unchanged,
                var object = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
            else { return body }
            switch self {
            case .unchanged: return body
            case .calendar: object["color"] = NSNull()
            case .color(let hex): object["color"] = hex
            }
            return (try? JSONSerialization.data(withJSONObject: object)) ?? body
        }
    }
}

/// What the answers of the agenda said of colours, beside their generated schemas.
struct EventColorSignals: Sendable, Equatable {
    /// The occurrences' own colours, by occurrence id; one wearing its calendar's is absent.
    var colors: [String: String] = [:]
    /// The colours an event of each calendar may be given, by calendar id; absent from a server that does not say.
    var eventColors: [String: [String]] = [:]

    static let listCalendars = "calendar_listCalendars"
    static let listEvents = "calendar_listEvents"
    static let writes: Set<String> = ["calendar_createEvent", "calendar_updateEvent"]

    /// Pure, so it is tested on its own. Anything unreadable is left out, never an error.
    static func parse(_ data: Data, operationID: String) -> EventColorSignals {
        var out = EventColorSignals()
        guard let json = try? JSONSerialization.jsonObject(with: data) else { return out }
        switch operationID {
        case listCalendars:
            for calendar in json as? [[String: Any]] ?? [] {
                guard let id = calendar["id"] as? String, let list = calendar["eventColors"] as? [Any] else { continue }
                out.eventColors[id] = list.compactMap { EventPalette.normalized($0) }
            }
        case listEvents:
            for occurrence in (json as? [String: Any])?["events"] as? [[String: Any]] ?? [] {
                guard let id = occurrence["id"] as? String, let color = EventPalette.normalized(occurrence["color"])
                else { continue }
                out.colors[id] = color
            }
        default:
            break
        }
        return out
    }
}

/// Where the answers of one call put what they say of colours, and what its request writes: the middleware reads
/// and writes only while a call asks it to.
final class EventColorCapture: @unchecked Sendable {
    @TaskLocal static var current: EventColorCapture?

    let change: NewEvent.ColorChange
    private let lock = NSLock()
    private var collected = EventColorSignals()

    init(change: NewEvent.ColorChange = .unchanged) {
        self.change = change
    }

    var signals: EventColorSignals { lock.withLock { collected } }

    func record(_ signals: EventColorSignals) {
        lock.withLock {
            collected.colors.merge(signals.colors) { _, new in new }
            collected.eventColors.merge(signals.eventColors) { _, new in new }
        }
    }
}

/// Writes `color` into the JSON of a create or an update, and reads the colours out of the answers of the calendars
/// and the events, handing the same bytes on to the generated decoding.
struct EventColorMiddleware: ClientMiddleware {
    func intercept(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String,
        next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        guard let capture = EventColorCapture.current else { return try await next(request, body, baseURL) }
        var request = request
        var body = body
        if EventColorSignals.writes.contains(operationID), capture.change != .unchanged, let sent = body {
            let data = capture.change.applied(to: try await Data(collecting: sent, upTo: .max))
            if request.headerFields[.contentLength] != nil { request.headerFields[.contentLength] = String(data.count) }
            body = HTTPBody(data)
        }
        let (response, responseBody) = try await next(request, body, baseURL)
        guard operationID == EventColorSignals.listCalendars || operationID == EventColorSignals.listEvents,
            response.status.code == 200, let responseBody
        else { return (response, responseBody) }
        let data = try await Data(collecting: responseBody, upTo: .max)
        capture.record(EventColorSignals.parse(data, operationID: operationID))
        return (response, HTTPBody(data))
    }
}

extension PlimailClient {
    /// Runs a generated call with `change` written into its request, and returns what its answer said of colours.
    func withEventColors<T>(
        _ change: NewEvent.ColorChange = .unchanged, _ call: () async throws -> T
    ) async throws -> (T, EventColorSignals) {
        let capture = EventColorCapture(change: change)
        let value = try await EventColorCapture.$current.withValue(capture) { try await call() }
        return (value, capture.signals)
    }
}

extension PlimailError {
    /// The code `create` and `update` throw when the server refuses the colour (400 `color_unavailable`): another
    /// calendar of the user took it meanwhile, or the event moved to a calendar that does not offer it.
    public static let colorUnavailable = "colorUnavailable"

    /// The code `update` throws when the event is wanted in a calendar of another account (400 `other_account`): it was left
    /// as it is.
    static let otherAccount = "otherAccount"

    public var isColorUnavailable: Bool {
        if case .rejected(let code, _) = self { return code == Self.colorUnavailable }
        return false
    }
}
