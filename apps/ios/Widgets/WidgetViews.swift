import PlimailWidgetData
import SwiftUI
import WidgetKit

// The widgets' faces, after the validated mockups (À venir, Derniers mails, À faire, Non lus): a dark ground in the
// dark and a light one in the light, fixed type sizes so that the rows a widget holds can be counted and none is
// ever cut at the bottom, the times in the user's clock (TimeFormat), and one line of explanation when there is
// nothing to show.

// MARK: Palette

/// The mockups' colours in the dark, and their counterparts on a light ground.
struct Palette {
    let background: Color
    let ink: Color
    /// Secondary text: a subject, "jusqu'à 15:00", a due date.
    let ink2: Color
    /// Tertiary text: the date beside a day's name, a count, a time in the mail list; an open task's ring.
    let ink3: Color
    let line: Color
    /// Coral: today, an event under way, an overdue task, a header.
    let accent: Color

    init(_ scheme: ColorScheme) {
        let dark = scheme == .dark
        background = Color(hex: dark ? "#161618" : "#ffffff")
        ink = Color(hex: dark ? "#f4f5f7" : "#1c1c1e")
        ink2 = Color(hex: dark ? "#a1a1a8" : "#5f5f66")
        ink3 = Color(hex: dark ? "#8e8e93" : "#7c7c82")
        line = dark ? Color.white.opacity(0.06) : Color.black.opacity(0.08)
        // The mockups' #ff9a80 is too pale on white: the same coral, darker.
        accent = Color(hex: dark ? "#ff9a80" : "#c64a2b")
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

extension Font {
    /// The mockups' sizes: fixed, so that the rows can be counted.
    static func widget(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight)
    }
}

extension String {
    /// "ven. 11" → "Ven. 11".
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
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

/// How many rows of `row` points, each after a gap of `gap`, fit whole under a header of `header` points.
func rowsFitting(height: CGFloat, header: CGFloat, row: CGFloat, gap: CGFloat) -> Int {
    max(0, Int(((height - header) / (gap + row)).rounded(.down)))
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

    /// "09:12" today, "Hier", the weekday within the week ("Mer."), else "3 déc.".
    static func when(_ date: Date?, now: Date, format: TimeFormat) -> String {
        guard let date else { return "" }
        let calendar = Calendar.current
        if calendar.isDate(date, inSameDayAs: now) { return format.time(date) }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) {
            return "Hier"
        }
        if let days = calendar.dateComponents([.day], from: date, to: now).day, days < 7 {
            return date.formatted(.dateTime.weekday(.abbreviated)).capitalizedFirst
        }
        return date.formatted(.dateTime.day().month(.abbreviated))
    }

    /// A day's name, once at the head of its events: "Aujourd'hui", "Demain", else the weekday ("Lundi").
    static func dayName(_ day: Date, now: Date) -> String {
        let calendar = Calendar.current
        if calendar.isDate(day, inSameDayAs: now) { return "Aujourd'hui" }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(day, inSameDayAs: tomorrow) {
            return "Demain"
        }
        return day.formatted(.dateTime.weekday(.wide)).capitalizedFirst
    }

    /// Beside the day's name: "ven. 11 déc.", or "14 déc." when the name is already the weekday.
    static func dayDate(_ day: Date, now: Date) -> String {
        let calendar = Calendar.current
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: now)
        let near = calendar.isDate(day, inSameDayAs: now) || tomorrow.map { calendar.isDate(day, inSameDayAs: $0) } == true
        return near
            ? day.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated))
            : day.formatted(.dateTime.day().month(.abbreviated))
    }

    /// The day an event is listed under: today while it is under way.
    static func shownDay(_ event: WidgetSnapshot.Event, now: Date) -> Date {
        max(event.start, now)
    }

    static func isUnderWay(_ event: WidgetSnapshot.Event, now: Date) -> Bool {
        !event.allDay && event.start <= now
    }

    /// An event's end, with its weekday when it ends another day than the one it is listed under ("sam. 18:00").
    private static func endLabel(_ event: WidgetSnapshot.Event, now: Date, format: TimeFormat) -> String {
        let time = format.time(event.end)
        // An event that ends at midnight ends that day.
        let lastInstant = event.end.addingTimeInterval(-1)
        if Calendar.current.isDate(lastInstant, inSameDayAs: shownDay(event, now: now)) { return time }
        return "\(event.end.formatted(.dateTime.weekday(.abbreviated))) \(time)"
    }

    /// Under an event's title: "Toute la journée", "En cours · jusqu'à 10:30", "jusqu'à 15:00".
    static func until(_ event: WidgetSnapshot.Event, now: Date, format: TimeFormat) -> String {
        if event.allDay { return "Toute la journée" }
        let end = endLabel(event, now: now, format: format)
        return isUnderWay(event, now: now) ? "En cours · jusqu'à \(end)" : "jusqu'à \(end)"
    }

    /// The small widget's line over the title: "En cours · jusqu'à 10:30", "13:30 – 15:00", "Toute la journée".
    static func span(_ event: WidgetSnapshot.Event, now: Date, format: TimeFormat) -> String {
        if event.allDay || isUnderWay(event, now: now) { return until(event, now: now, format: format) }
        return "\(format.time(event.start)) – \(endLabel(event, now: now, format: format))"
    }

    /// One event on one line: "13:30 Pédalier AVENO", with its day when it is not `day` ("Demain 18:30 Malaga").
    static func line(_ event: WidgetSnapshot.Event, relativeTo day: Date, now: Date, format: TimeFormat) -> String {
        let calendar = Calendar.current
        let shown = shownDay(event, now: now)
        var parts: [String] = []
        if !calendar.isDate(shown, inSameDayAs: day) {
            let tomorrow = calendar.date(byAdding: .day, value: 1, to: now)
            let near = calendar.isDate(shown, inSameDayAs: now) || tomorrow.map { calendar.isDate(shown, inSameDayAs: $0) } == true
            parts.append(near ? dayName(shown, now: now) : shown.formatted(.dateTime.weekday(.abbreviated)).capitalizedFirst)
        }
        if !event.allDay { parts.append(format.time(event.start)) }
        parts.append(title(event))
        return parts.joined(separator: " ")
    }

    static func title(_ event: WidgetSnapshot.Event) -> String {
        event.title.isEmpty ? "(sans titre)" : event.title
    }

    /// A task's due: "Hier", "Aujourd'hui", "Demain à 15:00", "Mardi", "18 déc."; nil without one.
    static func due(_ todo: WidgetSnapshot.Todo, now: Date, format: TimeFormat) -> String? {
        guard let due = todo.due else { return nil }
        let calendar = Calendar.current
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: due)).day ?? 0
        var text = switch days {
        case 0: "Aujourd'hui"
        case 1: "Demain"
        case -1: "Hier"
        case 2...6: due.formatted(.dateTime.weekday(.wide)).capitalizedFirst
        default: due.formatted(.dateTime.day().month(.abbreviated))
        }
        if !todo.dueIsDay { text += " à \(format.time(due))" }
        return text
    }

    /// "5 ouvertes", "1 ouverte".
    static func open(_ count: Int) -> String {
        count > 1 ? "\(count) ouvertes" : "\(count) ouverte"
    }

    /// "5 tâches · 1 en retard", "1 tâche".
    static func tasks(_ count: Int, overdue: Int) -> String {
        let tasks = count > 1 ? "\(count) tâches" : "\(count) tâche"
        return overdue > 0 ? "\(tasks) · \(overdue) en retard" : tasks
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
                Image(systemName: symbol).font(.widget(17)).foregroundStyle(palette.ink2)
                Spacer(minLength: 0)
                Text(title).font(.widget(15, .semibold)).foregroundStyle(palette.ink).lineLimit(2)
                    .minimumScaleFactor(0.8)
                if let detail {
                    Text(detail).font(.widget(12)).foregroundStyle(palette.ink2).lineLimit(3).minimumScaleFactor(0.8)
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

/// A coral title on the left and a grey count on the right: "À faire … 5 ouvertes".
struct WidgetHeader: View {
    let title: String
    let trailing: String?
    let palette: Palette

    nonisolated static let height: CGFloat = 15

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(title).font(.widget(12, .semibold)).foregroundStyle(palette.accent).lineLimit(1)
            Spacer(minLength: 4)
            if let trailing {
                Text(trailing).font(.widget(12).monospacedDigit()).foregroundStyle(palette.ink3).lineLimit(1)
            }
        }
        .frame(height: Self.height)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

/// A task's ring: coral when it is overdue.
struct TaskRing: View {
    let size: CGFloat
    let color: Color

    var body: some View {
        Circle()
            .strokeBorder(color, lineWidth: 1.5)
            .frame(width: size, height: size)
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
        let scope = account?.name ?? "Tous les comptes"
        let shown = count.map { String($0) } ?? "–"
        // None when the content is hidden: the snapshot then holds no message.
        let latest = snapshot.latest(accountId: entry.accountId, limit: 1).first
        switch family {
        case .accessoryInline:
            Label(Words.unread(count), systemImage: "envelope")
                .accessibilityLabel(Words.unreadSpoken(count))
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 2) {
                    Image(systemName: "envelope").font(.widget(15, .semibold)).widgetAccentable()
                    Text(shown)
                        .font(.widget(20, .semibold).monospacedDigit())
                        .minimumScaleFactor(0.5)
                        .lineLimit(1)
                }
                .padding(4)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Words.unreadSpoken(count))
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 2) {
                Text(Words.unread(count)).font(.widget(15, .semibold).monospacedDigit()).widgetAccentable()
                if let latest {
                    Text(latest.sender.isEmpty ? "(sans expéditeur)" : latest.sender)
                        .font(.widget(12)).lineLimit(1).privacySensitive()
                    Text(latest.subject.isEmpty ? "(sans objet)" : latest.subject)
                        .font(.widget(12)).lineLimit(1).privacySensitive()
                } else {
                    Text(scope).font(.widget(12)).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        default:
            let palette = Palette(scheme)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Image(systemName: "envelope").font(.widget(13, .medium))
                    Text(scope).font(.widget(12, .semibold)).lineLimit(1)
                }
                .foregroundStyle(palette.ink2)
                Spacer(minLength: 0)
                Text(shown)
                    .font(.widget(52, .semibold).monospacedDigit())
                    .foregroundStyle(count == 0 ? palette.ink2 : palette.ink)
                    .minimumScaleFactor(0.5)
                    .lineLimit(1)
                    .widgetAccentable()
                Text(count == 0 ? "Tout est lu" : Words.unreadNoun(count ?? 2))
                    .font(.widget(13))
                    .foregroundStyle(palette.ink2)
                    .lineLimit(1)
                if let latest, count != 0 {
                    Text("Dernier : \(latest.sender.isEmpty ? "(sans expéditeur)" : latest.sender)")
                        .font(.widget(12))
                        .foregroundStyle(palette.accent)
                        .lineLimit(1)
                        .privacySensitive()
                }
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

    /// The sender's line and the subject's.
    nonisolated private static let row: CGFloat = 17 + 15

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

    private var isLarge: Bool { family == .systemLarge }
    /// Between two rows.
    private var gap: CGFloat { isLarge ? 8 : 6 }
    /// In the large widget a line and 6 points sit over each row.
    private var rowHeight: CGFloat { isLarge ? Self.row + 6 : Self.row }

    private func face(_ snapshot: WidgetSnapshot) -> some View {
        let palette = Palette(scheme)
        let format = TimeFormat.stored()
        let count = snapshot.unread(accountId: entry.accountId)
        let account = entry.accountId.flatMap { snapshot.account($0) }
        let title = isLarge
            ? "Non lus · \(account?.name ?? "tous les comptes")"
            : account.map { "Non lus · \($0.name)" } ?? "Non lus"
        return GeometryReader { geometry in
            let fit = rowsFitting(height: geometry.size.height, header: WidgetHeader.height, row: rowHeight, gap: gap)
            let messages = snapshot.latest(accountId: entry.accountId, limit: fit)
            VStack(alignment: .leading, spacing: gap) {
                WidgetHeader(title: title, trailing: count.map { String($0) }, palette: palette)
                    .accessibilityLabel("\(Words.unreadSpoken(count)), \(account?.name ?? "tous les comptes")")
                if snapshot.hidesContent {
                    NoticeView.hidden
                } else if messages.isEmpty {
                    Spacer(minLength: 0)
                    Text("Aucun message non lu").font(.widget(14, .semibold)).foregroundStyle(palette.ink)
                    Spacer(minLength: 0)
                } else {
                    ForEach(messages) { message in
                        row(message, account: snapshot.account(message.accountId), palette: palette, format: format)
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    /// The account's dot, the sender in bold and the subject under it, the time on the right.
    @ViewBuilder
    private func row(
        _ message: WidgetSnapshot.Message, account: WidgetSnapshot.Account?, palette: Palette, format: TimeFormat
    ) -> some View {
        let line = HStack(alignment: .top, spacing: 8) {
            Circle()
                .fill(account.map { Color(hex: $0.color) } ?? palette.ink3)
                .frame(width: 6, height: 6)
                .padding(.top, 6)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                Text(message.sender.isEmpty ? "(sans expéditeur)" : message.sender)
                    .font(.widget(13, .semibold))
                    .foregroundStyle(palette.ink)
                    .lineLimit(1)
                    .frame(height: 17)
                    .privacySensitive()
                Text(message.subject.isEmpty ? "(sans objet)" : message.subject)
                    .font(.widget(12))
                    .foregroundStyle(palette.ink2)
                    .lineLimit(1)
                    .frame(height: 15)
                    .privacySensitive()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(Words.when(message.date, now: entry.date, format: format))
                .font(.widget(11).monospacedDigit())
                .foregroundStyle(palette.ink3)
                .lineLimit(1)
                .frame(height: 17)
        }
        .padding(.top, isLarge ? 6 : 0)
        .frame(height: rowHeight, alignment: .top)
        .overlay(alignment: .top) {
            if isLarge { Rectangle().fill(palette.line).frame(height: 1) }
        }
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

    /// A day's name, an event's two lines, the gaps: what decides how many events fit whole.
    nonisolated private static let metrics = WidgetAgendaMetrics(header: 15, row: 32, gap: 8, dayGap: 14)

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
                face(snapshot)
            }
        }
    }

    private func coming(_ snapshot: WidgetSnapshot) -> [WidgetSnapshot.Event] {
        snapshot.upcoming(at: entry.date, limit: WidgetSnapshot.eventLimit).filter { entry.showsAllDay || !$0.allDay }
    }

    @ViewBuilder
    private func face(_ snapshot: WidgetSnapshot) -> some View {
        let palette = Palette(scheme)
        let format = TimeFormat.stored()
        let events = coming(snapshot)
        if family == .accessoryRectangular {
            lockFace(events, format: format)
        } else if events.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                Spacer(minLength: 0)
                Text("Rien de prévu").font(.widget(15, .semibold)).foregroundStyle(palette.ink)
                Text("dans les 7 prochains jours").font(.widget(12)).foregroundStyle(palette.ink2)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
        } else if family == .systemSmall {
            smallFace(events, palette: palette, format: format)
        } else {
            GeometryReader { geometry in
                let days = snapshot.agendaDays(
                    at: entry.date, height: geometry.size.height, metrics: Self.metrics,
                    includesAllDay: entry.showsAllDay)
                VStack(alignment: .leading, spacing: Self.metrics.dayGap) {
                    ForEach(days) { day in self.day(day, palette: palette, format: format) }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
    }

    /// "13:30 Pédalier AVENO", then "Puis 15:00 Panda".
    private func lockFace(_ events: [WidgetSnapshot.Event], format: TimeFormat) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            if let first = events.first {
                Text(Words.line(first, relativeTo: entry.date, now: entry.date, format: format))
                    .font(.widget(13, .semibold))
                    .lineLimit(1)
                    .widgetAccentable()
                    .privacySensitive()
                if let next = events.dropFirst().first {
                    let day = Words.shownDay(first, now: entry.date)
                    Text("Puis \(Words.line(next, relativeTo: day, now: entry.date, format: format))")
                        .font(.widget(12))
                        .lineLimit(1)
                        .privacySensitive()
                } else {
                    Text(Words.until(first, now: entry.date, format: format)).font(.widget(12)).lineLimit(1)
                }
            } else {
                Text("Rien de prévu").font(.widget(13, .semibold)).widgetAccentable()
                Text("dans les 7 prochains jours").font(.widget(12)).lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    /// The next event large: its day, when, its title on up to three lines; the one after it at the bottom.
    private func smallFace(_ events: [WidgetSnapshot.Event], palette: Palette, format: TimeFormat) -> some View {
        let first = events[0]
        let day = Words.shownDay(first, now: entry.date)
        let isToday = Calendar.current.isDate(day, inSameDayAs: entry.date)
        return VStack(alignment: .leading, spacing: 6) {
            Text(day.formatted(.dateTime.weekday(.abbreviated).day()).capitalizedFirst)
                .font(.widget(12, .semibold))
                .foregroundStyle(isToday ? palette.accent : palette.ink)
            Text(Words.span(first, now: entry.date, format: format))
                .font(.widget(12).monospacedDigit())
                .foregroundStyle(Words.isUnderWay(first, now: entry.date) ? palette.accent : palette.ink2)
                .lineLimit(1)
            HStack(alignment: .top, spacing: 8) {
                bar(first, palette: palette)
                Text(Words.title(first))
                    .font(.widget(15, .semibold))
                    .foregroundStyle(palette.ink)
                    .lineLimit(3)
                    .privacySensitive()
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let next = events.dropFirst().first {
                Text(Words.line(next, relativeTo: day, now: entry.date, format: format))
                    .font(.widget(12).monospacedDigit())
                    .foregroundStyle(palette.ink2)
                    .lineLimit(1)
                    .privacySensitive()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .combine)
    }

    /// The day's name once, then its events.
    private func day(_ day: WidgetAgendaDay, palette: Palette, format: TimeFormat) -> some View {
        let isToday = Calendar.current.isDate(day.day, inSameDayAs: entry.date)
        return VStack(alignment: .leading, spacing: Self.metrics.gap) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(Words.dayName(day.day, now: entry.date))
                    .font(.widget(12, .semibold))
                    .foregroundStyle(isToday ? palette.accent : palette.ink)
                Text(Words.dayDate(day.day, now: entry.date))
                    .font(.widget(12))
                    .foregroundStyle(palette.ink3)
            }
            .lineLimit(1)
            .frame(height: Self.metrics.header)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            ForEach(Array(day.events.enumerated()), id: \.offset) { _, event in
                row(event, palette: palette, format: format)
            }
        }
    }

    /// The start in bold on the left, the calendar's colour, the title and "jusqu'à 15:00" under it.
    private func row(_ event: WidgetSnapshot.Event, palette: Palette, format: TimeFormat) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Text(event.allDay ? "" : format.time(event.start))
                .font(.widget(13, .semibold).monospacedDigit())
                .foregroundStyle(palette.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .frame(width: format.uses24Hour() ? 40 : 58, height: 17, alignment: .leading)
            bar(event, palette: palette)
            VStack(alignment: .leading, spacing: 0) {
                Text(Words.title(event))
                    .font(.widget(14, .semibold))
                    .foregroundStyle(palette.ink)
                    .lineLimit(1)
                    .frame(height: 17)
                    .privacySensitive()
                Text(Words.until(event, now: entry.date, format: format))
                    .font(.widget(12).monospacedDigit())
                    .foregroundStyle(Words.isUnderWay(event, now: entry.date) ? palette.accent : palette.ink2)
                    .lineLimit(1)
                    .frame(height: 15)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(height: Self.metrics.row, alignment: .top)
        .accessibilityElement(children: .combine)
    }

    private func bar(_ event: WidgetSnapshot.Event, palette: Palette) -> some View {
        RoundedRectangle(cornerRadius: 1.5)
            .fill(event.color.map { Color(hex: $0) } ?? palette.ink3)
            .frame(width: 3)
            .accessibilityHidden(true)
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

    /// The open tasks, overdue and due first; undated ones come last, so leaving them out keeps the rest in place.
    private func todos(_ snapshot: WidgetSnapshot) -> [WidgetSnapshot.Todo] {
        snapshot.openTodos(limit: WidgetSnapshot.todoLimit).filter { entry.showsUndated || $0.due != nil }
    }

    /// The most tasks a family shows; the timeline follows as many.
    nonisolated static func limit(_ family: WidgetFamily) -> Int {
        switch family {
        case .systemLarge: 7
        case .systemMedium: 4
        default: 3
        }
    }

    private static func title(_ todo: WidgetSnapshot.Todo) -> String {
        todo.title.isEmpty ? String(localized: "(sans titre)") : todo.title
    }

    private var isLarge: Bool { family == .systemLarge }
    /// Between two rows.
    private var gap: CGFloat { isLarge ? 10 : 8 }
    /// A line, 5 points, the title and the due under it; in the medium widget, one line of 24 points.
    private var rowHeight: CGFloat { isLarge ? 5 + 18 + 15 : 24 }

    @ViewBuilder
    private func face(_ todos: [WidgetSnapshot.Todo]) -> some View {
        let palette = Palette(scheme)
        let format = TimeFormat.stored()
        switch family {
        case .accessoryRectangular:
            let overdue = todos.filter { $0.isOverdue(at: entry.date) }.count
            VStack(alignment: .leading, spacing: 1) {
                if let first = todos.first {
                    Text(Words.tasks(todos.count, overdue: overdue)).font(.widget(13, .semibold)).widgetAccentable()
                    Text(Self.title(first)).font(.widget(12)).lineLimit(1).privacySensitive()
                    if let second = todos.dropFirst().first {
                        Text(Self.title(second)).font(.widget(12)).lineLimit(1).privacySensitive()
                    }
                } else {
                    Text("À faire").font(.widget(13, .semibold)).widgetAccentable()
                    Text("Rien à faire").font(.widget(12))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        case .systemSmall:
            // A title takes one line or two: the most tasks whose rows fit whole.
            ViewThatFits(in: .vertical) {
                smallFace(Array(todos.prefix(3)), total: todos.count, palette: palette)
                smallFace(Array(todos.prefix(2)), total: todos.count, palette: palette)
                smallFace(Array(todos.prefix(1)), total: todos.count, palette: palette)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        default:
            GeometryReader { geometry in
                let fit = rowsFitting(height: geometry.size.height, header: WidgetHeader.height, row: rowHeight, gap: gap)
                VStack(alignment: .leading, spacing: gap) {
                    WidgetHeader(title: "À faire", trailing: Words.open(todos.count), palette: palette)
                    if todos.isEmpty {
                        empty(palette)
                    } else {
                        ForEach(Array(todos.prefix(fit))) { todo in
                            row(todo, palette: palette, format: format).frame(height: rowHeight, alignment: .top)
                        }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
    }

    private func empty(_ palette: Palette) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Spacer(minLength: 0)
            Image(systemName: "checkmark.circle").font(.widget(17)).foregroundStyle(palette.ink2)
            Text("Rien à faire").font(.widget(14, .semibold)).foregroundStyle(palette.ink)
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func smallFace(_ todos: [WidgetSnapshot.Todo], total: Int, palette: Palette) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            WidgetHeader(title: "À faire", trailing: "\(total)", palette: palette)
            if todos.isEmpty {
                empty(palette)
            } else {
                ForEach(todos) { todo in
                    HStack(alignment: .top, spacing: 8) {
                        TaskRing(size: 16, color: ring(todo)).padding(.top, 1)
                        Text(Self.title(todo))
                            .font(.widget(13))
                            .foregroundStyle(palette.ink)
                            .lineLimit(2)
                            .privacySensitive()
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityElement(children: .combine)
                    .accessibilityValue(todo.isOverdue(at: entry.date) ? String(localized: "En retard") : "")
                }
            }
        }
    }

    /// Medium: the ring, the title, the due on the right. Large: under a line, the due under the title.
    @ViewBuilder
    private func row(_ todo: WidgetSnapshot.Todo, palette: Palette, format: TimeFormat) -> some View {
        let overdue = todo.isOverdue(at: entry.date)
        let title = Text(Self.title(todo))
            .font(.widget(14))
            .foregroundStyle(palette.ink)
            .lineLimit(1)
        if isLarge {
            HStack(spacing: 10) {
                TaskRing(size: 18, color: ring(todo))
                VStack(alignment: .leading, spacing: 0) {
                    title.frame(height: 18).privacySensitive()
                    Text(Words.due(todo, now: entry.date, format: format) ?? "Sans échéance")
                        .font(.widget(12).monospacedDigit())
                        .foregroundStyle(overdue ? palette.accent : palette.ink2)
                        .lineLimit(1)
                        .frame(height: 15)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.top, 5)
            .overlay(alignment: .top) { Rectangle().fill(palette.line).frame(height: 1) }
            .accessibilityElement(children: .combine)
            .accessibilityValue(overdue ? String(localized: "En retard") : "")
        } else {
            HStack(spacing: 10) {
                TaskRing(size: 18, color: ring(todo))
                title.frame(maxWidth: .infinity, alignment: .leading).privacySensitive()
                if let due = Words.due(todo, now: entry.date, format: format) {
                    Text(due)
                        .font(.widget(12).monospacedDigit())
                        .foregroundStyle(overdue ? palette.accent : palette.ink2)
                        .lineLimit(1)
                        .layoutPriority(1)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityValue(overdue ? String(localized: "En retard") : "")
        }
    }

    private func ring(_ todo: WidgetSnapshot.Todo) -> Color {
        let palette = Palette(scheme)
        return todo.isOverdue(at: entry.date) ? palette.accent : palette.ink3
    }
}
