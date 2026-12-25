import PlimailWidgetData
import SwiftUI
import WidgetKit

// The agenda widgets' faces, after the validated mockups: "Aujourd'hui" (the date in a disc, the next events as
// cards) and "Semaine" (seven columns with a bar per event, then the next events as cards). A dark ground in the
// dark and a light one in the light, fixed type sizes, the times in the user's clock (TimeFormat). A card is washed
// with its calendar's colour, as in the app's agenda; the same event in two calendars is one card split along its
// diagonal in both colours.

// MARK: Palette

/// The mockups' colours in the dark, and their counterparts on a light ground.
struct Palette {
    let background: Color
    let ink: Color
    /// Secondary text: the time under a card's title, the month.
    let ink2: Color
    /// Tertiary text: a weekday's letter over its column.
    let ink3: Color
    /// A week column's track.
    let line: Color
    /// Coral: today's disc, an event under way.
    let accent: Color
    /// A number on today's disc.
    let onAccent: Color

    init(_ scheme: ColorScheme) {
        let dark = scheme == .dark
        background = Color(hex: dark ? "#161618" : "#ffffff")
        ink = Color(hex: dark ? "#f4f5f7" : "#1c1c1e")
        ink2 = Color(hex: dark ? "#a1a1a8" : "#5f5f66")
        ink3 = Color(hex: dark ? "#8e8e93" : "#7c7c82")
        line = dark ? Color.white.opacity(0.06) : Color.black.opacity(0.06)
        // The mockups' #ff9a80 is too pale on white: the same coral, darker.
        accent = Color(hex: dark ? "#ff9a80" : "#c64a2b")
        onAccent = background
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
    /// The mockups' sizes: fixed, so that the cards hold their two lines.
    static func widget(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight)
    }
}

extension String {
    /// "ven. 11" → "Ven. 11".
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}

/// The ground of every widget.
struct WidgetGround: ViewModifier {
    @Environment(\.colorScheme) private var scheme

    func body(content: Content) -> some View {
        content.containerBackground(for: .widget) { Palette(scheme).background }
    }
}

// MARK: Words

enum Words {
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

    /// "Toute la journée", "En cours · jusqu'à 10:30", "13:30 – 15:00".
    static func span(_ event: WidgetSnapshot.Event, now: Date, format: TimeFormat) -> String {
        if event.allDay { return String(localized: "Toute la journée") }
        let end = endLabel(event, now: now, format: format)
        if isUnderWay(event, now: now) { return String(localized: "En cours · jusqu'à \(end)") }
        return "\(format.time(event.start)) – \(end)"
    }

    /// Under a card's title: its span, after its day when that is not today ("Demain · 09:00 – 10:00",
    /// "Lun. · Toute la journée").
    static func cardLine(_ event: WidgetSnapshot.Event, now: Date, format: TimeFormat) -> String {
        let calendar = Calendar.current
        let day = shownDay(event, now: now)
        let text = span(event, now: now, format: format)
        if calendar.isDate(day, inSameDayAs: now) { return text }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(day, inSameDayAs: tomorrow) {
            return String(localized: "Demain · \(text)")
        }
        return "\(day.formatted(.dateTime.weekday(.abbreviated)).capitalizedFirst) · \(text)"
    }

    static func title(_ event: WidgetSnapshot.Event) -> String {
        event.title.isEmpty ? String(localized: "(sans titre)") : event.title
    }

    /// "Lundi", "Lundi 14 décembre" spoken.
    static func weekday(_ date: Date) -> String {
        date.formatted(.dateTime.weekday(.wide)).capitalizedFirst
    }

    /// For VoiceOver, a week's column: "Lundi 14 décembre, 3 événements".
    static func column(_ day: WidgetWeekDay) -> String {
        let count = day.allDay.count + day.bars.count + day.hidden
        let events = switch count {
        case 0: String(localized: "aucun événement")
        case 1: String(localized: "1 événement")
        default: String(localized: "\(count) événements")
        }
        return "\(day.day.formatted(.dateTime.weekday(.wide).day().month(.wide)).capitalizedFirst), \(events)"
    }
}

// MARK: Shared pieces

/// Why there is nothing to show, and what to do: "Ouvrez Plimail".
struct NoticeView: View {
    let symbol: String
    let title: String
    let detail: String?
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let palette = Palette(scheme)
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

    static var openApp: NoticeView {
        NoticeView(
            symbol: "calendar", title: String(localized: "Ouvrez Plimail"), detail: String(localized: "Connectez-vous dans l'app pour afficher votre agenda ici."))
    }

    static var unavailable: NoticeView {
        NoticeView(
            symbol: "calendar", title: String(localized: "Ouvrez Plimail"),
            detail: String(localized: "Cette installation ne partage pas encore son agenda avec les widgets."))
    }

    static var unread: NoticeView {
        NoticeView(symbol: "calendar", title: String(localized: "Ouvrez Plimail"), detail: String(localized: "L'agenda n'a pas encore pu être lu."))
    }

    /// The user chose to hide the widgets' content (Réglages › Verrouillage).
    static var hidden: NoticeView {
        NoticeView(
            symbol: "eye.slash", title: String(localized: "Contenu masqué"),
            detail: String(localized: "Affichez-le dans Plimail : Réglages › Verrouillage › Masquer le contenu des widgets."))
    }
}

/// The snapshot's agenda, or why there is none.
struct AgendaGate<Face: View>: View {
    let state: SnapshotState
    @ViewBuilder let face: (WidgetSnapshot) -> Face

    var body: some View {
        switch state {
        case .unavailable: NoticeView.unavailable
        case .empty: NoticeView.openApp
        case .ready(let snapshot):
            if snapshot.hidesContent {
                NoticeView.hidden
            } else if snapshot.events == nil {
                NoticeView.unread
            } else {
                face(snapshot)
            }
        }
    }
}

/// Nothing in the seven days, where the cards would be.
struct NothingPlanned: View {
    let palette: Palette

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text("Rien de prévu").font(.widget(13, .semibold)).foregroundStyle(palette.ink)
            Text("dans les 7 prochains jours").font(.widget(11)).foregroundStyle(palette.ink2)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// Today's day number on a coral disc.
struct DateDisc: View {
    let date: Date
    let diameter: CGFloat
    let size: CGFloat
    let palette: Palette

    var body: some View {
        Text(String(Calendar.current.component(.day, from: date)))
            .font(.widget(size, .bold).monospacedDigit())
            .foregroundStyle(palette.onAccent)
            .lineLimit(1)
            .fixedSize()
            .frame(width: diameter, height: diameter)
            .background { Circle().fill(palette.accent) }
    }
}

/// The lower right half of a rectangle, under the diagonal from its bottom left to its top right corner.
struct LowerDiagonal: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.maxX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        path.closeSubpath()
        return path
    }
}

/// An event's colours: its calendar's, or the first two calendars' split along the diagonal.
struct CardFill: View {
    let colors: [String]
    let fallback: Color
    /// A wash under the text of a card; 1 for a week's bar.
    var opacity: Double = EventCard.wash

    var body: some View {
        ZStack {
            colors.first.map { Color(hex: $0) } ?? fallback
            if colors.count > 1 {
                Color(hex: colors[1]).clipShape(LowerDiagonal())
            }
        }
        .compositingGroup()
        .opacity(opacity)
        .accessibilityHidden(true)
    }
}

/// An event's card: its title, and its time under it.
struct EventCard: View {
    /// How much of the calendar's colour washes the card: the app's agenda cards are 22 %.
    nonisolated static let wash = 0.24

    let item: WidgetAgendaItem
    let now: Date
    let palette: Palette
    let format: TimeFormat

    var body: some View {
        let event = item.event
        VStack(alignment: .leading, spacing: 1) {
            Text(Words.title(event))
                .font(.widget(13, .semibold))
                .foregroundStyle(palette.ink)
                .privacySensitive()
            Text(Words.cardLine(event, now: now, format: format))
                .font(.widget(11).monospacedDigit())
                .foregroundStyle(Words.isUnderWay(event, now: now) ? palette.accent : palette.ink2)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .background { CardFill(colors: item.colors, fallback: palette.ink3) }
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// `slots` cards of the same size, top to bottom or side by side; the first cards when there are fewer events.
struct CardStack: View {
    let items: [WidgetAgendaItem]
    let slots: Int
    var horizontal = false
    var spacing: CGFloat = 6
    let now: Date
    let palette: Palette
    let format: TimeFormat

    var body: some View {
        if items.isEmpty {
            NothingPlanned(palette: palette)
        } else if horizontal {
            HStack(spacing: spacing) { cards }
        } else {
            VStack(spacing: spacing) { cards }
        }
    }

    @ViewBuilder
    private var cards: some View {
        ForEach(0..<slots, id: \.self) { index in
            if index < items.count {
                EventCard(item: items[index], now: now, palette: palette, format: format)
            } else {
                Color.clear.frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }
}

// MARK: Aujourd'hui

struct TodayWidgetView: View {
    let entry: AgendaEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        AgendaGate(state: entry.state) { snapshot in face(snapshot) }
            .modifier(WidgetGround())
            .widgetURL(WidgetLink.agenda.url)
    }

    @ViewBuilder
    private func face(_ snapshot: WidgetSnapshot) -> some View {
        let palette = Palette(scheme)
        let format = TimeFormat.stored()
        let now = entry.date
        let weekday = Words.weekday(now)
        let month = now.formatted(.dateTime.month(.wide))
        if family == .systemMedium {
            // The date on the left, the next three events on the right.
            HStack(spacing: 12) {
                VStack(spacing: 4) {
                    Text(weekday).font(.widget(13, .semibold)).foregroundStyle(palette.accent)
                    DateDisc(date: now, diameter: 56, size: 26, palette: palette)
                    Text(month).font(.widget(12)).foregroundStyle(palette.ink2)
                }
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .frame(width: 84)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(now.formatted(date: .complete, time: .omitted))
                CardStack(
                    items: snapshot.agendaItems(at: now, filter: entry.filter, limit: 3), slots: 3, spacing: 5, now: now,
                    palette: palette, format: format)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            // The date over the next two events.
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    DateDisc(date: now, diameter: 32, size: 16, palette: palette)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(weekday).font(.widget(13, .semibold)).foregroundStyle(palette.accent)
                        Text(month).font(.widget(11)).foregroundStyle(palette.ink2)
                    }
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(now.formatted(date: .complete, time: .omitted))
                CardStack(
                    items: snapshot.agendaItems(at: now, filter: entry.filter, limit: 2), slots: 2, now: now,
                    palette: palette, format: format)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }
}

// MARK: Semaine

struct WeekWidgetView: View {
    let entry: AgendaEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    /// The height of the cards under the week.
    nonisolated private static let cardHeight: CGFloat = 38

    var body: some View {
        AgendaGate(state: entry.state) { snapshot in face(snapshot) }
            .modifier(WidgetGround())
            .widgetURL(WidgetLink.agenda.url)
    }

    @ViewBuilder
    private func face(_ snapshot: WidgetSnapshot) -> some View {
        let palette = Palette(scheme)
        let format = TimeFormat.stored()
        let now = entry.date
        let items = snapshot.agendaItems(at: now, filter: entry.filter, limit: WidgetSnapshot.eventLimit)
        let week = WidgetWeek.layout(items, from: now)
        let medium = family == .systemMedium
        VStack(spacing: 8) {
            WeekBars(week: week, now: now, palette: palette, showsNumbers: medium)
                .frame(maxHeight: .infinity)
            // Small: the next event. Medium: the next one and the one after it, side by side.
            CardStack(
                items: Array(items.prefix(medium ? 2 : 1)), slots: medium ? 2 : 1, horizontal: true, now: now,
                palette: palette, format: format)
                .frame(height: Self.cardHeight)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// Seven columns, today first: a weekday over each, the all-day events in a strip, then a bar per timed event at its
/// hours (WidgetWeek), the events at the same time side by side.
struct WeekBars: View {
    let week: WidgetWeek
    let now: Date
    let palette: Palette
    /// The day's number under its letter, with enough width for it (medium).
    let showsNumbers: Bool

    var body: some View {
        let hasAllDay = week.days.contains { !$0.allDay.isEmpty }
        HStack(alignment: .top, spacing: showsNumbers ? 6 : 3) {
            ForEach(week.days) { day in
                column(day, hasAllDay: hasAllDay)
            }
        }
    }

    private func column(_ day: WidgetWeekDay, hasAllDay: Bool) -> some View {
        let isToday = Calendar.current.isDate(day.day, inSameDayAs: now)
        return VStack(spacing: 3) {
            header(day.day, isToday: isToday)
            if hasAllDay {
                HStack(spacing: 1) {
                    ForEach(Array(day.allDay.prefix(2))) { item in
                        CardFill(colors: item.colors, fallback: palette.ink3, opacity: 1)
                            .clipShape(Capsule())
                    }
                }
                .frame(maxWidth: .infinity)
                .frame(height: 4)
            }
            GeometryReader { geometry in
                let size = geometry.size
                ZStack(alignment: .topLeading) {
                    RoundedRectangle(cornerRadius: 3, style: .continuous).fill(palette.line)
                    ForEach(Array(day.bars.enumerated()), id: \.offset) { _, bar in
                        let gap: CGFloat = 1
                        let lanes = CGFloat(max(bar.lanes, 1))
                        let width = max((size.width - gap * (lanes - 1)) / lanes, 1)
                        CardFill(colors: bar.item.colors, fallback: palette.ink3, opacity: 1)
                            .frame(width: width, height: max(size.height * bar.height, 3))
                            .clipShape(RoundedRectangle(cornerRadius: 2, style: .continuous))
                            .offset(x: CGFloat(bar.lane) * (width + gap), y: size.height * bar.top)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Words.column(day))
    }

    /// The weekday's letter; today's on the coral disc. Medium: the day's number under the letter, today's on the disc.
    @ViewBuilder
    private func header(_ day: Date, isToday: Bool) -> some View {
        let letter = day.formatted(.dateTime.weekday(.narrow))
        if showsNumbers {
            VStack(spacing: 1) {
                Text(letter).font(.widget(9, .semibold)).foregroundStyle(isToday ? palette.accent : palette.ink3)
                Text(String(Calendar.current.component(.day, from: day)))
                    .font(.widget(11, .semibold).monospacedDigit())
                    .foregroundStyle(isToday ? palette.onAccent : palette.ink)
                    .frame(width: 20, height: 20)
                    .background { if isToday { Circle().fill(palette.accent) } }
            }
            .lineLimit(1)
        } else {
            Text(letter)
                .font(.widget(10, .semibold))
                .foregroundStyle(isToday ? palette.onAccent : palette.ink3)
                .lineLimit(1)
                .frame(width: 15, height: 15)
                .background { if isToday { Circle().fill(palette.accent) } }
        }
    }
}
