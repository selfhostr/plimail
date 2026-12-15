import PlimailKit
import PlimailWidgetData
import SwiftUI

/// The "Mois" view: the weeks one under the other in a single scroll, Monday first, each day with its number
/// and up to three events as small chips washed with their calendar's colour, then "+n". A tap on a day opens it.
/// The days of the neighbouring months that share a week are dimmed; the title above follows the month on screen.
struct AgendaMonthScroll: View {
    let events: [CalendarEvent]
    /// The day whose month the scroll opens on, and goes back to when `scrollRequest` changes.
    let anchor: Date
    let scrollRequest: Int
    /// The month at the top of the screen: the title, and the range the events are loaded for.
    @Binding var visibleMonth: Date
    /// Where the weeks are, for the pinch that zooms on a day.
    let targets: AgendaZoomTargets
    let tint: (CalendarEvent) -> EventTint
    let open: (Date) -> Void

    /// How far the scroll reaches, in months, before and after the month it opened on; more are added at the end.
    private static let monthsBefore = 120
    private static let monthsAfter = 120
    private static let rowHeight: CGFloat = 112
    private static let maxChips = 3

    /// The Mondays that start each week drawn. A month starts at the first week whose Thursday is in it.
    @State private var weeks: [Date]
    @State private var position: Date?

    init(
        events: [CalendarEvent], anchor: Date, scrollRequest: Int, visibleMonth: Binding<Date>,
        targets: AgendaZoomTargets, tint: @escaping (CalendarEvent) -> EventTint, open: @escaping (Date) -> Void
    ) {
        self.events = events
        self.anchor = anchor
        self.scrollRequest = scrollRequest
        _visibleMonth = visibleMonth
        self.targets = targets
        self.tint = tint
        self.open = open
        let calendar = Calendar.current
        let first = calendar.date(byAdding: .month, value: -Self.monthsBefore, to: MonthLayout.start(of: anchor)) ?? anchor
        let last = calendar.date(byAdding: .month, value: Self.monthsAfter + 1, to: MonthLayout.start(of: anchor)) ?? anchor
        _weeks = State(initialValue: Self.mondays(from: first, to: last, calendar: calendar))
        _position = State(initialValue: Self.topWeek(of: anchor, calendar: calendar))
    }

    private var calendar: Calendar { .current }
    @Environment(\.timeFormat) private var timeFormat

    var body: some View {
        GeometryReader { geometry in
            let cellWidth = geometry.size.width / 7
            ScrollViewReader { proxy in
                ScrollView(.vertical) {
                    LazyVStack(spacing: 0) {
                        ForEach(weeks, id: \.self) { monday in
                            weekRow(monday, cellWidth: cellWidth)
                        }
                    }
                    .scrollTargetLayout()
                    // Room for the "+" button and the docked bar under the last week.
                    .padding(.bottom, 150)
                }
                .scrollTargetBehavior(MonthSnap(offsets: monthOffsets))
                .scrollPosition(id: $position, anchor: .top)
                .reportsScroll()
                .onAppear { scrollToAnchor(proxy) }
                .onChange(of: scrollRequest) { scrollToAnchor(proxy) }
                .onChange(of: position) { _, monday in
                    guard let monday else { return }
                    let month = Self.month(of: monday, calendar: calendar)
                    if month != visibleMonth { visibleMonth = month }
                    extendIfNeeded(near: monday)
                }
            }
        }
    }

    // MARK: Weeks

    /// Where each month's first week sits in the scroll, for the snap: the rows are all `rowHeight` tall.
    private var monthOffsets: [CGFloat] {
        var result: [CGFloat] = []
        var previous: Date?
        for (index, monday) in weeks.enumerated() {
            let month = Self.month(of: monday, calendar: calendar)
            if month != previous { result.append(CGFloat(index) * Self.rowHeight) }
            previous = month
        }
        return result
    }

    private static func mondays(from first: Date, to last: Date, calendar: Calendar) -> [Date] {
        var result: [Date] = []
        var day = topWeek(of: first, calendar: calendar)
        while day <= last {
            result.append(day)
            guard let next = calendar.date(byAdding: .day, value: 7, to: day) else { break }
            day = next
        }
        return result
    }

    /// The Monday of the first week of the month that holds `date`: the first one whose Thursday is in the month
    /// (so the title, the snap and the dimmed days all agree on which month a week belongs to).
    private static func topWeek(of date: Date, calendar: Calendar) -> Date {
        let start = MonthLayout.start(of: date, calendar: calendar)
        let monday = Week.days(around: start, calendar: calendar).first ?? calendar.startOfDay(for: date)
        if let thursday = calendar.date(byAdding: .day, value: 3, to: monday),
            !calendar.isDate(thursday, equalTo: start, toGranularity: .month),
            let next = calendar.date(byAdding: .day, value: 7, to: monday)
        {
            return next
        }
        return monday
    }

    /// The month a week belongs to: the one that holds its Thursday, as the ISO weeks do.
    private static func month(of monday: Date, calendar: Calendar) -> Date {
        MonthLayout.start(of: calendar.date(byAdding: .day, value: 3, to: monday) ?? monday, calendar: calendar)
    }

    private func scrollToAnchor(_ proxy: ScrollViewProxy) {
        let top = Self.topWeek(of: anchor, calendar: calendar)
        proxy.scrollTo(top, anchor: .top)
        let month = MonthLayout.start(of: anchor, calendar: calendar)
        if month != visibleMonth { visibleMonth = month }
    }

    /// Two years more once the scroll comes within a year of its end. Only at the end: rows added above the
    /// screen would move it.
    private func extendIfNeeded(near monday: Date) {
        guard let last = weeks.last,
            let limit = calendar.date(byAdding: .weekOfYear, value: -52, to: last),
            monday >= limit,
            let from = calendar.date(byAdding: .day, value: 7, to: last),
            let to = calendar.date(byAdding: .month, value: 24, to: last)
        else { return }
        weeks += Self.mondays(from: from, to: to, calendar: calendar)
    }

    private func weekRow(_ monday: Date, cellWidth: CGFloat) -> some View {
        let month = Self.month(of: monday, calendar: calendar)
        return VStack(spacing: 0) {
            Rectangle().fill(Color.line).frame(height: 1)
            HStack(spacing: 0) {
                ForEach(0..<7, id: \.self) { offset in
                    if let day = calendar.date(byAdding: .day, value: offset, to: monday) {
                        dayCell(day, month: month, width: cellWidth)
                    }
                }
            }
        }
        .frame(height: Self.rowHeight, alignment: .top)
        .zoomTarget(targets, \.weeks, monday)
        .id(monday)
    }

    private func dayCell(_ day: Date, month: Date, width: CGFloat) -> some View {
        let today = calendar.isDateInToday(day)
        let outside = !calendar.isDate(day, equalTo: month, toGranularity: .month)
        let items = events.filter { $0.occurs(on: day, in: calendar) }
            .sorted { a, b in
                if a.allDay != b.allDay { return a.allDay }
                return a.start != b.start ? a.start < b.start : a.summary < b.summary
            }
        let shown = items.count > Self.maxChips ? Self.maxChips : items.count
        return Button { open(day) } label: {
            VStack(spacing: 2) {
                Text(day.formatted(.dateTime.day()))
                    .plimailFont(13, weight: today ? .semibold : .regular, digits: true)
                    .foregroundStyle(today ? Color.canvas : outside ? Color.ink2 : Color.ink)
                    .frame(minWidth: 24, minHeight: 24)
                    .background(today ? Color.agendaToday : Color.clear, in: Circle())
                ForEach(items.prefix(shown)) { event in chip(event) }
                if items.count > shown {
                    Text("+\(items.count - shown)")
                        .plimailFont(10)
                        .foregroundStyle(Color.ink2)
                }
            }
            .padding(.horizontal, 2)
            .padding(.top, 4)
            .frame(width: width, height: Self.rowHeight - 1, alignment: .top)
            .clipped()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(day.formatted(.dateTime.weekday(.wide).day().month(.wide)))
        .accessibilityValue(items.map(agendaTitle).joined(separator: ", "))
        .accessibilityAddTraits(today ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier(today ? "agendaToday" : "")
    }

    /// One event: its title on a wash of its calendar's colour, on one line.
    private func chip(_ event: CalendarEvent) -> some View {
        let tint = tint(event)
        return Text(agendaTitle(event))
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
