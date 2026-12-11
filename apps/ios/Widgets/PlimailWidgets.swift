import AppIntents
import PlimailWidgetData
import SwiftUI
import WidgetKit

// The home and lock screen widgets. They read the snapshot the app writes into the App Group's container
// (WidgetSnapshot) and nothing else: no network, no credential. A tap opens the app on a plimail-widget:// link
// (WidgetLink), which the app routes like a tapped notification.

@main
struct PlimailWidgets: WidgetBundle {
    var body: some Widget {
        UnreadWidget()
        LatestMailWidget()
        AgendaWidget()
        TodoWidget()
    }
}

// MARK: Configuration

/// A mail account to show, or every one of them.
struct MailboxEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation { "Boîte aux lettres" }
    static var defaultQuery: MailboxQuery { MailboxQuery() }

    /// Every inbox together.
    static let all = MailboxEntity(id: "*", name: "Toutes les boîtes", email: "")

    let id: String
    let name: String
    let email: String

    var displayRepresentation: DisplayRepresentation {
        email.isEmpty
            ? DisplayRepresentation(title: "\(name)")
            : DisplayRepresentation(title: "\(name)", subtitle: "\(email)")
    }

    /// The accounts the app last wrote, after "Toutes les boîtes".
    static func choices() -> [MailboxEntity] {
        let accounts = WidgetSnapshotStore.main.load()?.accounts ?? []
        return [all] + accounts.map { MailboxEntity(id: $0.id, name: $0.name, email: $0.email) }
    }
}

struct MailboxQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [MailboxEntity] {
        let choices = MailboxEntity.choices()
        return identifiers.compactMap { id in choices.first { $0.id == id } }
    }

    func suggestedEntities() async throws -> [MailboxEntity] {
        MailboxEntity.choices()
    }

    func defaultResult() async -> MailboxEntity? {
        MailboxEntity.all
    }
}

struct MailboxIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Boîte aux lettres"

    @Parameter(title: "Boîte")
    var mailbox: MailboxEntity?

    /// Nil: every inbox.
    var accountId: String? {
        guard let id = mailbox?.id, id != MailboxEntity.all.id else { return nil }
        return id
    }
}

struct AgendaIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "À venir"

    @Parameter(title: "Événements sur toute la journée", default: true)
    var showsAllDay: Bool
}

struct TodoIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "À faire"

    @Parameter(title: "Tâches sans échéance", default: true)
    var showsUndated: Bool
}

// MARK: Timelines

/// What a mail widget draws: the snapshot, or why there is none.
struct MailEntry: TimelineEntry {
    let date: Date
    let state: SnapshotState
    /// Nil: every inbox.
    let accountId: String?
}

struct AgendaEntry: TimelineEntry {
    let date: Date
    let state: SnapshotState
    let showsAllDay: Bool
}

struct TodoEntry: TimelineEntry {
    let date: Date
    let state: SnapshotState
    let showsUndated: Bool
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

    /// The widget gallery shows sample mail rather than an invitation to open the app.
    static func forGallery() -> SnapshotState {
        if case .ready(let snapshot) = read() { return .ready(snapshot) }
        return .ready(SampleSnapshot.value)
    }
}

struct MailProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> MailEntry {
        MailEntry(date: .now, state: .ready(SampleSnapshot.value), accountId: nil)
    }

    func snapshot(for configuration: MailboxIntent, in context: Context) async -> MailEntry {
        MailEntry(
            date: .now, state: context.isPreview ? SnapshotState.forGallery() : SnapshotState.read(),
            accountId: configuration.accountId)
    }

    /// One entry: nothing changes until the app or a push writes a new snapshot and reloads the widgets.
    func timeline(for configuration: MailboxIntent, in context: Context) async -> Timeline<MailEntry> {
        Timeline(
            entries: [MailEntry(date: .now, state: SnapshotState.read(), accountId: configuration.accountId)],
            policy: .never)
    }
}

struct AgendaProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> AgendaEntry {
        AgendaEntry(date: .now, state: .ready(SampleSnapshot.value), showsAllDay: true)
    }

    func snapshot(for configuration: AgendaIntent, in context: Context) async -> AgendaEntry {
        AgendaEntry(
            date: .now, state: context.isPreview ? SnapshotState.forGallery() : SnapshotState.read(),
            showsAllDay: configuration.showsAllDay)
    }

    /// An entry now, at the end of each event shown (it leaves the list) and at midnight ("Demain" becomes
    /// "Aujourd'hui"); then WidgetKit asks again.
    func timeline(for configuration: AgendaIntent, in context: Context) async -> Timeline<AgendaEntry> {
        let now = Date.now
        let state = SnapshotState.read()
        var dates = [now]
        if case .ready(let snapshot) = state {
            dates += snapshot.agendaChanges(after: now, limit: 6)
        }
        let calendar = Calendar.current
        if let midnight = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) {
            dates.append(midnight)
        }
        let entries = Array(Set(dates)).sorted().prefix(12).map {
            AgendaEntry(date: $0, state: state, showsAllDay: configuration.showsAllDay)
        }
        return Timeline(entries: entries, policy: .atEnd)
    }
}

struct TodoProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> TodoEntry {
        TodoEntry(date: .now, state: .ready(SampleSnapshot.value), showsUndated: true)
    }

    func snapshot(for configuration: TodoIntent, in context: Context) async -> TodoEntry {
        TodoEntry(
            date: .now, state: context.isPreview ? SnapshotState.forGallery() : SnapshotState.read(),
            showsUndated: configuration.showsUndated)
    }

    /// An entry now, at each due time of a task shown (it turns overdue) and at midnight ("Demain" becomes
    /// "Aujourd'hui", a due day passes); then WidgetKit asks again.
    func timeline(for configuration: TodoIntent, in context: Context) async -> Timeline<TodoEntry> {
        let now = Date.now
        let state = SnapshotState.read()
        var dates = [now]
        if case .ready(let snapshot) = state {
            dates += snapshot.todoChanges(after: now, limit: TodoWidgetView.limit(context.family))
        }
        let entries = Array(Set(dates)).sorted().prefix(12).map {
            TodoEntry(date: $0, state: state, showsUndated: configuration.showsUndated)
        }
        return Timeline(entries: entries, policy: .atEnd)
    }
}

// MARK: Widgets

struct UnreadWidget: Widget {
    static let kind = "PlimailUnread"

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: Self.kind, intent: MailboxIntent.self, provider: MailProvider()) { entry in
            UnreadView(entry: entry)
        }
        .configurationDisplayName("Non lus")
        .description("Le nombre de messages non lus, de toutes les boîtes ou d'une seule.")
        .supportedFamilies([.systemSmall, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

struct LatestMailWidget: Widget {
    static let kind = "PlimailLatest"

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: Self.kind, intent: MailboxIntent.self, provider: MailProvider()) { entry in
            LatestMailView(entry: entry)
        }
        .configurationDisplayName("Derniers mails")
        .description("Les derniers messages non lus. Touchez-en un pour l'ouvrir.")
        .supportedFamilies([.systemMedium, .systemLarge])
    }
}

struct AgendaWidget: Widget {
    static let kind = "PlimailAgenda"

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: Self.kind, intent: AgendaIntent.self, provider: AgendaProvider()) { entry in
            AgendaWidgetView(entry: entry)
        }
        .configurationDisplayName("À venir")
        .description("Vos prochains événements de l'agenda, avec l'heure et la couleur du calendrier.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
    }
}

struct TodoWidget: Widget {
    static let kind = "PlimailTodo"

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: Self.kind, intent: TodoIntent.self, provider: TodoProvider()) { entry in
            TodoWidgetView(entry: entry)
        }
        .configurationDisplayName("À faire")
        .description("Vos tâches ouvertes : en retard et à échéance d'abord.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
    }
}

/// What the gallery and the placeholder draw (the placeholder is shown redacted).
enum SampleSnapshot {
    static let value: WidgetSnapshot = {
        let now = Date.now
        let account = "00000000-0000-4000-8000-000000000001"
        return WidgetSnapshot(
            updatedAt: now,
            accounts: [
                WidgetSnapshot.Account(
                    id: account, name: "Personnel", email: "alex@example.org", color: "#7da9ff", inboxPath: "INBOX",
                    unread: 4)
            ],
            messages: [
                WidgetSnapshot.Message(
                    id: "s1", accountId: account, sender: "Camille Durand", subject: "Dîner samedi ?",
                    date: now.addingTimeInterval(-600)),
                WidgetSnapshot.Message(
                    id: "s2", accountId: account, sender: "Sophie Bernard", subject: "Ordre du jour de jeudi",
                    date: now.addingTimeInterval(-3_600)),
                WidgetSnapshot.Message(
                    id: "s3", accountId: account, sender: "Bibliothèque municipale",
                    subject: "Votre réservation est disponible", date: now.addingTimeInterval(-7_200)),
                WidgetSnapshot.Message(
                    id: "s4", accountId: account, sender: "Jonas Weber", subject: "Photos de la randonnée",
                    date: now.addingTimeInterval(-86_400)),
            ],
            events: [
                WidgetSnapshot.Event(
                    id: "e1", title: "Point hebdo", location: "Visio", start: now.addingTimeInterval(1_800),
                    end: now.addingTimeInterval(3_600), allDay: false, color: "#7da9ff"),
                WidgetSnapshot.Event(
                    id: "e2", title: "Revue du trimestre", location: "Salle 2", start: now.addingTimeInterval(7_200),
                    end: now.addingTimeInterval(10_800), allDay: false, color: "#f2b033"),
                WidgetSnapshot.Event(
                    id: "e3", title: "Sport", location: nil, start: now.addingTimeInterval(90_000),
                    end: now.addingTimeInterval(93_600), allDay: false, color: "#2fd17c"),
            ],
            todos: [
                WidgetSnapshot.Todo(
                    id: "t1", title: "Payer la facture d'électricité", due: Calendar.current.startOfDay(for: now),
                    dueIsDay: true, priority: nil, color: "#2fd17c"),
                WidgetSnapshot.Todo(
                    id: "t2", title: "Envoyer le rapport", due: now.addingTimeInterval(14_400), dueIsDay: false,
                    priority: 5, color: "#f2b033"),
                WidgetSnapshot.Todo(
                    id: "t3", title: "Acheter du pain", due: nil, dueIsDay: false, priority: 1, color: "#2fd17c"),
            ],
            todosReadAt: now,
            hidesContent: false)
    }()
}
