import AppIntents
import PlimailWidgetData
import SwiftUI
import WidgetKit

// The home screen widgets: the agenda only, "Aujourd'hui" and "Semaine", small and medium. They read the snapshot
// the app writes into the App Group's container (WidgetSnapshot) and nothing else: no network, no credential. A tap
// opens the Agenda on a plimail-widget:// link (WidgetLink).

@main
struct PlimailWidgets: WidgetBundle {
    var body: some Widget {
        TodayWidget()
        WeekWidget()
    }
}

// MARK: Configuration

/// Every account's calendars, or only those of the accounts chosen.
enum AccountScope: String, AppEnum {
    case every
    case chosen

    static var typeDisplayRepresentation: TypeDisplayRepresentation { "Comptes" }
    static var caseDisplayRepresentations: [AccountScope: DisplayRepresentation] {
        [.every: "Tous", .chosen: "Certains"]
    }
}

/// A CalDAV account, as the calendars the app last wrote name it.
struct CalendarAccountEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation { "Compte" }
    static var defaultQuery: CalendarAccountQuery { CalendarAccountQuery() }

    let id: String
    let name: String

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }

    /// The accounts of the calendars, in their order; a shared calendar has none.
    static func choices() -> [CalendarAccountEntity] {
        var seen = Set<String>()
        var result: [CalendarAccountEntity] = []
        for calendar in WidgetSnapshotStore.main.load()?.calendars ?? [] where !calendar.shared {
            guard let id = calendar.accountId, seen.insert(id.lowercased()).inserted else { continue }
            result.append(CalendarAccountEntity(id: id, name: calendar.accountName ?? String(localized: "Agenda")))
        }
        return result
    }
}

struct CalendarAccountQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [CalendarAccountEntity] {
        let choices = CalendarAccountEntity.choices()
        return identifiers.compactMap { id in choices.first { $0.id.lowercased() == id.lowercased() } }
    }

    func suggestedEntities() async throws -> [CalendarAccountEntity] {
        CalendarAccountEntity.choices()
    }
}

/// A calendar to tick.
struct CalendarEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation { "Calendrier" }
    static var defaultQuery: CalendarQuery { CalendarQuery() }

    let id: String
    let name: String
    /// The account's name, or who shares it.
    let detail: String?
    let shared: Bool

    var displayRepresentation: DisplayRepresentation {
        detail.map { DisplayRepresentation(title: "\(name)", subtitle: "\($0)") } ?? DisplayRepresentation(title: "\(name)")
    }

    init(_ calendar: WidgetSnapshot.AgendaCalendar) {
        id = calendar.id
        name = calendar.name
        detail = calendar.shared ? calendar.owner : calendar.accountName
        shared = calendar.shared
    }

    static func choices() -> [CalendarEntity] {
        (WidgetSnapshotStore.main.load()?.calendars ?? []).map(CalendarEntity.init)
    }
}

struct CalendarQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [CalendarEntity] {
        let choices = CalendarEntity.choices()
        return identifiers.compactMap { id in choices.first { $0.id.lowercased() == id.lowercased() } }
    }

    /// One section per account, then the calendars shared with the user in their own.
    func suggestedEntities() async throws -> IntentItemCollection<CalendarEntity> {
        let choices = CalendarEntity.choices()
        var accounts: [String] = []
        var byAccount: [String: [CalendarEntity]] = [:]
        for calendar in choices where !calendar.shared {
            let account = calendar.detail ?? String(localized: "Agenda")
            if byAccount[account] == nil { accounts.append(account) }
            byAccount[account, default: []].append(calendar)
        }
        var sections = accounts.map { account in
            IntentItemSection<CalendarEntity>(
                "\(account)", items: (byAccount[account] ?? []).map { IntentItem($0, title: "\($0.name)") })
        }
        let shared = choices.filter(\.shared)
        if !shared.isEmpty {
            sections.append(
                IntentItemSection<CalendarEntity>(
                    "Partagés avec moi",
                    items: shared.map { calendar in
                        if let owner = calendar.detail {
                            return IntentItem(calendar, title: "\(calendar.name)", subtitle: "\(owner)")
                        }
                        return IntentItem(calendar, title: "\(calendar.name)")
                    }))
        }
        return IntentItemCollection(sections: sections)
    }
}

struct AgendaIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Agenda"

    @Parameter(title: "Comptes", default: .every)
    var scope: AccountScope

    @Parameter(title: "Comptes choisis")
    var accounts: [CalendarAccountEntity]?

    /// None ticked: every calendar of the accounts chosen, and the shared ones.
    @Parameter(title: "Calendriers")
    var calendars: [CalendarEntity]?

    static var parameterSummary: some ParameterSummary {
        When(\.$scope, .equalTo, AccountScope.chosen) {
            Summary {
                \.$scope
                \.$accounts
                \.$calendars
            }
        } otherwise: {
            Summary {
                \.$scope
                \.$calendars
            }
        }
    }

    var filter: WidgetAgendaFilter {
        WidgetAgendaFilter(
            accountIds: scope == .chosen ? Set((accounts ?? []).map(\.id)) : nil,
            calendarIds: calendars.map { Set($0.map(\.id)) })
    }
}

// MARK: Timeline

struct AgendaEntry: TimelineEntry {
    let date: Date
    let state: SnapshotState
    let filter: WidgetAgendaFilter
}

enum SnapshotState: Sendable {
    /// No App Group on this build: the app cannot share anything.
    case unavailable
    /// Nothing written yet, or signed out.
    case empty
    case ready(WidgetSnapshot)

    static func read() -> SnapshotState {
        let store = WidgetSnapshotStore.main
        guard store.isAvailable else { return .unavailable }
        return store.load().map { SnapshotState.ready($0) } ?? SnapshotState.empty
    }

    /// The widget gallery shows a sample agenda rather than an invitation to open the app.
    static func forGallery() -> SnapshotState {
        if case .ready(let snapshot) = read(), snapshot.events?.isEmpty == false { return .ready(snapshot) }
        return .ready(SampleSnapshot.value)
    }
}

struct AgendaProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> AgendaEntry {
        AgendaEntry(date: .now, state: .ready(SampleSnapshot.value), filter: .everything)
    }

    func snapshot(for configuration: AgendaIntent, in context: Context) async -> AgendaEntry {
        AgendaEntry(
            date: .now, state: context.isPreview ? SnapshotState.forGallery() : SnapshotState.read(),
            filter: configuration.filter)
    }

    /// An entry now, at each start and end of the coming events (one goes "En cours", one leaves) and at midnight
    /// (the date, the week's first column); then WidgetKit asks again.
    func timeline(for configuration: AgendaIntent, in context: Context) async -> Timeline<AgendaEntry> {
        let now = Date.now
        let state = SnapshotState.read()
        var dates = [now]
        if case .ready(let snapshot) = state {
            dates += snapshot.agendaChanges(after: now, limit: 8)
        }
        let calendar = Calendar.current
        if let midnight = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) {
            dates.append(midnight)
        }
        let entries = Array(Set(dates)).sorted().prefix(16).map {
            AgendaEntry(date: $0, state: state, filter: configuration.filter)
        }
        return Timeline(entries: entries, policy: .atEnd)
    }
}

// MARK: Widgets

/// The date in a disc and the next events as cards. Its kind is the former "À venir" one.
struct TodayWidget: Widget {
    static let kind = "PlimailAgenda"

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: Self.kind, intent: AgendaIntent.self, provider: AgendaProvider()) { entry in
            TodayWidgetView(entry: entry)
        }
        .configurationDisplayName("Aujourd'hui")
        .description("La date du jour et vos prochains événements, dans la couleur de leur calendrier.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

/// The seven days to come as columns of bars, and the next events as cards.
struct WeekWidget: Widget {
    static let kind = "PlimailWeek"

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: Self.kind, intent: AgendaIntent.self, provider: AgendaProvider()) { entry in
            WeekWidgetView(entry: entry)
        }
        .configurationDisplayName("Semaine")
        .description("Les sept prochains jours d'un coup d'œil, puis ce qui vient ensuite.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

/// What the gallery and the placeholder draw (the placeholder is shown redacted).
enum SampleSnapshot {
    static let value: WidgetSnapshot = {
        let now = Date.now
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: now)
        func at(_ day: Int, _ hour: Double) -> Date {
            today.addingTimeInterval(Double(day) * 86_400 + hour * 3_600)
        }
        let soon = max(now.addingTimeInterval(1_800), at(0, 9))
        let work = "00000000-0000-4000-8000-0000000000a1"
        let home = "00000000-0000-4000-8000-0000000000a2"
        let shared = "00000000-0000-4000-8000-0000000000a3"
        let calendars: [WidgetSnapshot.AgendaCalendar] = [
            .init(id: work, name: "Travail", color: "#7da9ff", accountId: "a1", accountName: "Bureau", shared: false),
            .init(id: home, name: "Maison", color: "#2fd17c", accountId: "a2", accountName: "Personnel", shared: false),
            .init(id: shared, name: "Famille", color: "#f2b033", accountId: nil, accountName: nil, shared: true, owner: "Camille"),
        ]
        func event(_ id: String, _ title: String, _ calendarId: String, _ start: Date, _ minutes: Double) -> WidgetSnapshot.Event {
            WidgetSnapshot.Event(
                id: id, title: title, location: nil, start: start, end: start.addingTimeInterval(minutes * 60), allDay: false,
                color: calendars.first { $0.id == calendarId }?.color, calendarId: calendarId)
        }
        return WidgetSnapshot(
            updatedAt: now,
            events: [
                event("e1", "Point hebdo", work, soon, 30),
                // The same dinner in two calendars: one card, split in both colours.
                event("e2", "Dîner chez Léa", home, max(soon.addingTimeInterval(3_600), at(0, 19)), 120),
                event("e2b", "Dîner chez Léa", shared, max(soon.addingTimeInterval(3_600), at(0, 19)), 120),
                event("e3", "Revue du trimestre", work, at(1, 10), 90),
                event("e4", "Sport", home, at(2, 18), 60),
                event("e5", "Dentiste", home, at(3, 8.5), 45),
                event("e6", "Atelier", work, at(4, 14), 120),
                event("e7", "Marché", shared, at(5, 9), 90),
            ],
            calendars: calendars, hidesContent: false)
    }()
}
