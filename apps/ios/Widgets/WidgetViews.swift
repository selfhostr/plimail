import PlimailWidgetData
import SwiftUI
import WidgetKit

// The widgets' faces: the app's tokens (packages/tokens, ColorToken in PlimailKit) in both themes, the system font
// and text styles (they follow the text size), and one line of explanation when there is nothing to show.

// MARK: Palette

/// The few tokens the widgets use, dark or light with the widget's own colour scheme.
struct Palette {
    let background: Color
    let ink: Color
    let ink2: Color
    let line: Color
    let accent: Color
    /// The warning ink: an overdue task.
    let warning: Color

    init(_ scheme: ColorScheme) {
        let dark = scheme == .dark
        background = Color(hex: dark ? "#0b0d10" : "#ffffff")
        ink = Color(hex: dark ? "#eceef1" : "#0a0a0a")
        ink2 = Color(hex: dark ? "#8a919c" : "#525252")
        line = Color(hex: dark ? "#23272e" : "#e6e6e6")
        accent = Color(hex: dark ? "#7da9ff" : "#1f5fc4")
        warning = Color(hex: dark ? "#ff8a8a" : "#b01f1f")
    }
}

extension Color {
    /// `#rrggbb`; black when it is not one.
    init(hex: String) {
        let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        let value = digits.count == 6 ? UInt32(digits, radix: 16) ?? 0 : 0
        self.init(
            red: Double((value >> 16) & 0xFF) / 255, green: Double((value >> 8) & 0xFF) / 255,
            blue: Double(value & 0xFF) / 255)
    }
}

extension WidgetFamily {
    var isAccessory: Bool {
        switch self {
        case .accessoryCircular, .accessoryRectangular, .accessoryInline: true
        default: false
        }
    }
}

/// The ground of every widget: the surface on the home screen, the system's on the lock screen.
struct WidgetGround: ViewModifier {
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    func body(content: Content) -> some View {
        content.containerBackground(for: .widget) {
            if family.isAccessory {
                Color.clear
            } else {
                Palette(scheme).background
            }
        }
    }
}

// MARK: Words

enum Words {
    /// "non lu", "non lus".
    static func unreadNoun(_ count: Int) -> String {
        count > 1 ? "non lus" : "non lu"
    }

    /// "Aucun non lu", "1 non lu", "12 non lus".
    static func unread(_ count: Int?) -> String {
        guard let count else { return "Non lus" }
        return count == 0 ? "Aucun non lu" : "\(count) \(unreadNoun(count))"
    }

    /// For VoiceOver: "12 messages non lus".
    static func unreadSpoken(_ count: Int?) -> String {
        guard let count else { return "Nombre de messages non lus inconnu" }
        switch count {
        case 0: return "Aucun message non lu"
        case 1: return "1 message non lu"
        default: return "\(count) messages non lus"
        }
    }

    /// "14:32" today, "Hier", else "3 déc.".
    static func when(_ date: Date?, now: Date) -> String {
        guard let date else { return "" }
        let calendar = Calendar.current
        if calendar.isDate(date, inSameDayAs: now) { return date.formatted(date: .omitted, time: .shortened) }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) {
            return "Hier"
        }
        return date.formatted(.dateTime.day().month(.abbreviated))
    }

    /// "Aujourd'hui", "Demain", else "jeu. 4 déc.".
    static func day(_ date: Date, now: Date) -> String {
        let calendar = Calendar.current
        if calendar.isDate(date, inSameDayAs: now) { return "Aujourd'hui" }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(date, inSameDayAs: tomorrow) {
            return "Demain"
        }
        return date.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated))
    }

    /// A task's due: "Aujourd'hui", "Demain à 15:00", "jeu. 4 déc.", "En retard · Hier"; nil without one.
    static func due(_ todo: WidgetSnapshot.Todo, now: Date) -> String? {
        guard let due = todo.due else { return nil }
        let calendar = Calendar.current
        var text: String
        if calendar.isDate(due, inSameDayAs: now) {
            text = String(localized: "Aujourd'hui")
        } else if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(due, inSameDayAs: tomorrow) {
            text = String(localized: "Demain")
        } else if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(due, inSameDayAs: yesterday) {
            text = String(localized: "Hier")
        } else {
            text = due.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated))
        }
        if !todo.dueIsDay {
            text = String(localized: "\(text) à \(due.formatted(date: .omitted, time: .shortened))")
        }
        return todo.isOverdue(at: now) ? String(localized: "En retard · \(text)") : text
    }

    /// "Toute la journée", "En cours, jusqu'à 10:30", "09:00 – 09:30".
    static func time(_ event: WidgetSnapshot.Event, now: Date) -> String {
        if event.allDay { return "Toute la journée" }
        let end = event.end.formatted(date: .omitted, time: .shortened)
        if event.start <= now { return "En cours, jusqu'à \(end)" }
        return "\(event.start.formatted(date: .omitted, time: .shortened)) – \(end)"
    }
}

// MARK: Shared pieces

/// Why there is nothing to show, and what to do: "Ouvrez Plimail".
struct NoticeView: View {
    let symbol: String
    let title: String
    let detail: String?
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let palette = Palette(scheme)
        switch family {
        case .accessoryInline:
            Label(title, systemImage: symbol)
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: symbol).font(.title3)
            }
            .accessibilityLabel(title)
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 2) {
                Label("Plimail", systemImage: symbol).font(.headline).widgetAccentable()
                Text(title).font(.caption).lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        default:
            VStack(alignment: .leading, spacing: 6) {
                Image(systemName: symbol).font(.title3).foregroundStyle(palette.ink2)
                Spacer(minLength: 0)
                Text(title).font(.headline).foregroundStyle(palette.ink).lineLimit(2).minimumScaleFactor(0.8)
                if let detail {
                    Text(detail).font(.caption).foregroundStyle(palette.ink2).lineLimit(3).minimumScaleFactor(0.8)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .accessibilityElement(children: .combine)
        }
    }

    static var openApp: NoticeView {
        NoticeView(
            symbol: "envelope", title: "Ouvrez Plimail", detail: "Connectez-vous dans l'app pour afficher vos mails ici.")
    }

    static var unavailable: NoticeView {
        NoticeView(
            symbol: "envelope", title: "Ouvrez Plimail",
            detail: "Cette installation ne partage pas encore ses mails avec les widgets.")
    }

    /// The user chose to hide the widgets' content (Réglages › Verrouillage).
    static var hidden: NoticeView {
        NoticeView(
            symbol: "eye.slash", title: String(localized: "Contenu masqué"),
            detail: String(localized: "Affichez-le dans Plimail : Réglages › Verrouillage › Masquer le contenu des widgets."))
    }
}

/// The account's colour, as the app shows it.
struct AccountDot: View {
    let hex: String?

    var body: some View {
        Circle()
            .fill(hex.map { Color(hex: $0) } ?? Color.gray)
            .frame(width: 8, height: 8)
            .accessibilityHidden(true)
    }
}

// MARK: Non lus

struct UnreadView: View {
    let entry: MailEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        content
            .modifier(WidgetGround())
            .widgetURL(WidgetLink.inbox.url)
    }

    @ViewBuilder
    private var content: some View {
        switch entry.state {
        case .unavailable: NoticeView.unavailable
        case .empty: NoticeView.openApp
        case .ready(let snapshot): face(snapshot)
        }
    }

    @ViewBuilder
    private func face(_ snapshot: WidgetSnapshot) -> some View {
        let count = snapshot.unread(accountId: entry.accountId)
        let account = entry.accountId.flatMap { snapshot.account($0) }
        let scope = account?.name ?? "Toutes les boîtes"
        let shown = count.map { String($0) } ?? "–"
        switch family {
        case .accessoryInline:
            Label(Words.unread(count), systemImage: "envelope")
                .accessibilityLabel(Words.unreadSpoken(count))
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 0) {
                    Image(systemName: "envelope.fill").font(.caption2).widgetAccentable()
                    Text(shown)
                        .font(.system(.title3, design: .rounded).weight(.semibold).monospacedDigit())
                        .minimumScaleFactor(0.5)
                        .lineLimit(1)
                }
                .padding(4)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Words.unreadSpoken(count))
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Label("Plimail", systemImage: "envelope.fill").font(.headline).widgetAccentable()
                Text(Words.unread(count)).font(.body.weight(.semibold).monospacedDigit())
                if let latest = snapshot.latest(accountId: entry.accountId, limit: 1).first {
                    Text(latest.sender).font(.caption).lineLimit(1).privacySensitive()
                } else {
                    Text(scope).font(.caption).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        default:
            let palette = Palette(scheme)
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Image(systemName: "envelope").font(.subheadline.weight(.medium)).foregroundStyle(palette.ink2)
                    Spacer(minLength: 4)
                    if let account { AccountDot(hex: account.color) }
                }
                Spacer(minLength: 0)
                Text(shown)
                    .font(.system(size: 46, weight: .semibold, design: .rounded).monospacedDigit())
                    .foregroundStyle(count == 0 ? palette.ink2 : palette.ink)
                    .minimumScaleFactor(0.5)
                    .lineLimit(1)
                    .widgetAccentable()
                Text(count == 0 ? "Tout est lu" : Words.unreadNoun(count ?? 2))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(palette.ink)
                    .lineLimit(1)
                Text(scope)
                    .font(.caption)
                    .foregroundStyle(palette.ink2)
                    .lineLimit(1)
                    .padding(.top, 2)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(Words.unreadSpoken(count)), \(scope)")
        }
    }
}

// MARK: Derniers mails

struct LatestMailView: View {
    let entry: MailEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    private var rows: Int { family == .systemLarge ? 5 : 3 }

    var body: some View {
        content
            .modifier(WidgetGround())
            .widgetURL(WidgetLink.inbox.url)
    }

    @ViewBuilder
    private var content: some View {
        switch entry.state {
        case .unavailable: NoticeView.unavailable
        case .empty: NoticeView.openApp
        case .ready(let snapshot): face(snapshot)
        }
    }

    private func face(_ snapshot: WidgetSnapshot) -> some View {
        let palette = Palette(scheme)
        let count = snapshot.unread(accountId: entry.accountId)
        let account = entry.accountId.flatMap { snapshot.account($0) }
        let messages = snapshot.latest(accountId: entry.accountId, limit: rows)
        return VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("Non lus").font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink)
                if let count {
                    Text("\(count)")
                        .font(.subheadline.weight(.semibold).monospacedDigit())
                        .foregroundStyle(palette.accent)
                        .widgetAccentable()
                }
                Spacer(minLength: 4)
                Text(account?.name ?? "Toutes les boîtes")
                    .font(.caption).foregroundStyle(palette.ink2).lineLimit(1)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(Words.unreadSpoken(count)), \(account?.name ?? "toutes les boîtes")")
            .padding(.bottom, 8)
            if snapshot.hidesContent {
                NoticeView.hidden
            } else if messages.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Spacer(minLength: 0)
                    Image(systemName: "checkmark.circle").font(.title3).foregroundStyle(palette.ink2)
                    Text("Aucun message non lu").font(.subheadline.weight(.medium)).foregroundStyle(palette.ink)
                    Spacer(minLength: 0)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(messages.enumerated()), id: \.element.id) { index, message in
                        if index > 0 { Rectangle().fill(palette.line).frame(height: 1) }
                        row(message, account: snapshot.account(message.accountId), palette: palette)
                    }
                }
                Spacer(minLength: 0)
                if family == .systemLarge {
                    Text("Mis à jour à \(snapshot.updatedAt.formatted(date: .omitted, time: .shortened))")
                        .font(.caption2).foregroundStyle(palette.ink2)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    @ViewBuilder
    private func row(_ message: WidgetSnapshot.Message, account: WidgetSnapshot.Account?, palette: Palette) -> some View {
        let line = VStack(alignment: .leading, spacing: 1) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                AccountDot(hex: account?.color)
                Text(message.sender.isEmpty ? "(sans expéditeur)" : message.sender)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(palette.ink)
                    .lineLimit(1)
                    .privacySensitive()
                Spacer(minLength: 4)
                Text(Words.when(message.date, now: entry.date))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(palette.ink2)
            }
            Text(message.subject.isEmpty ? "(sans objet)" : message.subject)
                .font(.caption)
                .foregroundStyle(palette.ink2)
                .lineLimit(1)
                .padding(.leading, 14)
                .privacySensitive()
        }
        .padding(.vertical, family == .systemLarge ? 7 : 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        if let link = WidgetLink.message(message) {
            Link(destination: link.url) { line }
        } else {
            line
        }
    }
}

// MARK: À venir

struct AgendaWidgetView: View {
    let entry: AgendaEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        content
            .modifier(WidgetGround())
            .widgetURL(WidgetLink.agenda.url)
    }

    @ViewBuilder
    private var content: some View {
        switch entry.state {
        case .unavailable: NoticeView.unavailable
        case .empty: NoticeView.openApp
        case .ready(let snapshot):
            if snapshot.hidesContent {
                NoticeView.hidden
            } else if snapshot.events == nil {
                NoticeView(symbol: "calendar", title: "Ouvrez Plimail", detail: "L'agenda n'a pas encore pu être lu.")
            } else {
                face(events(snapshot))
            }
        }
    }

    private func events(_ snapshot: WidgetSnapshot) -> [WidgetSnapshot.Event] {
        let limit = switch family {
        case .systemLarge: 5
        case .systemMedium: 3
        default: 2
        }
        let all = snapshot.upcoming(at: entry.date, limit: WidgetSnapshot.eventLimit)
        return Array(all.filter { entry.showsAllDay || !$0.allDay }.prefix(limit))
    }

    @ViewBuilder
    private func face(_ events: [WidgetSnapshot.Event]) -> some View {
        let palette = Palette(scheme)
        switch family {
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Label("À venir", systemImage: "calendar").font(.headline).widgetAccentable()
                if let next = events.first {
                    Text(next.title).font(.body.weight(.semibold)).lineLimit(1).privacySensitive()
                    Text("\(Words.day(next.start, now: entry.date)) · \(Words.time(next, now: entry.date))")
                        .font(.caption).lineLimit(1)
                } else {
                    Text("Rien de prévu").font(.body)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        default:
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 6) {
                    Image(systemName: "calendar").font(.subheadline.weight(.medium)).foregroundStyle(palette.ink2)
                    Text("À venir").font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink)
                    Spacer(minLength: 0)
                }
                .accessibilityAddTraits(.isHeader)
                .padding(.bottom, 8)
                if events.isEmpty {
                    Spacer(minLength: 0)
                    Text("Rien de prévu").font(.subheadline.weight(.medium)).foregroundStyle(palette.ink)
                    Text("dans les 7 prochains jours").font(.caption).foregroundStyle(palette.ink2)
                    Spacer(minLength: 0)
                } else {
                    VStack(alignment: .leading, spacing: family == .systemMedium ? 6 : 8) {
                        ForEach(events) { event in row(event, palette: palette) }
                    }
                    Spacer(minLength: 0)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    private func row(_ event: WidgetSnapshot.Event, palette: Palette) -> some View {
        HStack(alignment: .top, spacing: 8) {
            RoundedRectangle(cornerRadius: 2)
                .fill(event.color.map { Color(hex: $0) } ?? palette.accent)
                .frame(width: 3)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(Words.day(event.start, now: entry.date))
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(palette.ink2)
                    .lineLimit(1)
                Text(event.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(palette.ink)
                    .lineLimit(family == .systemSmall ? 2 : 1)
                    .privacySensitive()
                Text(Words.time(event, now: entry.date))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(palette.ink2)
                    .lineLimit(1)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }
}

// MARK: À faire

struct TodoWidgetView: View {
    let entry: TodoEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        content
            .modifier(WidgetGround())
            .widgetURL(WidgetLink.agenda.url)
    }

    @ViewBuilder
    private var content: some View {
        switch entry.state {
        case .unavailable: NoticeView.unavailable
        case .empty: NoticeView.openApp
        case .ready(let snapshot):
            if snapshot.hidesContent {
                NoticeView.hidden
            } else if snapshot.todos == nil {
                NoticeView(
                    symbol: "checklist", title: String(localized: "Ouvrez Plimail"),
                    detail: String(localized: "Les tâches n'ont pas encore pu être lues."))
            } else {
                face(todos(snapshot))
            }
        }
    }

    /// Undated tasks come last: leaving them out leaves the first dated ones as they were.
    private func todos(_ snapshot: WidgetSnapshot) -> [WidgetSnapshot.Todo] {
        let all = snapshot.openTodos(limit: WidgetSnapshot.todoLimit)
        return Array(all.filter { entry.showsUndated || $0.due != nil }.prefix(Self.limit(family)))
    }

    /// The tasks shown in a family; the timeline asks for the same number.
    nonisolated static func limit(_ family: WidgetFamily) -> Int {
        switch family {
        case .systemLarge: 7
        case .systemMedium: 4
        default: 2
        }
    }

    private static func title(_ todo: WidgetSnapshot.Todo) -> String {
        todo.title.isEmpty ? String(localized: "(sans titre)") : todo.title
    }

    @ViewBuilder
    private func face(_ todos: [WidgetSnapshot.Todo]) -> some View {
        let palette = Palette(scheme)
        switch family {
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Label("À faire", systemImage: "checklist").font(.headline).widgetAccentable()
                if todos.isEmpty {
                    Text("Rien à faire").font(.body)
                } else {
                    ForEach(todos) { todo in
                        Text(Self.title(todo)).font(.caption).lineLimit(1).privacySensitive()
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        default:
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 6) {
                    Image(systemName: "checklist").font(.subheadline.weight(.medium)).foregroundStyle(palette.ink2)
                    Text("À faire").font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink)
                    Spacer(minLength: 0)
                }
                .accessibilityAddTraits(.isHeader)
                .padding(.bottom, 8)
                if todos.isEmpty {
                    Spacer(minLength: 0)
                    Image(systemName: "checkmark.circle").font(.title3).foregroundStyle(palette.ink2)
                    Text("Rien à faire").font(.subheadline.weight(.medium)).foregroundStyle(palette.ink)
                    Spacer(minLength: 0)
                } else {
                    VStack(alignment: .leading, spacing: family == .systemMedium ? 5 : 7) {
                        ForEach(todos) { todo in row(todo, palette: palette) }
                    }
                    Spacer(minLength: 0)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    /// The list's colour as a ring, the title, and the due under it; on one line in the medium widget, which is
    /// wide but short.
    private func row(_ todo: WidgetSnapshot.Todo, palette: Palette) -> some View {
        let overdue = todo.isOverdue(at: entry.date)
        let due = Words.due(todo, now: entry.date)
        let title = Text(Self.title(todo))
            .font(.subheadline.weight(.medium))
            .foregroundStyle(palette.ink)
            .lineLimit(family == .systemSmall ? 2 : 1)
            .privacySensitive()
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "circle")
                .font(.caption.weight(.semibold))
                .foregroundStyle(todo.color.map { Color(hex: $0) } ?? palette.accent)
                .accessibilityHidden(true)
            if family == .systemMedium {
                title
                Spacer(minLength: 4)
                if let due {
                    Text(due)
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(overdue ? palette.warning : palette.ink2)
                        .lineLimit(1)
                        .layoutPriority(1)
                }
            } else {
                VStack(alignment: .leading, spacing: 1) {
                    title
                    if let due {
                        Text(due)
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(overdue ? palette.warning : palette.ink2)
                            .lineLimit(1)
                    }
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }
}
