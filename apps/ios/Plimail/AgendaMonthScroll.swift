import PlimailKit
import PlimailWidgetData
import SwiftUI

/// The "Mois" view: the weeks one under the other in a single scroll, Monday first, each day with its number
/// and up to three events as small chips washed with their calendar's colour, then "+n". A tap on a day opens it.
/// The days of the neighbouring months that share a week are dimmed; the title above follows the month on screen.
struct AgendaMonthScroll: View {
    let days: AgendaDayIndex
    /// The day whose month the scroll opens on, and goes back to when `scrollRequest` changes.
    let anchor: Date
    let scrollRequest: Int
    /// The month at the top of the screen: the title, and the range the events are loaded for.
    @Binding var visibleMonth: Date
    /// Where the weeks are, for the pinch that zooms on a day.
    let targets: AgendaZoomTargets
    /// Told while the finger or its momentum moves the weeks: the loading waits for them.
    let gate: AgendaScrollGate
    /// The colour of an event, `#rrggbb`.
    let color: (CalendarEvent) -> String?
    let open: (Date) -> Void

    /// How far the scroll reaches, in months, before and after the month it opened on; more are added at the end.
    fileprivate static let monthsBefore = 120
    fileprivate static let monthsAfter = 120
    fileprivate static let rowHeight: CGFloat = 112

    /// The weeks drawn and what is known of them, worked out once: this view is made again at every month.
    @State private var store = MonthStore()
    /// Bumped when weeks are added at the end.
    @State private var extensions = 0
    @State private var position: Date?

    init(
        days: AgendaDayIndex, anchor: Date, scrollRequest: Int, visibleMonth: Binding<Date>,
        targets: AgendaZoomTargets, gate: AgendaScrollGate, color: @escaping (CalendarEvent) -> String?,
        open: @escaping (Date) -> Void
    ) {
        self.days = days
        self.anchor = anchor
        self.scrollRequest = scrollRequest
        _visibleMonth = visibleMonth
        self.targets = targets
        self.gate = gate
        self.color = color
        self.open = open
        _position = State(initialValue: MonthWeeks.topWeek(of: anchor))
    }

    private var calendar: Calendar { .current }

    var body: some View {
        GeometryReader { geometry in
            let cellWidth = geometry.size.width / 7
            let layout = store.layout(anchor: anchor, extensions: extensions)
            let today = calendar.startOfDay(for: .now)
            ScrollViewReader { proxy in
                ScrollView(.vertical) {
                    LazyVStack(spacing: 0) {
                        ForEach(layout.weeks.mondays, id: \.self) { monday in
                            weekRow(monday, today: today, cellWidth: cellWidth)
                        }
                    }
                    .scrollTargetLayout()
                    // Room for the "+" button and the docked bar under the last week.
                    .padding(.bottom, 150)
                }
                .scrollTargetBehavior(MonthSnap(offsets: layout.offsets))
                .scrollPosition(id: $position, anchor: .top)
                .reportsScroll()
                .holdsLoading(gate)
                .onAppear { scrollToAnchor(proxy) }
                .onChange(of: scrollRequest) { scrollToAnchor(proxy) }
                .onChange(of: position) { _, monday in
                    guard let monday else { return }
                    let month = MonthWeeks.month(of: monday)
                    if month != visibleMonth { visibleMonth = month }
                    if store.extendIfNeeded(near: monday) { extensions += 1 }
                }
            }
        }
    }

    // MARK: Weeks

    private func scrollToAnchor(_ proxy: ScrollViewProxy) {
        let top = MonthWeeks.topWeek(of: anchor)
        proxy.scrollTo(top, anchor: .top)
        let month = MonthLayout.start(of: anchor, calendar: calendar)
        if month != visibleMonth { visibleMonth = month }
    }

    private func weekRow(_ monday: Date, today: Date, cellWidth: CGFloat) -> some View {
        let cells = store.dates(of: monday).map { date in
            let events = days.events(on: date.day)
            return MonthWeekRow.Day(
                date: date.day, outside: date.outside, weekend: date.weekend, today: date.day == today,
                events: events, colors: events.prefix(MonthWeekRow.maxChips).map(color))
        }
        return MonthWeekRow(monday: monday, days: cells, width: cellWidth, targets: targets, open: open)
            .equatable()
            .id(monday)
    }
}

/// What the month view works out once and keeps: the weeks, where the months start, the dates of each week.
@MainActor
private final class MonthStore {
    struct DayDate {
        let day: Date
        let outside: Bool
        let weekend: Bool
    }

    private var made: (weeks: MonthWeeks, offsets: [CGFloat])?
    private var dates: [Date: [DayDate]] = [:]

    /// `extensions` is only read so that the view is drawn again when weeks were added.
    func layout(anchor: Date, extensions _: Int) -> (weeks: MonthWeeks, offsets: [CGFloat]) {
        if let made { return made }
        let calendar = Calendar.current
        let start = MonthLayout.start(of: anchor)
        let first = calendar.date(byAdding: .month, value: -AgendaMonthScroll.monthsBefore, to: start) ?? anchor
        let last = calendar.date(byAdding: .month, value: AgendaMonthScroll.monthsAfter + 1, to: start) ?? anchor
        return keep(MonthWeeks(from: first, to: last))
    }

    /// Two years more once the scroll comes within a year of its end. Only at the end: rows added above the
    /// screen would move it.
    func extendIfNeeded(near monday: Date) -> Bool {
        let calendar = Calendar.current
        guard var weeks = made?.weeks, let last = weeks.mondays.last,
            let limit = calendar.date(byAdding: .weekOfYear, value: -52, to: last),
            monday >= limit,
            let to = calendar.date(byAdding: .month, value: 24, to: last)
        else { return false }
        weeks.extend(to: to)
        _ = keep(weeks)
        return true
    }

    /// The rows are all `rowHeight` tall.
    private func keep(_ weeks: MonthWeeks) -> (weeks: MonthWeeks, offsets: [CGFloat]) {
        let result = (weeks, weeks.monthStarts.map { CGFloat($0) * AgendaMonthScroll.rowHeight })
        made = result
        return result
    }

    func dates(of monday: Date) -> [DayDate] {
        if let known = dates[monday] { return known }
        let calendar = Calendar.current
        let month = MonthWeeks.month(of: monday)
        let week = (0..<7).compactMap { calendar.date(byAdding: .day, value: $0, to: monday) }.map { day in
            DayDate(
                day: calendar.startOfDay(for: day),
                outside: !calendar.isDate(day, equalTo: month, toGranularity: .month),
                weekend: calendar.isDateInWeekend(day))
        }
        dates[monday] = week
        return week
    }
}

/// One week of the month view, drawn again only when what it shows changes.
private struct MonthWeekRow: View, Equatable {
    struct Day: Equatable {
        let date: Date
        let outside: Bool
        let weekend: Bool
        let today: Bool
        let events: [CalendarEvent]
        /// The colours of the chips shown.
        let colors: [String?]
    }

    static let maxChips = 3

    let monday: Date
    let days: [Day]
    let width: CGFloat
    let targets: AgendaZoomTargets
    let open: (Date) -> Void

    nonisolated static func == (a: Self, b: Self) -> Bool {
        a.monday == b.monday && a.width == b.width && a.days == b.days
    }

    var body: some View {
        VStack(spacing: 0) {
            Rectangle().fill(Color.line).frame(height: 1)
            HStack(spacing: 0) {
                ForEach(days, id: \.date) { day in
                    dayCell(day)
                }
            }
        }
        .frame(height: AgendaMonthScroll.rowHeight, alignment: .top)
        .zoomTarget(targets, \.weeks, monday)
    }

    private func dayCell(_ day: Day) -> some View {
        let items = day.events
        let shown = items.count > Self.maxChips ? Self.maxChips : items.count
        return Button { open(day.date) } label: {
            VStack(spacing: 2) {
                AgendaDayNumber(date: day.date, filled: day.today, size: 13, diameter: 26, color: day.outside ? Color.ink2 : Color.ink)
                    // Seven on a line, as in the week strip.
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                ForEach(Array(zip(items.prefix(shown), day.colors)), id: \.0.id) { event, hex in
                    chip(event, tint: EventTint.cached(hex: hex))
                }
                if items.count > shown {
                    Text("+\(items.count - shown)")
                        .plimailFont(10)
                        .foregroundStyle(Color.ink2)
                }
            }
            .padding(.horizontal, 2)
            .padding(.top, 4)
            .frame(width: width, height: AgendaMonthScroll.rowHeight - 1, alignment: .top)
            .background(day.weekend ? Color.agendaWeekend : Color.clear)
            .clipped()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(day.date.formatted(.dateTime.weekday(.wide).day().month(.wide)))
        .accessibilityValue(items.map(agendaTitle).joined(separator: ", "))
        .accessibilityAddTraits(day.today ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier(day.today ? "agendaToday" : "")
    }

    /// One event: its title on a wash of its calendar's colour, on one line.
    private func chip(_ event: CalendarEvent, tint: EventTint) -> some View {
        Text(agendaTitle(event))
            .plimailFont(10, weight: .medium)
            .foregroundStyle(Color.ink)
            .lineLimit(1)
            .padding(.horizontal, 4)
            .frame(maxWidth: .infinity, minHeight: 16, maxHeight: 16, alignment: .leading)
            .background(tint.fill, in: RoundedRectangle(cornerRadius: 4))
            .overlay {
                if event.awaitsAnswer {
                    RoundedRectangle(cornerRadius: 4).strokeBorder(tint.solid, style: StrokeStyle(lineWidth: 1, dash: [3, 2]))
                }
            }
    }
}

/// Whether the month view is moving: the events loaded meanwhile are put on screen once it has stopped, so that
/// no redraw lands in the middle of a flick. Nothing observes it: setting it redraws nothing.
@MainActor
final class AgendaScrollGate {
    var scrolling = false

    /// Returns once the scroll is at rest, after `limit` at the latest, or when the task is cancelled.
    func idle(atMost limit: Duration? = nil) async {
        let clock = ContinuousClock()
        let deadline = limit.map { clock.now.advanced(by: $0) }
        while scrolling, !Task.isCancelled, deadline.map({ clock.now < $0 }) ?? true {
            try? await Task.sleep(for: .milliseconds(30))
        }
    }
}

extension View {
    /// The phase of a scroll is known from iOS 18; before, nothing waits.
    @ViewBuilder fileprivate func holdsLoading(_ gate: AgendaScrollGate) -> some View {
        if #available(iOS 18.0, *) {
            onScrollPhaseChange { _, phase in gate.scrolling = phase.isScrolling }
                .onDisappear { gate.scrolling = false }
        } else {
            self
        }
    }
}

/// Lets go of the scroll on the start of a month: a slow drag up or down settles on the month before or after,
/// a flick may carry a few. The target is the nearest month start to where the scroll would have stopped.
struct MonthSnap: ScrollTargetBehavior {
    let offsets: [CGFloat]

    func updateTarget(_ target: inout ScrollTarget, context: TargetContext) {
        guard !offsets.isEmpty else { return }
        let limit = max(context.contentSize.height - context.containerSize.height, 0)
        let y = target.rect.origin.y
        // Moving: on to the next month start in that direction (a flick lands further, where it would have stopped).
        // At rest: the nearest one.
        let velocity = context.velocity.dy
        let slack: CGFloat = 40
        let nearest: CGFloat
        if velocity > 30 {
            nearest = offsets.first { $0 >= y - slack } ?? offsets.last ?? y
        } else if velocity < -30 {
            nearest = offsets.last { $0 <= y + slack } ?? offsets.first ?? y
        } else {
            nearest = offsets.min { abs($0 - y) < abs($1 - y) } ?? y
        }
        target.rect.origin.y = min(nearest, limit)
    }
}
