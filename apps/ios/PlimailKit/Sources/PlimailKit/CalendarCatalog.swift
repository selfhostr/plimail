public import Foundation

// The list of calendars the "Agendas" sheet shows: every calendar of the user, hidden ones too, with the owner of
// those others share. Visibility is the server's `visible` flag (`PATCH /api/calendar/calendars/:id`), the same one
// the web's calendar list sets, so a calendar hidden here is hidden there. A calendar shared with the user has no
// such flag: it is always shown until the user stops following it.

public struct CalendarEntry: Sendable, Hashable, Identifiable {
    public enum Kind: Sendable, Hashable {
        /// A calendar of one of the user's CalDAV accounts.
        case own
        /// A read-only calendar fed by a `.ics` address.
        case subscription
        /// Someone else's calendar, shared with the user.
        case shared
    }

    /// The calendar's id.
    public var id: String
    public var accountId: String
    public var accountName: String
    public var name: String
    /// `#rrggbb`.
    public var color: String
    public var readOnly: Bool
    public var visible: Bool
    public var kind: Kind
    /// Who shares it; nil for the user's own calendars.
    public var owner: String?
    /// The share, to answer it or to stop following it.
    public var shareId: String?
    /// A share not accepted yet.
    public var pending: Bool

    public init(
        id: String, accountId: String = "", accountName: String = "", name: String, color: String,
        readOnly: Bool = false, visible: Bool = true, kind: Kind = .own, owner: String? = nil, shareId: String? = nil,
        pending: Bool = false
    ) {
        self.id = id
        self.accountId = accountId
        self.accountName = accountName
        self.name = name
        self.color = color
        self.readOnly = readOnly
        self.visible = visible
        self.kind = kind
        self.owner = owner
        self.shareId = shareId
        self.pending = pending
    }

    /// Whether the toggle can hide it: a pending share shows nothing yet, an accepted one cannot be hidden.
    public var canToggle: Bool { kind != .shared }
}

/// A section of the sheet.
public struct CalendarGroup: Sendable, Hashable, Identifiable {
    public var id: String
    public var title: String
    public var entries: [CalendarEntry]
}

public enum CalendarCatalog {
    public static let subscriptionsTitle = String(localized: "Abonnements", bundle: .module)
    public static let sharedTitle = String(localized: "Partagés avec moi", bundle: .module)

    private struct WireCalendar: Decodable {
        struct Subscription: Decodable {}
        var id: String
        var accountId: String
        var accountName: String
        var name: String
        var serverName: String?
        var displayName: String?
        var ignored: Bool
        var color: String
        var visible: Bool
        var readOnly: Bool
        var subscription: Subscription?
    }

    private struct WireShared: Decodable {
        var id: String
        var calendarId: String
        var name: String
        var color: String
        var ownerName: String?
        var ownerEmail: String
        var status: String
    }

    private struct SharedList: Decodable { var calendars: [WireShared] }

    /// `GET /api/calendar/calendars?all=1` and `GET /api/calendar/shared-with-me`, merged. The list of calendars also
    /// holds the accepted shares (under the owner); those come from the shares, which know the owner and the share.
    /// Calendars the user ignored in the settings of the web are left out.
    public static func entries(calendars: Data, shared: Data) throws -> [CalendarEntry] {
        let decoder = JSONDecoder()
        let wire = try decoder.decode([WireCalendar].self, from: calendars)
        let shares = try decoder.decode(SharedList.self, from: shared).calendars
        let sharedIds = Set(shares.map(\.calendarId))
        let mine = wire.filter { !$0.ignored && !sharedIds.contains($0.id) }.map { calendar in
            CalendarEntry(
                id: calendar.id, accountId: calendar.accountId, accountName: calendar.accountName,
                name: calendar.displayName?.nilIfEmpty ?? calendar.serverName?.nilIfEmpty ?? calendar.name,
                color: calendar.color, readOnly: calendar.readOnly, visible: calendar.visible,
                kind: calendar.subscription == nil ? .own : .subscription)
        }
        let others = shares.map { share in
            CalendarEntry(
                id: share.calendarId, name: share.name, color: share.color, readOnly: true, visible: true,
                kind: .shared, owner: share.ownerName?.nilIfEmpty ?? share.ownerEmail, shareId: share.id,
                pending: share.status == "pending")
        }
        return mine + others
    }

    /// One section per account in the order they come, then the `.ics` subscriptions, then what others share.
    public static func groups(_ entries: [CalendarEntry]) -> [CalendarGroup] {
        var result: [CalendarGroup] = []
        for entry in entries where entry.kind == .own {
            if let index = result.firstIndex(where: { $0.id == entry.accountId }) {
                result[index].entries.append(entry)
            } else {
                result.append(CalendarGroup(id: entry.accountId, title: entry.accountName, entries: [entry]))
            }
        }
        let subscriptions = entries.filter { $0.kind == .subscription }
        if !subscriptions.isEmpty {
            result.append(CalendarGroup(id: "subscriptions", title: subscriptionsTitle, entries: subscriptions))
        }
        let shared = entries.filter { $0.kind == .shared }
        if !shared.isEmpty {
            result.append(CalendarGroup(id: "shared", title: sharedTitle, entries: shared))
        }
        return result
    }
}
