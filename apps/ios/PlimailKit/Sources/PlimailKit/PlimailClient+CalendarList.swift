public import Foundation

// Which calendars the agenda shows, and which ones the user follows. Plain JSON calls (see `manageCall`).

extension PlimailClient {
    /// Every calendar of the user, hidden ones too, with the shares waiting for an answer.
    public func calendarEntries() async throws -> [CalendarEntry] {
        let calendars = try await manageCall("GET", ["calendar", "calendars"], query: [URLQueryItem(name: "all", value: "1")])
        let shared = try await manageCall("GET", ["calendar", "shared-with-me"])
        return try CalendarCatalog.entries(calendars: calendars, shared: shared)
    }

    /// Shows or hides a calendar of an account or a subscription, on the server: the web follows.
    public func setCalendarVisible(id: String, _ visible: Bool) async throws {
        struct Body: Encodable, Sendable { var visible: Bool }
        _ = try await manageCall("PATCH", ["calendar", "calendars", id], body: Body(visible: visible))
    }

    /// Subscribes to a `.ics` address (`https://` or `webcal://`); the server names it after the feed when `name` is nil.
    public func subscribeCalendar(url: String, name: String? = nil) async throws {
        struct Body: Encodable, Sendable {
            var url: String
            var name: String?
        }
        _ = try await manageCall("POST", ["calendar", "subscriptions"], body: Body(url: url, name: name))
    }

    /// Removes a subscription to a `.ics` address.
    public func unsubscribeCalendar(id: String) async throws {
        _ = try await manageCall("DELETE", ["calendar", "calendars", id])
    }

    /// Accepts or declines a calendar someone shared (`shareId` is the share's id).
    public func answerShare(shareId: String, accept: Bool) async throws {
        struct Body: Encodable, Sendable { var accept: Bool }
        _ = try await manageCall("POST", ["calendar", "shared-with-me", shareId], body: Body(accept: accept))
    }

    /// Stops following a calendar someone shared; the owner keeps it.
    public func leaveShare(shareId: String) async throws {
        _ = try await manageCall("DELETE", ["calendar", "shared-with-me", shareId])
    }
}
